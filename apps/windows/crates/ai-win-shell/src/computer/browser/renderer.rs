use super::dialog::{Apartment, Dialog};
use super::{
    OWNER, Owner, Session, State, desktop,
    managed_chrome::{self, Browser},
    scope::Scope,
};
use crate::{
    app::module_windows::Caller,
    capabilities::{
        client::decode,
        shell_modules::{Extension, RendererCall},
    },
};
use ai_win_core::capabilities::arbiter::DeviceResource;
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    sync::{Arc, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};
use windows::Win32::Foundation::HWND;

pub(super) struct Bridge {
    pub owner: Arc<Owner>,
}

impl Extension for Bridge {
    fn calls(&self) -> &[&'static str] {
        &["computer.prepareBrowser", "computer.openProfile"]
    }

    fn start_call(&self, caller: &Caller, name: &str, params: &Value, reply: RendererCall) {
        let preparing = name == "computer.prepareBrowser";
        if !preparing && name != "computer.openProfile" {
            reply.complete(Err("Unsupported browser call".into()));
            return;
        }
        let lease = match self.owner.devices.claim(&[DeviceResource::Dialog]) {
            Ok(lease) => lease,
            Err(_) if preparing => {
                reply.complete(Ok(denied("busy")));
                return;
            }
            Err(message) => {
                reply.complete(Err(message.into()));
                return;
            }
        };
        let owner = self.owner.clone();
        let hwnd = caller.owner.0 as usize;
        let params = params.clone();
        let generation = owner.generation.load(Ordering::Acquire);
        let deadline = Instant::now() + Duration::from_secs(180);
        let _ = thread::Builder::new()
            .name("managed-browser-settings".into())
            .spawn(move || {
                let _lease = lease;
                let Some(_sta) = Apartment::start() else {
                    reply.complete(Err("The Windows browser dialog is unavailable".into()));
                    return;
                };
                let active = || {
                    reply.is_active()
                        && Instant::now() < deadline
                        && generation == owner.generation.load(Ordering::Acquire)
                };
                let dialog = Dialog {
                    owner: HWND(hwnd as *mut _),
                    active: &active,
                };
                let result = if !active() {
                    Err("The browser permission request expired".into())
                } else if preparing {
                    Ok(owner.prepare_profile(&dialog, &params))
                } else {
                    params["bindingId"]
                        .as_str()
                        .ok_or_else(|| "Invalid browser binding".into())
                        .and_then(|id| owner.open_profile(&dialog, id))
                        .map(|()| json!({}))
                };
                reply.complete(result);
            });
    }

    fn shutdown(&self) {
        self.owner.generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut slot) = OWNER.lock()
            && slot
                .as_ref()
                .is_some_and(|owner| Arc::ptr_eq(owner, &self.owner))
        {
            slot.take();
        }
        if let Ok(mut state) = self.owner.state.lock() {
            state.revoke_all(&self.owner.data);
            state.browsers.clear();
        }
    }
}

impl Owner {
    fn prepare_profile(&self, dialog: &Dialog, params: &Value) -> Value {
        let Some(scope) = params["label"]
            .as_str()
            .zip(params["startUrl"].as_str())
            .and_then(|(label, url)| {
                Scope::prepared(
                    label,
                    managed_chrome::new_id().ok()?,
                    url,
                    &params["allowedOrigins"],
                )
            })
        else {
            return denied("unsupported");
        };
        let Ok(endpoint) = self.api.endpoint() else {
            return denied("unavailable");
        };
        if !desktop::unlocked() || !managed_chrome::browser_installed() {
            return denied("unavailable");
        }
        if !dialog.confirm(&scope) {
            return denied("cancelled");
        }
        let Ok((directory, profile)) = managed_chrome::profile(&self.data, &scope.profile, true)
        else {
            return denied("unavailable");
        };
        let Ok(browser) = Browser::launch(
            directory.clone(),
            profile,
            scope.profile.clone(),
            &scope.start,
            &|| !(dialog.active)() || !desktop::unlocked(),
        ) else {
            remove_temporary(&self.data, &scope.profile);
            return denied("unavailable");
        };
        // The browser may take the foreground and stays visible while the owned Atd prompt
        // waits for the person to return to Settings after signing in.
        if !dialog.choose(
            "Save this browser profile?",
            "Sign in in the browser window if needed, then return here and choose Save Profile.",
            "Save Profile",
        ) {
            drop(browser);
            remove_temporary(&self.data, &scope.profile);
            return denied("cancelled");
        }
        if !(dialog.active)() {
            drop(browser);
            remove_temporary(&self.data, &scope.profile);
            return denied("cancelled");
        }
        let Ok(mut state) = self.state.try_lock() else {
            drop(browser);
            remove_temporary(&self.data, &scope.profile);
            return denied("busy");
        };
        let body = json!({"content":scope.content()});
        let saved = self
            .api
            .request(
                &endpoint,
                Method::POST,
                "/v1/computer/bindings",
                Some(&body),
            )
            .and_then(decode);
        let Ok(saved) = saved else {
            // A transport failure can mean the service saved the binding before its reply was
            // lost. Keep this approved profile so a later Open Profile can recover it.
            return denied("unavailable");
        };
        let binding = &saved["binding"];
        if Scope::binding(binding).as_ref() != Some(&scope)
            || binding["bindingId"].as_str().is_none()
            || binding["revision"].as_u64().is_none()
        {
            return denied("unavailable");
        }
        state.browsers.insert(
            scope.profile,
            Session {
                browser,
                directory,
                worker: None,
                run: None,
            },
        );
        json!({"ok":true,"bindingId":binding["bindingId"],"revision":binding["revision"]})
    }

