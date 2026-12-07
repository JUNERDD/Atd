use super::{
    Action, Controls, Data, EditOutcome, Mark, PREVIEW_PIXELS, PinnedWindow, Region, State,
};
use windows::Win32::{Foundation::HWND, Graphics::Gdi::InvalidateRect};

impl State {
    pub(super) fn enqueue(&self, action: Action) {
        let mut events = self.actions.borrow_mut();
        if events.len() < 16 {
            events.push_back(action);
        }
    }

    pub(super) fn invalidate(hwnd: HWND) {
        // SAFETY: This only schedules the owned window for its next paint.
        let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
    }

    pub(super) fn cancel_text(&self) {
        self.text_session.borrow_mut().cancel();
    }

    pub(super) fn action(&self, action: Action, hwnd: HWND) -> Result<Option<EditOutcome>, String> {
        if matches!(action, Action::Color | Action::Font | Action::Size) {
            self.choose_style(hwnd, action);
            return Ok(None);
        }
        if matches!(
            action,
            Action::Tool(_)
                | Action::Undo
                | Action::Redo
                | Action::Ocr
                | Action::ApplySensitive
                | Action::AddText
                | Action::CancelText
                | Action::PreviewSensitive
                | Action::CancelSensitive
                | Action::RunCommand
                | Action::Pin
        ) {
            self.cancel_text();
        }
        let mut data = self.data.borrow_mut();
        let controls_ref = self.controls.borrow();
        let controls = controls_ref
            .as_ref()
            .ok_or("Screenshot controls are unavailable.")?;
        if data.history.review.blocks_output()
            && matches!(
                action,
                Action::Save | Action::Pin | Action::RunCommand | Action::Long
            )
        {
            let key = if data.history.review.known().is_empty() {
                "windows.capture.editor.status.finishOrCancelScan"
            } else {
                "windows.capture.editor.status.applyMosaic"
            };
            controls.status(self.locale.text(key).unwrap_or_default());
            return Ok(None);
        }
        match action {
            Action::Cancel => return Ok(Some(EditOutcome::Cancelled)),
            Action::Long => {
                if let Some(review) = data.history.scroll_review() {
                    return Ok(Some(EditOutcome::Long(review)));
                }
                controls.status(
                    self.locale
                        .text("windows.capture.editor.status.longRevealHidden")
                        .unwrap_or_default(),
                );
            }
            Action::RunCommand
                if self.remote.get().1
                    && data.history.can_export()
                    && data.selection.export_idle() =>
            {
                data.save_text(controls);
                if data.history.can_export() {
                    return Ok(Some(EditOutcome::PickCaptureCommand));
                }
            }
            Action::RunCommand => {}
            Action::Save => {
                data.save_text(controls);
                let pixels = data.history.render(i32::MAX, None)?;
                self.saved_history.replace(Some(data.history.snapshot()));
                return Ok(Some(EditOutcome::Saved(pixels)));
            }
            Action::Pin => {
                data.save_text(controls);
                let pixels = data.history.render(PREVIEW_PIXELS, None)?;
                match PinnedWindow::open(self.owner, pixels, self.locale) {
                    Ok(pin) => {
                        self.pin.replace(Some(pin));
                    }
                    Err(_) => controls.status(
                        self.locale
                            .text("windows.capture.editor.status.pinFailed")
                            .unwrap_or_default(),
                    ),
                }
            }
            Action::Tool(tool) => {
                data.tool = tool;
                data.drag = None;
                data.annotation = None;
                data.selection.clear(controls);
                data.repaint = true;
            }
            Action::Undo | Action::Redo => {
                if action == Action::Undo {
                    data.history.undo();
                } else {
                    data.history.redo();
                }
                data.selection.clear(controls);
                data.repaint = true;
            }
            Action::Color | Action::Font | Action::Size => {}
            Action::AddText => data.save_text(controls),
            Action::Ocr => {
                data.save_text(controls);
                let Data {
                    history, selection, ..
                } = &mut *data;
                selection.start(history, controls, self.locale, false);
            }
            Action::PreviewSensitive => {
                let Data {
                    history, selection, ..
                } = &mut *data;
                if history.review.known().is_empty() {
                    selection.start(history, controls, self.locale, true);
                } else {
                    selection.show_sensitive(history.review.known(), controls, self.locale);
                }
            }
            Action::CancelSensitive => {
                data.history.review.cancel_scan();
                data.selection.clear(controls);
                if !data.history.review.known().is_empty() {
                    controls.status(
                        self.locale
                            .text("windows.capture.editor.status.previewAndApply")
                            .unwrap_or_default(),
                    );
                }
                data.repaint = true;
            }
            Action::ApplySensitive => {
                if let Some(regions) = data.selection.preview().map(<[Region]>::to_vec) {
                    data.history.flatten_sensitive(regions)?;
                    self.history_invalidated.set(true);
                    data.repaint = true;
                    data.preview.take();
                    let Data {
                        history, selection, ..
                    } = &mut *data;
                    selection.start(history, controls, self.locale, false);
                }
            }
            Action::UseText => {
                if self.remote.get().0
                    && data.history.can_export()
                    && let Some((pixels, text, bounds)) =
                        data.selection.selection(data.history.crop())
                {
                    self.text_session.borrow_mut().queue(pixels, text, bounds);
                }
            }
            Action::CancelText => {
                controls.status(
                    self.locale
                        .text("windows.capture.editor.status.textCancelled")
                        .unwrap_or_default(),
                );
            }
            Action::Language if data.selection.language => {
                let _ = crate::win32::open_system_settings(hwnd, "system-language");
            }
            Action::Language => {}
        }
        drop(controls_ref);
        drop(data);
        self.layout(hwnd);
        Ok(None)
    }
}

impl Data {
    pub(super) fn save_text(&mut self, controls: &Controls) {
        if let Some(point) = self.annotation.take() {
            let value = controls.value();
            if !value.trim().is_empty() {
                self.add_mark(Mark::Text(point, value, self.style), controls);
            }
        }
    }

    pub(super) fn add_mark(&mut self, mark: Mark, controls: &Controls) {
        self.selection.clear(controls);
        if !self.history.push(mark) {
            controls.status(
                controls
                    .locale
                    .text("windows.capture.editor.status.undoBeforeAdding")
                    .unwrap_or_default(),
            );
        }
        self.repaint = true;
    }
}

impl super::Editor {
    pub(in crate::capture) fn open_scrolled(
        owner: HWND,
        pixels: super::Pixels,
        locale: ai_win_core::localization::Locale,
        review: super::ScrollReview,
    ) -> Result<Self, String> {
        let history = super::History::from_scroll(pixels, review)?;
        let editor = Self::open_editor(owner, history, locale, false)?;
        if review == super::ScrollReview::Rescan {
            editor.state.action(Action::Ocr, editor.window.hwnd)?;
        }
        Ok(editor)
    }
}
