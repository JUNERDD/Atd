use super::keyboard_handoff::foreground;
use super::release_wait::ReleaseInput;

#[path = "hook_callbacks.rs"]
mod callbacks;
use ai_win_core::hotkeys::{Chord, DoubleTap, Modifier, Sides};
use callbacks::{context_changed, keyboard, mouse};
use std::{
    cell::RefCell,
    sync::{
        Arc,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
};
use windows::Win32::{
    Foundation::{HINSTANCE, LPARAM, WPARAM},
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
        Input::KeyboardAndMouse::GetAsyncKeyState,
        WindowsAndMessaging::*,
    },
};

pub(super) const TAP: u32 = WM_APP + 1;

thread_local! {
    pub(super) static INPUT: RefCell<Option<Input>> = const { RefCell::new(None) };
}

struct Hooks {
    native: [HHOOK; 2],
    changes: [HWINEVENTHOOK; 2],
}

impl Hooks {
    fn install() -> Option<Self> {
        let mut hooks = Self {
            native: [HHOOK::default(); 2],
            changes: [HWINEVENTHOOK::default(); 2],
        };
        // SAFETY: Both hook callbacks are in the executable and only run while the owning
        // thread pumps its message queue. The scope unhooks even if a later installation fails.
        unsafe {
            let module = HINSTANCE(GetModuleHandleW(None).ok()?.0);
            hooks.native[0] =
                SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), Some(module), 0).ok()?;
            hooks.native[1] = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), Some(module), 0).ok()?;
            for (index, event) in [EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_DESKTOPSWITCH]
                .into_iter()
                .enumerate()
            {
                let handle = SetWinEventHook(
                    event,
                    event,
                    None,
                    Some(context_changed),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                );
                if handle.is_invalid() {
                    return None;
                }
                hooks.changes[index] = handle;
            }
        }
        Some(hooks)
    }
}

impl Drop for Hooks {
    fn drop(&mut self) {
        // SAFETY: Each nonzero handle was installed by this thread.
        unsafe {
            for handle in self
                .changes
                .into_iter()
                .filter(|handle| !handle.is_invalid())
            {
                let _ = UnhookWinEvent(handle);
            }
            for handle in self
                .native
                .into_iter()
                .filter(|handle| !handle.is_invalid())
            {
                let _ = UnhookWindowsHookEx(handle);
            }
        }
    }
}

