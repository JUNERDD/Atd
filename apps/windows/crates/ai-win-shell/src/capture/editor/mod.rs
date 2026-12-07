mod actions;
mod apply_text;
pub(super) mod canvas;
mod controls;
mod draft;
mod glyph;
mod history;
mod raster;
mod readback;
mod recognition;
mod render;
mod review;
mod sensitive;
mod style_menu;
mod text;
mod text_intent;
pub(super) mod window;
mod wndproc;

use self::{
    canvas::Canvas,
    controls::{Action, Context, Controls, localized},
    draft::Draft,
    history::{History, Mark, Point, Region, Style, Tool},
    readback::Selection,
    text_intent::TextSession,
    window::{Kind, Window},
};
use super::{pinned_window::PinnedWindow, texture::Pixels};
use crate::capabilities::surfaces::hotkeys::keyboard_handoff::on_input_desktop;
use ai_win_core::localization::Locale;
use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
};
use windows::{
    Win32::{Foundation::HWND, Graphics::Gdi::InvalidateRect, UI::WindowsAndMessaging::*},
    core::w,
};

pub(super) use history::HistorySnapshot;
pub(super) use review::ScrollReview;
pub(super) use text_intent::{TextIntent, TextStatus};

const PREVIEW_PIXELS: i32 = 1280;

pub(super) enum EditOutcome {
    Saved(Pixels),
    Cancelled,
    Long(ScrollReview),
    PickCaptureCommand,
}

pub(super) struct Editor {
    window: Window,
    state: Box<State>,
}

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
        let title = localized(locale, "Screenshot editor", "截图标注");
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
            let locale = self.state.locale;
            controls.status(match status {
                TextStatus::Running => {
                    localized(locale, "Processing selected text…", "正在处理所选文字…")
                }
                TextStatus::Done => {
                    localized(locale, "The text result is ready.", "文字处理结果已就绪。")
                }
                TextStatus::Failed => localized(
                    locale,
                    "The text action failed. Try again.",
                    "文字操作失败。请重试。",
                ),
                TextStatus::Cancelled => {
                    localized(locale, "Text action cancelled.", "已取消文字操作。")
                }
            });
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

impl Drop for Editor {
    fn drop(&mut self) {
        self.close();
    }
}

impl State {
    fn layout(&self, hwnd: HWND) {
        let data = self.data.borrow();
        if let Some(controls) = self.controls.borrow_mut().as_mut() {
            controls.layout(
                hwnd,
                data.style,
                Context {
                    tool: data.tool,
                    undo: data.history.can_undo(),
                    redo: data.history.can_redo(),
                    text_pending: data.annotation.is_some(),
                    reading: data.selection.active,
                    language: data.selection.language,
                    scanning: data.selection.busy(),
                    output_blocked: data.history.review.blocks_output(),
                    can_scroll: data.history.scroll_review().is_some(),
                    scan_unresolved: data.history.review.unresolved(),
                    sensitive_preview: data.selection.preview().is_some(),
                    text_ready: self.remote.get().0
                        && data.history.can_export()
                        && data.selection.ready(),
                    command_ready: self.remote.get().1
                        && data.history.can_export()
                        && data.selection.export_idle(),
                    text_busy: self.text_session.borrow().busy(),
                },
            );
        }
        Self::invalidate(hwnd);
    }

    fn enqueue(&self, action: Action) {
        let mut events = self.actions.borrow_mut();
        if events.len() < 16 {
            events.push_back(action);
        }
    }

    fn invalidate(hwnd: HWND) {
        // SAFETY: This only schedules the owned window for its next paint.
        let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
    }

    fn cancel_text(&self) {
        self.text_session.borrow_mut().cancel();
    }
}

impl Data {
    fn save_text(&mut self, controls: &Controls) {
        if let Some(point) = self.annotation.take() {
            let value = controls.value();
            if !value.trim().is_empty() {
                self.add_mark(Mark::Text(point, value, self.style), controls);
            }
        }
    }

    fn add_mark(&mut self, mark: Mark, controls: &Controls) {
        self.selection.clear(controls);
        if !self.history.push(mark) {
            controls.status("Undo an edit before adding another annotation.");
        }
        self.repaint = true;
    }
}

#[cfg(test)]
mod tests;
