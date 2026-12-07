use super::{
    Capture,
    job::{self, Permit},
    store::{EXPIRED, Kind, Update},
};
use crate::{
    app::{
        module_windows::{
            Caller,
            capture_delivery::{FolderOwner, WritableFolder, choose_folder},
        },
        platform::Apartment,
    },
    capabilities::shell_modules::RendererCall,
    win32::Surface,
};
use ai_win_core::capabilities::arbiter::DeviceResource;
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::mpsc::{Receiver, TryRecvError},
};

enum Request {
    Pick,
    Set(PathBuf),
}

pub(in crate::capabilities::surfaces::capture) struct Pending {
    caller: Caller,
    owner: FolderOwner,
    kind: Kind,
    result: Receiver<Outcome>,
    permit: Permit<RendererCall>,
}

type Outcome = Result<Option<(WritableFolder, bool)>, String>;

impl Pending {
    fn retire(&self, result: Result<Value, String>) {
        if let Some(reply) = self.permit.take() {
            reply.complete(result);
        }
    }
}

impl Capture {
    pub(in crate::capabilities::surfaces::capture) fn save_location(
        &self,
        caller: &Caller,
        method: &str,
        args: &Value,
        reply: RendererCall,
    ) {
        if !self.location_allowed(caller) || !reply.is_active() {
            return reply.complete(Err(EXPIRED.into()));
        }
        let kind = match args["kind"].as_str() {
            Some("screenshot") => Kind::Screenshot,
            Some("recording") => Kind::Recording,
            _ => return reply.complete(Err("Unknown capture type.".into())),
        };
        let request = match method {
            "saveLocation.state" => {
                return reply.complete(Ok(self.preferences.borrow().location(kind)));
            }
            "saveLocation.pick" => Request::Pick,
            "saveLocation.set" => match args.get("path") {
                Some(Value::Null) => {
                    let result = self.commit_location(kind, Update::Clear, || {
                        self.location_allowed(caller) && reply.is_active()
                    });
                    return reply.complete(result);
                }
                Some(Value::String(text)) => match self.preferences.borrow().remembered(kind, text)
                {
                    Some(path) => Request::Set(path),
                    None => {
                        return reply.complete(Err("Choose a previously selected folder.".into()));
                    }
                },
                _ => return reply.complete(Err("Invalid folder selection.".into())),
            },
            _ => return reply.complete(Err("Unknown save-location operation.".into())),
        };
        if !super::super::interactive() || self.location_pick.borrow().is_some() {
            return reply.complete(Err(
                "The save-location picker is unavailable or busy.".into()
            ));
        }
        let Some(owner) = FolderOwner::new(caller.owner) else {
            return reply.complete(Err(EXPIRED.into()));
        };
        let lease = if matches!(request, Request::Pick) {
            match self.devices.claim(&[DeviceResource::Dialog]) {
                Ok(lease) => Some(lease),
                Err(error) => return reply.complete(Err(error.into())),
            }
        } else {
            None
        };
        let permit = Permit::new(reply);
        let result = job::start(permit.clone(), lease, self.wake.clone(), move |permit| {
            let active = || {
                permit.active(RendererCall::is_active)
                    && owner.current()
                    && super::super::interactive()
            };
            if !active() {
                return Err(EXPIRED.into());
            }
            match request {
                Request::Pick => {
                    let _apartment = Apartment::open()?;
                    choose_folder(owner, &|| !active()).map(|path| path.map(|path| (path, true)))
                }
                Request::Set(path) => WritableFolder::open(path).map(|path| Some((path, false))),
            }
        });
        match result {
            Ok(result) => {
                self.location_pick.replace(Some(Pending {
                    caller: Caller {
                        owner: caller.owner,
                        surface: caller.surface.clone(),
                        document: caller.document,
                        token: caller.token,
                    },
                    owner,
                    kind,
                    result,
                    permit,
                }));
            }
            Err(error) => {
                if let Some(reply) = permit.take() {
                    reply.complete(Err(format!(
                        "Could not open the save-location worker: {error}"
                    )));
                }
            }
        }
    }

    fn location_allowed(&self, caller: &Caller) -> bool {
        matches!(caller.surface, Surface::Panel | Surface::Settings) && self.windows.admits(caller)
    }

    fn commit_location(
        &self,
        kind: Kind,
        update: Update,
        active: impl Fn() -> bool,
    ) -> Result<Value, String> {
        let path = self.windows.capture_preferences()?;
        let (response, next) = self
            .preferences
            .borrow()
            .update_location(kind, update, &path, active)?;
        if let Some(next) = next {
            self.preferences.replace(next);
        }
        Ok(response)
    }

    pub(in crate::capabilities::surfaces::capture) fn advance_location(&self) {
        let Some(pending) = self.location_pick.take() else {
            return;
        };
        let authorized = || {
            self.location_allowed(&pending.caller)
                && pending.owner.current()
                && pending.permit.active(RendererCall::is_active)
                && super::super::interactive()
        };
        if !authorized() {
            pending.retire(Err(EXPIRED.into()));
            if matches!(pending.result.try_recv(), Err(TryRecvError::Empty)) {
                self.location_pick.replace(Some(pending));
            }
            return;
        }
        let result = match pending.result.try_recv() {
            Ok(result) => result,
            Err(TryRecvError::Empty) => {
                self.location_pick.replace(Some(pending));
                return;
            }
            Err(TryRecvError::Disconnected) => Err("The save-location picker stopped.".into()),
        };
        let result = result.and_then(|choice| {
            if let Some((folder, remember)) = choice {
                let path = folder.path().to_path_buf();
                let update = if remember {
                    Update::Remember(path)
                } else {
                    Update::Set(path)
                };
                self.commit_location(pending.kind, update, || {
                    authorized()
                        && folder.current()
                        && self.windows.capture_folder_allowed(folder.path())
                })
            } else {
                self.commit_location(pending.kind, Update::Keep, authorized)
            }
        });
        pending.retire(result);
    }

    pub(in crate::capabilities::surfaces::capture) fn cancel_location(&self) {
        if let Some(pending) = self.location_pick.take() {
            pending.retire(Err(EXPIRED.into()));
        }
    }
}
