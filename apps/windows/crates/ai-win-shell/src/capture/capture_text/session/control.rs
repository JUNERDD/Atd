use super::*;
use crate::capabilities::clipboard;
use ai_win_core::capabilities::{arbiter::DeviceResource, surfaces::RendererSurface::Panel};

impl Session {
    pub(super) fn act(
        &mut self,
        action: Action,
        text: Option<String>,
        capture: &Capture,
        request: &Request,
        editor: &Editor,
        commands: &[Command],
    ) -> Result<Outcome, String> {
        match action {
            Action::Cancel => return Ok(Outcome::Closed),
            Action::CommandPage(page) if matches!(self.phase, Phase::Draft(_)) => {
                self.command_page = page;
                self.dirty = true;
            }
            Action::Ask | Action::Run(_) => {
                let choice = match action {
                    Action::Ask => {
                        let Some(question) = text.as_deref().map(str::trim).filter(|q| {
                            !q.is_empty() && q.encode_utf16().count() <= 4096 && !q.contains('\0')
                        }) else {
                            return Ok(Outcome::Working);
                        };
                        Choice::Question(question.to_owned())
                    }
                    Action::Run(id)
                        if self.reading.bounds.is_some()
                            && commands.iter().any(|command| command.id == id) =>
                    {
                        Choice::Command(id)
                    }
                    _ => return Ok(Outcome::Working),
                };
                let Phase::Draft(image) = &mut self.phase else {
                    return Ok(Outcome::Working);
                };
                let Some(pixels) = image.take() else {
                    return Ok(Outcome::Closed);
                };
                if !editor.text_status(self.editor_id, TextStatus::Running) {
                    return Ok(Outcome::Closed);
                }
                let result = save::capture_text(
                    &capture.relay,
                    capture.api.clone(),
                    request.endpoint.clone(),
                    pixels,
                    self.live.clone(),
                    request.lifetime.live.clone(),
                    capture.wake.clone(),
                );
                self.phase = Phase::Importing { result, choice };
                self.dirty = true;
            }
            _ => return self.act_run(action, text, capture, request, editor),
        }
        Ok(Outcome::Working)
    }

    fn act_run(
        &mut self,
        action: Action,
        text: Option<String>,
        capture: &Capture,
        request: &Request,
        editor: &Editor,
    ) -> Result<Outcome, String> {
        let Phase::Run(run) = &mut self.phase else {
            return Ok(Outcome::Working);
        };
        let mut event = None;
        match action {
            Action::Stop if !run.stopping => {
                run.stopping = true;
                event = Some(("stop", None));
            }
            Action::Open => {
                self.event(&capture.windows, request.token, "open", None)?;
                self.announced = false;
                return Ok(Outcome::Opened);
            }
            Action::Apply if run.current.state == State::Done && !run.current.marks.is_empty() => {
                if !editor.apply_text_result(self.editor_id, run.current.marks.clone()) {
                    return Err("The screenshot changed or the marks no longer fit.".into());
                }
                return Ok(Outcome::Closed);
            }
            Action::Copy if run.current.state == State::Done && run.current.output == "copy" => {
                let _lease = capture.devices.claim(&[DeviceResource::Clipboard])?;
                clipboard::write(capture.windows.owner(Panel)?.hwnd, &run.current.text)?;
                let _ = editor.text_status(self.editor_id, TextStatus::Copied);
                return Ok(Outcome::Closed);
            }
            Action::Adjust => run.adjusting = true,
            Action::SendAdjust => {
                if let Some(text) = text.filter(|t| {
                    !t.trim().is_empty() && t.encode_utf16().count() <= 2000 && !t.contains('\0')
                }) {
                    event = Some((
                        "adjust",
                        Some(("adjust", json!({"text":text,"adjustments":[]}))),
                    ));
                    run.adjusting = false;
                }
            }
            Action::Regenerate => event = Some(("regenerate", None)),
            Action::Version(version) => {
                event = Some(("version", Some(("version", json!(version)))))
            }
            _ => return Ok(Outcome::Working),
        }
        if let Some((kind, args)) = event {
            if kind != "stop" {
                run.awaits_update = true;
                run.current.state = State::Working;
                run.expires = Instant::now() + RUN_LIMIT;
            }
            self.event(&capture.windows, request.token, kind, args)?;
        }
        self.dirty = true;
        Ok(Outcome::Working)
    }
}
