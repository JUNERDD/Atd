use super::{
    Capture, Request, Stage, editor,
    launch::{CommandPicker, Pick},
};
use crate::capabilities::surfaces::capture::{
    cancelled, clipboard_image,
    preferences::{Action, Long},
    save, scroll,
    texture::Pixels,
};
use ai_win_core::capabilities::{arbiter::DeviceResource, surfaces::RendererSurface::Panel};
use std::time::{Duration, Instant};

impl Capture {
    pub(in crate::capabilities::surfaces::capture) fn advance_editor(&self, mut request: Request) {
        let Stage::Editing(editor) = &mut request.stage else {
            return;
        };
        if let Some(pin) = editor.take_pin() {
            self.pin.replace(Some((request.token, pin)));
        }
        let allow = request.allow_launch && !request.long;
        let toolbar = self.text_commands.borrow();
        let commands = toolbar.capture(request.token);
        editor.remote_actions(request.allow_text, allow && !commands.is_empty());
        let outcome = editor.poll();
        if editor.take_history_invalidated()
            && let Some(id) = &request.source_resource
        {
            self.edit_cache.borrow_mut().remove(id);
        }
        match outcome {
            Ok(None) => {
                let intent = editor.take_text_intent();
                if intent.is_some() {
                    request.command_choice.take();
                }
                if request.allow_text && self.drive_text(&mut request, intent) {
                    request.reply.complete(Ok(cancelled()));
                    return;
                }
            }
            Ok(Some(editor::EditOutcome::PickCaptureCommand)) => {
                self.close_text(&mut request);
                if allow && !commands.is_empty() {
                    request.command_choice =
                        CommandPicker::open(&self.windows, request.token, commands).ok();
                }
            }
            Ok(Some(editor::EditOutcome::Long(review))) => {
                self.close_text(&mut request);
                request.command_choice.take();
                let view = request
                    .source
                    .take()
                    .ok_or_else(|| "The chosen scrolling source is unavailable.".to_owned())
                    .and_then(|item| {
                        scroll::Scroll::open(
                            &self.windows,
                            request.token,
                            item,
                            self.devices.clone(),
                            request.crop,
                        )
                    });
                match view {
                    Ok(view) => {
                        request.long = true;
                        request.stage = Stage::Scrolling(view, review);
                        request.deadline = Instant::now() + Duration::from_secs(1800);
                    }
                    Err(error) => {
                        request.reply.complete(Err(error));
                        return;
                    }
                }
            }
            Ok(Some(editor::EditOutcome::Saved(pixels))) => {
                request.history = editor.take_history();
                self.save_from_editor(request, pixels);
                return;
            }
            Ok(Some(editor::EditOutcome::Cancelled)) => {
                self.close_text(&mut request);
                request.reply.complete(Ok(cancelled()));
                return;
            }
            Err(error) => {
                self.close_text(&mut request);
                request.reply.complete(Err(error));
                return;
            }
        }
        if let Some(choice) = &mut request.command_choice {
            match choice.poll(commands) {
                Pick::Waiting => {}
                Pick::Closed => {
                    request.command_choice.take();
                }
                Pick::Selected(launch) => {
                    request.command_choice.take();
                    if let Stage::Editing(editor) = &request.stage {
                        match editor.export_for_command() {
                            Ok((pixels, history)) => {
                                request.history = history;
                                request.launch = Some(launch);
                                self.save_from_editor(request, pixels);
                                return;
                            }
                            Err(error) => {
                                request.reply.complete(Err(error));
                                return;
                            }
                        }
                    }
                }
            }
        }
        self.request.replace(Some(request));
    }

    fn save_from_editor(&self, mut request: Request, pixels: Pixels) {
        self.close_text(&mut request);
        request.command_choice.take();
        if !self.active(&request) {
            request.reply.complete(Ok(cancelled()));
            return;
        }
        let prefs = self.preferences.borrow().confirm;
        let action = if request.long {
            if prefs.long_screenshot_confirm_action == Long::Copy {
                Action::Copy
            } else {
                Action::Attach
            }
        } else {
            prefs.normal(
                request.from_composer,
                request.allow_launch && request.launch.is_none(),
            )
        };
        if action != Action::Attach {
            let copied = (|| {
                let _lease = self.devices.claim(&[DeviceResource::Clipboard])?;
                clipboard_image::copy(self.windows.owner(Panel)?.hwnd, &pixels, || {
                    self.active(&request)
                })
            })();
            if copied.is_err() {
                if !self.active(&request) {
                    request.reply.complete(Ok(cancelled()));
                    return;
                }
                if action == Action::Copy {
                    request.copy_failed = true;
                }
            } else if action == Action::Copy {
                request.reply.complete(Ok(cancelled()));
                return;
            }
        }
        request.stage = Stage::Encoding(save::encode_long(&self.relay, pixels));
        request.deadline = Instant::now() + Duration::from_secs(120);
        self.request.replace(Some(request));
    }
}