    fn open_profile(&self, dialog: &Dialog, id: &str) -> Result<(), String> {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        {
            return Err("Invalid browser binding".into());
        }
        if !desktop::unlocked() {
            return Err("The Windows desktop is locked".into());
        }
        let permission = self.scope_for(id)?;
        let scope = &permission.scope;
        if !dialog.confirm(scope) {
            return Ok(());
        }
        // Authorize the same binding again after the modal pump, during which the service may
        // remove or revise it and the pending request may be revoked.
        if self.scope_for(id).ok().as_ref() != Some(&permission) || !(dialog.active)() {
            return Err("The browser permission changed".into());
        }
        let mut state = self.state.try_lock().map_err(|_| "The browser is busy")?;
        if state
            .browsers
            .get(&scope.profile)
            .is_some_and(|existing| existing.browser.live())
        {
            let session = state
                .browsers
                .get(&scope.profile)
                .ok_or("The browser closed")?;
            return desktop::show_browser(session.browser.pid)
                .then_some(())
                .ok_or("The browser window could not be brought forward".into());
        }
        state.browsers.remove(&scope.profile);
        let (directory, profile) = match managed_chrome::profile(&self.data, &scope.profile, false)
        {
            Ok(profile) => profile,
            Err(_)
                if state
                    .pending
                    .get(id)
                    .is_some_and(|pending| pending.scope == *scope) =>
            {
                managed_chrome::profile(&self.data, &scope.profile, true)?
            }
            Err(error) => return Err(error),
        };
        let browser = Browser::launch(
            directory.clone(),
            profile,
            scope.profile.clone(),
            &scope.start,
            &|| !(dialog.active)() || !desktop::unlocked(),
        )?;
        state.browsers.insert(
            scope.profile.clone(),
            Session {
                browser,
                directory,
                worker: None,
                run: permission.run,
            },
        );
        Ok(())
    }

    fn scope_for(&self, id: &str) -> Result<OpenPermission, String> {
        let endpoint = self.api.endpoint()?;
        let list = decode(
            self.api
                .request(&endpoint, Method::GET, "/v1/computer", None)?,
        )?;
        let state = self.state.try_lock().map_err(|_| "The browser is busy")?;
        if let Some(binding) = list["bindings"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["bindingId"] == id))
        {
            let scope =
                Scope::binding(binding).ok_or("This target has no Windows managed profile")?;
            return Ok(OpenPermission {
                scope,
                run: None,
                revision: binding["revision"]
                    .as_u64()
                    .ok_or("Missing browser binding revision")?,
                hash: binding["hash"]
                    .as_str()
                    .ok_or("Missing browser binding identity")?
                    .into(),
            });
        }
        pending_scope(&state, id).ok_or("This browser target is unavailable".into())
    }
}

#[derive(PartialEq, Eq)]
struct OpenPermission {
    scope: Scope,
    run: Option<String>,
    revision: u64,
    hash: String,
}

fn pending_scope(state: &State, id: &str) -> Option<OpenPermission> {
    let pending = state.pending.get(id)?;
    let auth = state.temporary.get(&(pending.run.clone(), id.to_owned()))?;
    (!pending.persistent
        && pending.added.elapsed() < Duration::from_secs(180)
        && pending.scope == auth.scope)
        .then(|| OpenPermission {
            scope: auth.scope.clone(),
            run: Some(auth.run.clone()),
            revision: auth.revision,
            hash: auth.hash.clone(),
        })
}

pub(super) fn remove_temporary(data: &Path, id: &str) {
    let Ok((folder, pin)) = managed_chrome::profile(data, id, false) else {
        return;
    };
    // A unique invocation owns the directory. A still-live Chromium profile lock prevents
    // removal until Windows has terminated the process and released its profile handles.
    if !managed_chrome::lock_held(&folder).unwrap_or(true) {
        drop(pin);
        let _ = fs::remove_dir_all(folder);
    }
}

fn denied(reason: &str) -> Value {
    json!({"ok":false,"reason":reason})
}
