#[cfg(windows)]
mod actions;
#[cfg(windows)]
mod apply_text;
#[cfg(windows)]
pub(super) mod canvas;
#[cfg(windows)]
mod controls;
#[cfg(windows)]
mod draft;
#[cfg(windows)]
mod glyph;
#[cfg_attr(not(windows), allow(dead_code))]
mod history;
#[cfg(windows)]
mod labels;
#[cfg(windows)]
mod layout;
#[cfg_attr(not(windows), allow(dead_code))]
mod raster;
#[cfg(windows)]
mod readback;
#[cfg_attr(not(windows), allow(dead_code))]
mod recognition;
#[cfg_attr(not(windows), allow(dead_code))]
mod render;
#[cfg_attr(not(windows), allow(dead_code))]
mod review;
#[cfg_attr(not(windows), allow(dead_code))]
mod sensitive;
#[cfg(windows)]
mod style_menu;
#[cfg_attr(not(windows), allow(dead_code))]
mod text;
#[cfg_attr(not(windows), allow(dead_code))]
mod text_intent;
#[cfg(windows)]
mod toolbar_paint;
#[cfg(windows)]
pub(super) mod window;
#[cfg(windows)]
mod wndproc;

#[cfg(windows)]
use {
    self::{
        canvas::Canvas,
        controls::{Action, Controls},
        draft::Draft,
        history::{History, Mark, Point, Region, Style, Tool},
        readback::Selection,
        text_intent::TextSession,
        window::{Kind, Window},
    },
    super::{pinned_window::PinnedWindow, texture::Pixels},
    crate::hotkeys::keyboard_handoff::on_input_desktop,
    ai_win_core::localization::Locale,
    std::{
        cell::{Cell, RefCell},
        collections::VecDeque,
    },
    windows::{
        Win32::{Foundation::HWND, UI::WindowsAndMessaging::*},
        core::w,
    },
};

#[cfg(windows)]
pub(super) use {
    history::HistorySnapshot,
    review::ScrollReview,
    text_intent::{TextIntent, TextStatus},
};

#[cfg(windows)]
const PREVIEW_PIXELS: i32 = 1280;

#[cfg(windows)]
pub(super) enum EditOutcome {
    Saved(Pixels),
    Cancelled,
    Long(ScrollReview),
    PickCaptureCommand,
}

#[cfg(windows)]
pub(super) struct Editor {
    window: Window,
    state: Box<State>,
}

#[cfg(windows)]
struct State {
    live: Cell<bool>,
    owner: HWND,
    locale: Locale,
    actions: RefCell<VecDeque<Action>>,
    data: RefCell<Data>,
    controls: RefCell<Option<Controls>>,
    pin: RefCell<Option<PinnedWindow>>,
    text_session: RefCell<TextSession>,
    saved_history: RefCell<Option<HistorySnapshot>>,
    history_invalidated: Cell<bool>,
    remote: Cell<(bool, bool)>,
}

#[cfg(windows)]
struct Data {
    history: History,
    canvas: Canvas,
    tool: Tool,
    style: Style,
    drag: Option<Draft>,
    annotation: Option<Point>,
    selection: Selection,
    preview: Option<Pixels>,
    repaint: bool,
}

#[cfg(windows)]
impl Editor {
    pub fn open(
        owner: HWND,
        pixels: Pixels,
        locale: Locale,
        can_scroll: bool,
    ) -> Result<Self, String> {
        Self::open_editor(owner, History::new(pixels)?, locale, can_scroll)
    }

    pub fn open_with_history(
        owner: HWND,
        history: HistorySnapshot,
        locale: Locale,
        can_scroll: bool,
    ) -> Result<Self, String> {
        Self::open_editor(owner, history.open(), locale, can_scroll)
    }

