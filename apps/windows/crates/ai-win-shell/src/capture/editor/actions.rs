use super::{Action, Data, EditOutcome, PREVIEW_PIXELS, PinnedWindow, Region, State, localized};
use windows::Win32::Foundation::HWND;

impl State {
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
        if data.selection.preview().is_some() && matches!(action, Action::Save | Action::Pin) {
            controls.status(localized(
                self.locale,
                "Apply the mosaic or hide the preview before saving.",
                "请先应用马赛克或结束预览。",
            ));
            return Ok(None);
        }
        match action {
            Action::Cancel => return Ok(Some(EditOutcome::Cancelled)),
            Action::Long => return Ok(Some(EditOutcome::Long)),
            Action::RunCommand
                if self.remote.get().1
                    && data.history.can_export()
                    && data.selection.export_idle() =>
            {
                data.save_text(controls);
                return Ok(Some(EditOutcome::PickCaptureCommand));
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
                    Err(_) => controls.status(localized(
                        self.locale,
                        "Windows could not pin the screenshot.",
                        "Windows 无法贴图。",
                    )),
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
                if data.selection.scanned() || !data.history.review.known().is_empty() {
                    let Data {
                        history, selection, ..
                    } = &mut *data;
                    selection.toggle_preview(history.review.known(), controls, self.locale);
                } else {
                    let Data {
                        history, selection, ..
                    } = &mut *data;
                    selection.start(history, controls, self.locale, true);
                }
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
                controls.status(localized(
                    self.locale,
                    "Text action cancelled.",
                    "已取消文字操作。",
                ));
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
