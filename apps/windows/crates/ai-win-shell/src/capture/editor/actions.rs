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
            controls.status(if data.history.review.known().is_empty() {
                localized(
                    self.locale,
                    "Finish or cancel the scan.",
                    "请先完成或取消识别。",
                )
            } else {
                localized(
                    self.locale,
                    "Apply mosaic to the marked areas.",
                    "请对标记区域应用马赛克。",
                )
            });
            return Ok(None);
        }
        match action {
            Action::Cancel => return Ok(Some(EditOutcome::Cancelled)),
            Action::Long => {
                if let Some(review) = data.history.scroll_review() {
                    return Ok(Some(EditOutcome::Long(review)));
                }
                controls.status(localized(
                    self.locale,
                    "Long capture would reveal areas hidden in this edit.",
                    "长截图会重新显示本次编辑中已遮盖或裁去的区域。",
                ));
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
                    controls.status(localized(
                        self.locale,
                        "Preview the marked areas and apply mosaic before continuing.",
                        "请预览标记区域并应用马赛克。",
                    ));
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

impl super::Editor {
    pub(in crate::capabilities::surfaces::capture) fn open_scrolled(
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