    fn open_editor(
        owner: HWND,
        history: History,
        locale: Locale,
        can_scroll: bool,
    ) -> Result<Self, String> {
        if owner.is_invalid() || !on_input_desktop() {
            return Err("The screenshot editor owner is unavailable.".into());
        }
        let state = Box::new(State {
            owner,
            locale,
            live: Cell::new(true),
            actions: RefCell::default(),
            controls: RefCell::default(),
            pin: RefCell::default(),
            text_session: RefCell::default(),
            saved_history: RefCell::default(),
            history_invalidated: Cell::new(false),
            remote: Cell::default(),
            data: RefCell::new(Data {
                history,
                canvas: Canvas::default(),
                tool: Tool::Crop,
                style: Style::default(),
                drag: None,
                annotation: None,
                selection: Selection::default(),
                preview: None,
                repaint: true,
            }),
        });
        let kind = Kind {
            class: w!("AtdScreenshotEditor"),
            procedure: Some(wndproc::handle),
            extended: WS_EX_TOOLWINDOW,
            style: WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            width: 1040,
            height: 780,
        };
        let title = locale
            .text("windows.capture.editor.title")
            .unwrap_or("Screenshot editor");
        let window = Window::open(
            title,
            owner,
            std::ptr::from_ref(state.as_ref()).cast(),
            kind,
        )?;
        state
            .controls
            .replace(Some(Controls::open(window.hwnd, locale, can_scroll)?));
        state.layout(window.hwnd);
        window.show(true);
        Ok(Self { window, state })
    }

    pub fn poll(&mut self) -> Result<Option<EditOutcome>, String> {
        // SAFETY: IsWindow accepts the opaque owner HWND and does not dereference it.
        let owner_live = unsafe { IsWindow(Some(self.state.owner)) }.as_bool();
        if !self.state.live.get() || !on_input_desktop() || !owner_live {
            self.close();
            return Ok(Some(EditOutcome::Cancelled));
        }
        let action = self.state.actions.borrow_mut().pop_front();
        if let Some(action) = action
            && let Some(outcome) = self.state.action(action, self.window.hwnd)?
        {
            if !matches!(outcome, EditOutcome::PickCaptureCommand) {
                self.close();
            }
            return Ok(Some(outcome));
        }
        let changed = if let Some(controls) = self.state.controls.borrow().as_ref() {
            let mut data = self.state.data.borrow_mut();
            let Data {
                history, selection, ..
            } = &mut *data;
            selection.poll(history, controls, self.state.locale)
        } else {
            false
        };
        if changed {
            self.state.layout(self.window.hwnd);
        }
        Ok(None)
    }

    pub fn remote_actions(&self, text: bool, commands: bool) {
        let mode = (text, commands);
        if self.state.remote.replace(mode) != mode && self.state.live.get() {
            self.state.layout(self.window.hwnd);
        }
    }

    pub fn export_for_command(&self) -> Result<(Pixels, Option<HistorySnapshot>), String> {
        if !self.state.live.get() || !on_input_desktop() || !self.state.remote.get().1 {
            return Err("The capture command is unavailable.".into());
        }
        let data = self.state.data.borrow();
        if !data.history.can_export() || !data.selection.export_idle() || data.annotation.is_some()
        {
            return Err(
                "Review the screenshot and complete any pending edits before sending.".into(),
            );
        }
        Ok((
            data.history.render(i32::MAX, None)?,
            Some(data.history.snapshot()),
        ))
    }

    pub fn take_history(&self) -> Option<HistorySnapshot> {
        self.state.saved_history.borrow_mut().take()
    }

    pub fn take_history_invalidated(&self) -> bool {
        self.state.history_invalidated.replace(false)
    }

    pub fn take_pin(&self) -> Option<PinnedWindow> {
        self.state.pin.borrow_mut().take()
    }

    pub fn take_text_intent(&self) -> Option<TextIntent> {
        self.state.text_session.borrow_mut().take()
    }

    pub fn text_current(&self, id: u64) -> bool {
        self.state.live.get() && self.state.text_session.borrow().current(id)
    }

    pub fn text_status(&self, id: u64, status: TextStatus) -> bool {
        if !self.state.live.get()
            || !on_input_desktop()
            || !self.state.text_session.borrow_mut().status(id, status)
        {
            return false;
        }
        if let Some(controls) = self.state.controls.borrow().as_ref() {
            let key = match status {
                TextStatus::Running => "windows.capture.editor.status.processingText",
                TextStatus::Done => "windows.capture.editor.status.textReady",
                TextStatus::Copied => "captureText.note.copied",
                TextStatus::Failed => "windows.capture.editor.status.textFailed",
                TextStatus::Cancelled => "windows.capture.editor.status.textCancelled",
            };
            controls.status(self.state.locale.text(key).unwrap_or_default());
        }
        self.state.layout(self.window.hwnd);
        true
    }

    fn close(&mut self) {
        self.state.text_session.borrow_mut().cancel();
        if self.state.live.get() {
            self.window.close();
        } else {
            self.window.hwnd = HWND::default();
        }
    }
}

#[cfg(windows)]
impl Drop for Editor {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(all(windows, test))]
mod tests;
