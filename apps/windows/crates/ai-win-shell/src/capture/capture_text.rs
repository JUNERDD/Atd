mod editor_flow;
mod launch;
mod presentation;
mod reading;
mod result;
mod session;

use super::{Capture, Request, Stage, editor, texture::Pixels};
use crate::app::module_windows::{Caller, overlays::Position};
use ai_win_core::capabilities::surfaces::{DocumentToken, RendererSurface::Panel};
pub(super) use launch::CommandPicker;
use presentation::Command;
use reading::{Reading, identifier};
pub(super) use result::{Mark, MarkKind};
use serde_json::{Value, json};
pub(super) use session::Session;

#[derive(Default)]
pub(super) struct Commands {
    document: Option<DocumentToken>,
    screenshots: Vec<Command>,
    text: Vec<Command>,
}

impl Commands {
    fn capture(&self, token: DocumentToken) -> &[Command] {
        if self.document == Some(token) {
            &self.screenshots
        } else {
            &[]
        }
    }

    fn text(&self, token: DocumentToken) -> &[Command] {
        if self.document == Some(token) {
            &self.text
        } else {
            &[]
        }
    }

    fn set(&mut self, token: DocumentToken, input: &Value) -> Result<(), String> {
        let screenshots = parse_commands(&input["commands"])?;
        let text = parse_commands(&input["textCommands"])?;
        *self = Self {
            document: Some(token),
            screenshots,
            text,
        };
        Ok(())
    }
}

fn parse_commands(input: &Value) -> Result<Vec<Command>, String> {
    let commands = input
        .as_array()
        .filter(|rows| rows.len() <= 64)
        .ok_or("Invalid screenshot command list.")?;
    let mut offered = Vec::new();
    for row in commands {
        let id = row["id"]
            .as_str()
            .filter(|id| identifier(id))
            .ok_or("Invalid screenshot command id.")?;
        let name = row["name"]
            .as_str()
            .filter(|title| !title.trim().is_empty())
            .ok_or("Invalid screenshot command name.")?;
        if offered.iter().any(|command: &Command| command.id == id) {
            return Err("Duplicate screenshot command.".into());
        }
        offered.push(Command {
            id: id.into(),
            name: name
                .chars()
                .filter(|ch| !ch.is_control())
                .take(80)
                .collect(),
        });
    }
    Ok(offered)
}

impl Capture {
    pub(super) fn text_call(
        &self,
        caller: &Caller,
        method: &str,
        args: &Value,
    ) -> Result<Value, String> {
        let token = caller
            .token
            .filter(|token| token.surface() == Panel && self.windows.admits(caller))
            .ok_or("Screenshot text belongs to the task panel.")?;
        if method == "screenshotToolbar.set" {
            self.text_commands.borrow_mut().set(token, args)?;
            return Ok(json!({}));
        }
        if let Some(request) = self.request.borrow_mut().as_mut()
            && request.token == token
            && self.active(request)
            && let Some(session) = request.text.as_mut()
        {
            session.update(args);
        }
        Ok(json!({}))
    }

    pub(super) fn close_text(&self, request: &mut Request) {
        if let Some(mut session) = request.text.take() {
            session.close(&self.windows, request.token);
        }
    }

    /// Called after Editor::poll so click, undo and close invalidate the run before any new
    /// submission or application is processed. The user still owns the image in its editor.
    pub(super) fn drive_text(
        &self,
        request: &mut Request,
        intent: Option<editor::TextIntent>,
    ) -> bool {
        use editor::{TextIntent, TextStatus};
        match intent {
            Some(TextIntent::Cancel { id }) => {
                if request
                    .text
                    .as_ref()
                    .is_some_and(|session| session.editor_id() == id)
                {
                    self.close_text(request);
                }
            }
            Some(TextIntent::Run {
                id,
                pixels,
                selection,
                selection_bounds,
            }) => {
                self.close_text(request);
                let result =
                    self.begin_text(request.token, id, pixels, selection, selection_bounds);
                match result {
                    Ok(session) => request.text = Some(session),
                    Err(_) => {
                        if let Stage::Editing(editor) = &request.stage {
                            let _ = editor.text_status(id, TextStatus::Failed);
                        }
                    }
                }
            }
            None => {}
        }
        let Stage::Editing(editor) = &request.stage else {
            return false;
        };
        let Some(mut session) = request.text.take() else {
            return false;
        };
        let commands = self.text_commands.borrow();
        let outcome = session.tick(self, request, editor, commands.text(request.token));
        match outcome {
            session::Outcome::Working => request.text = Some(session),
            session::Outcome::Closed => {
                session.close(&self.windows, request.token);
                let _ = editor.text_status(session.editor_id(), TextStatus::Cancelled);
            }
            session::Outcome::Opened => return true,
        }
        false
    }

    fn begin_text(
        &self,
        token: DocumentToken,
        id: u64,
        pixels: Pixels,
        selection: String,
        selection_bounds: [u32; 4],
    ) -> Result<Session, String> {
        let reading = Reading::new(selection, selection_bounds)?;
        let overlay = self.windows.overlay(token, Position::Center)?;
        Session::new(overlay, id, pixels, reading)
    }
}
