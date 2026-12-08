use super::{
    gating::{self, HotKeyAdmission},
    keyboard_handoff::{CapturedTarget, foreground, foreground_uipi_suppressed, on_input_desktop},
    low_level_hook::{INPUT, Observed, TAP, held},
    registrar::Registrar,
};
use ai_win_core::hotkeys::{Accelerator, Chord, Modifier, Release, ReleaseStep, TIMEOUT_MS};
use std::sync::atomic::{AtomicU64, Ordering};
use windows::Win32::{System::SystemInformation::GetTickCount, UI::WindowsAndMessaging::MSG};

pub(super) struct Wait {
    observed: Observed,
    target: CapturedTarget,
    release: Release,
}

#[derive(Clone)]
pub(super) struct Ready {
    pub id: String,
    observed: Observed,
    target: CapturedTarget,
    settled_at: u32,
}

impl Ready {
    pub fn accelerator(&self) -> Option<Accelerator> {
        self.observed
            .chord
            .map(Accelerator::Chord)
            .or_else(|| self.observed.tap.map(Accelerator::DoubleTap))
    }

    pub fn hwnd(&self) -> usize {
        self.observed.hwnd
    }

    pub fn fresh(&self) -> bool {
        // SAFETY: The low-level hook timestamp and this process use the same system tick clock.
        let now = unsafe { GetTickCount() };
        now.wrapping_sub(self.observed.at) < TIMEOUT_MS && now.wrapping_sub(self.settled_at) < 250
    }

    pub fn desktop_authorized(&self) -> bool {
        on_input_desktop() && self.target.intact()
    }

    pub fn authorized(&self) -> bool {
        self.target.authorized()
    }

    pub fn current(&self, epoch: &AtomicU64) -> bool {
        // This stays usable during the bounded selection read after the initial release wait.
        valid(self.observed, self.target, epoch) && !held_for(self.observed)
    }
}

impl Wait {
    pub fn start(observed: Observed, allow_empty: bool) -> Option<Self> {
        let target = CapturedTarget::capture(observed.hwnd, allow_empty)?;
        INPUT.with_borrow_mut(|input| {
            if let Some(input) = input {
                input.release = Some(ReleaseInput::start(observed));
            }
        });
        Some(Self {
            observed,
            target,
            release: Release::new(observed.at),
        })
    }

    pub fn id(&self) -> u16 {
        self.observed.id
    }

    pub fn poll(&mut self, epoch: &AtomicU64) -> ReleaseStep {
        // SAFETY: GetTickCount uses the same wrapping clock as the low-level hook timestamp.
        let now = unsafe { GetTickCount() };
        let refresh = INPUT.with_borrow_mut(|input| {
            let release = input.as_mut()?.release.as_mut()?;
            Some((release.epoch, std::mem::take(&mut release.repressed)))
        });
        if let Some((epoch, repressed)) = refresh {
            self.observed.epoch = epoch;
            if repressed {
                self.release.restart_quiet();
            }
        }
        let valid = valid(self.observed, self.target, epoch);
        self.release
            .poll(now, valid && held_for(self.observed), valid)
    }

    pub fn ready(self, id: String) -> Ready {
        // SAFETY: GetTickCount does not access caller memory.
        let settled_at = unsafe { GetTickCount() };
        Ready {
            id,
            observed: self.observed,
            target: self.target,
            settled_at,
        }
    }
}

pub(super) fn observe(msg: &MSG, registrar: &Registrar, epoch: &AtomicU64) -> Option<Observed> {
    INPUT.with_borrow_mut(|state| {
        let input = state.as_mut()?;
        if msg.message == TAP {
            return input.completed_tap.take();
        }
        let id = u16::try_from(msg.wParam.0).ok()?;
        let lparam = u32::try_from(msg.lParam.0).ok()?;
        let chord = Chord {
            modifiers: (lparam & 15) as u8,
            vk: u8::try_from(lparam >> 16).ok()?,
        };
        let shortcut_id = registrar.chord_name(id, chord)?;
        let hook_observed = input
            .pressed
            .is_some_and(|press| press.id == id && press.chord == Some(chord));
        let hwnd = foreground();
        let uipi_suppressed = !hook_observed
            && !gating::requires_target_authorization(shortcut_id)
            && foreground_uipi_suppressed(hwnd);
        let desktop_authorized = uipi_suppressed && on_input_desktop();
        match gating::admit_wm_hotkey(
            shortcut_id,
            hook_observed,
            uipi_suppressed,
            desktop_authorized,
        ) {
            HotKeyAdmission::AcceptHook => input.pressed.take(),
            HotKeyAdmission::AcceptUipiFallback => {
                input.pressed = None;
                // SAFETY: GetTickCount matches the wrapping clock used by Release and Ready::fresh.
                let at = unsafe { GetTickCount() };
                Some(Observed {
                    id,
                    chord: Some(chord),
                    tap: None,
                    hwnd,
                    at,
                    epoch: epoch.load(Ordering::Acquire),
                })
            }
            HotKeyAdmission::Reject => None,
        }
    })
}

fn valid(observed: Observed, target: CapturedTarget, epoch: &AtomicU64) -> bool {
    epoch.load(Ordering::Acquire) == observed.epoch && target.intact()
}

fn held_for(observed: Observed) -> bool {
    observed.chord.is_some_and(|chord| held(chord.vk))
        || Modifier::SIDES
            .into_iter()
            .flat_map(|(_, sides)| sides)
            .any(held)
}

/// Scope is the single currently accepted shortcut. Hardware input still advances the shared
/// epoch. Only events for that shortcut can renew its release wait, and only while its previous
/// epoch is current. The next unrelated event makes recovery impossible for this wait.
pub(super) struct ReleaseInput {
    observation: Observed,
    epoch: u64,
    repressed: bool,
}

impl ReleaseInput {
    fn start(observation: Observed) -> Self {
        Self {
            epoch: observation.epoch,
            observation,
            repressed: false,
        }
    }

    pub fn key(&mut self, vk: u8, down: bool, before: u64, after: u64) {
        if before != self.epoch || (before == after && !down) {
            return;
        }
        let chord = self.observation.chord;
        let modifiers = chord.map_or_else(
            || self.observation.tap.map_or(0, Modifier::mask),
            |chord| chord.modifiers,
        );
        if chord.is_some_and(|chord| chord.vk == vk)
            || Modifier::SIDES
                .into_iter()
                .any(|(modifier, keys)| modifiers & modifier.mask() != 0 && keys.contains(&vk))
        {
            self.epoch = after;
            self.repressed |= down && before != after;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_matching_keys_can_renew_the_release_epoch() {
        let mut release = ReleaseInput::start(Observed {
            id: 1,
            chord: Some(ai_win_core::hotkeys::Chord {
                vk: b'K',
                modifiers: Modifier::Control.mask(),
            }),
            tap: None,
            hwnd: 0,
            at: 0,
            epoch: 1,
        });
        release.key(0xa3, true, 1, 2);
        release.key(0xa3, false, 2, 3);
        assert_eq!(release.epoch, 3);
        assert!(release.repressed);
        release.key(b'Y', true, 3, 4);
        release.key(b'K', true, 4, 5);
        assert_eq!(release.epoch, 3);
    }
}