pub(super) fn install(
    thread: u32,
    epoch: Arc<AtomicU64>,
    observers: Arc<AtomicUsize>,
) -> Option<impl Drop> {
    let hooks = Hooks::install()?;
    INPUT.with_borrow_mut(|input| {
        if let Some(previous) = input {
            previous.cancel_press();
        }
        *input = Some(Input::new(thread, epoch, observers));
    });
    Some(hooks)
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Observed {
    pub id: u16,
    pub chord: Option<Chord>,
    pub tap: Option<Modifier>,
    pub hwnd: usize,
    pub at: u32,
    pub epoch: u64,
}

pub(super) struct Input {
    thread: u32,
    epoch: Arc<AtomicU64>,
    observers: Arc<AtomicUsize>,
    chords: Box<[[u16; 16]; 256]>,
    tracked: [bool; 256],
    down: [bool; 256],
    sides: Sides,
    taps: [u16; 3],
    tap: DoubleTap,
    tap_window: usize,
    pub pressed: Option<Observed>,
    pub completed_tap: Option<Observed>,
    pub release: Option<ReleaseInput>,
    active: bool,
}

impl Input {
    fn new(thread: u32, epoch: Arc<AtomicU64>, observers: Arc<AtomicUsize>) -> Self {
        Self {
            thread,
            epoch,
            observers,
            chords: Box::new([[0; 16]; 256]),
            tracked: [false; 256],
            down: [false; 256],
            sides: Sides::default(),
            taps: [0; 3],
            tap: DoubleTap::default(),
            tap_window: 0,
            pressed: None,
            completed_tap: None,
            release: None,
            active: false,
        }
    }

    pub fn reset(&mut self) {
        self.cancel_press();
        self.sides = Sides::default();
        for (_, keys) in Modifier::SIDES {
            for key in keys {
                self.sides.key(key, held(key));
            }
        }
        for (vk, &tracked) in self.tracked.iter().enumerate() {
            self.down[vk] = tracked && held(vk as u8);
        }
    }

    pub fn configure(
        &mut self,
        installed: impl Iterator<Item = (u16, ai_win_core::hotkeys::Accelerator)>,
    ) {
        use ai_win_core::hotkeys::Accelerator;
        self.chords.fill([0; 16]);
        self.tracked.fill(false);
        self.taps.fill(0);
        self.active = false;
        for (id, accelerator) in installed {
            match accelerator {
                Accelerator::Chord(Chord { modifiers, vk }) => {
                    self.chords[usize::from(vk)][usize::from(modifiers)] = id;
                    self.tracked[usize::from(vk)] = true;
                }
                Accelerator::DoubleTap(modifier) => {
                    if let Some(index) = tap_index(modifier) {
                        self.taps[index] = id;
                    }
                }
            }
            self.active = true;
        }
        self.reset();
    }

    fn watches_physical_input(&self) -> bool {
        self.observers.load(Ordering::Acquire) != 0
    }

    fn physical_input(&self) {
        if self.watches_physical_input() {
            self.epoch.fetch_add(1, Ordering::AcqRel);
        }
    }

    fn cancel_press(&mut self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        self.tap.cancel();
        self.pressed = None;
        self.completed_tap = None;
    }

    fn observe(
        &self,
        id: u16,
        chord: Option<Chord>,
        tap: Option<Modifier>,
        hwnd: usize,
        at: u32,
    ) -> Observed {
        Observed {
            id,
            chord,
            tap,
            hwnd,
            at,
            epoch: self.epoch.load(Ordering::Acquire),
        }
    }

    fn hardware_key(&mut self, vk: u8, down: bool, at: u32) {
        let before = self
            .release
            .as_ref()
            .map(|_| self.epoch.load(Ordering::Acquire));
        self.physical_input();
        self.key(vk, down, at);
        if let (Some(release), Some(before)) = (&mut self.release, before) {
            release.key(vk, down, before, self.epoch.load(Ordering::Acquire));
        }
    }

    fn key(&mut self, vk: u8, down: bool, at: u32) {
        if !self.active {
            return;
        }
        if let Some((modifier, changed)) = self.sides.key(vk, down) {
            if changed {
                self.modifier(modifier, down, at);
            }
            return;
        }
        let index = usize::from(vk);
        if self.tracked[index] && std::mem::replace(&mut self.down[index], down) == down {
            return;
        }
        if down {
            self.cancel_press();
            let modifiers = self.sides.families();
            let id = self.chords[index][usize::from(modifiers)];
            if id != 0 {
                self.pressed =
                    Some(self.observe(id, Some(Chord { vk, modifiers }), None, foreground(), at));
            }
        }
    }

    fn modifier(&mut self, modifier: Modifier, down: bool, at: u32) {
        if down {
            self.epoch.fetch_add(1, Ordering::AcqRel);
            self.pressed = None;
            self.completed_tap = None;
        }
        let id = tap_index(modifier).map_or(0, |index| self.taps[index]);
        if id == 0 {
            self.tap.cancel();
            return;
        }
        let hwnd = foreground();
        if self.tap_window != hwnd {
            self.tap.cancel();
            self.tap_window = hwnd;
        }
        if self
            .tap
            .change(Some(modifier), self.sides, down, at)
            .is_some()
        {
            self.completed_tap = Some(self.observe(id, None, Some(modifier), hwnd, at));
            // SAFETY: The hook's own queue is already initialized; this posts only a wake.
            let _ = unsafe { PostThreadMessageW(self.thread, TAP, WPARAM(0), LPARAM(0)) };
        }
    }
}

fn tap_index(modifier: Modifier) -> Option<usize> {
    match modifier {
        Modifier::Alt => Some(0),
        Modifier::Control => Some(1),
        Modifier::Shift => Some(2),
        Modifier::Win => None,
    }
}

pub(super) fn held(vk: u8) -> bool {
    // SAFETY: The virtual key is an unsigned byte and no Rust memory crosses the call.
    unsafe { GetAsyncKeyState(i32::from(vk)) < 0 }
}
