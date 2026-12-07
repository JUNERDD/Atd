use super::{
    super::{
        apps::{self, target::Window},
        driver::{Driver, Grant},
        engines::guid as id,
    },
    select,
};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use ai_win_driver_kit::{
    computer::{
        admission::Envelope,
        native_capabilities::capabilities,
        validation::{Reply, error, now_rfc3339 as now},
    },
    *,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
use windows::Win32::Foundation::HWND;

pub(super) struct Target {
    pub reference: Value,
    pub binding: Value,
    pub task: String,
    pub run: String,
    pub window: Window,
    pub driver: Driver,
    routes: Vec<DriverRoute>,
    pub foreground: bool,
    pub observed: bool,
    pub observation: Option<(String, DriverSnapshotResult)>,
    pub expires: Instant,
    last: Instant,
}

pub(super) type Targets = BTreeMap<String, Target>;
pub(super) struct Admission<'a> {
    pub generation: u64,
    pub owner: HWND,
    pub env: &'a Envelope,
    pub devices: &'a DeviceArbiter,
    pub stop: &'a dyn Fn() -> bool,
}
impl Admission<'_> {
    pub fn target(&self, targets: &mut Targets, binding: &Value) -> Reply {
        let env = self.env;
        let foreground = env.foreground_allowed && !env.unattended;
        let existing = targets.iter_mut().find(|(_, t)| {
            t.binding == *binding && t.run == env.run_id && t.task == env.task_id && t.live()
        });
        let replace = if let Some((id, t)) = existing {
            if !foreground || t.foreground {
                t.reference["capabilities"] = capabilities(&t.routes, foreground);
                t.touch();
                return Ok(t.reference.clone());
            }
            Some(id.clone())
        } else {
            None
        };
        if targets.len() >= 8 && replace.is_none() {
            return Err(error("busy", "Eight application windows are already open."));
        }
        let app = apps::resolve(binding["bundleId"].as_str().unwrap_or(""))?;
        let mut candidates = apps::target::selectable(&app);
        candidates.retain(|w| w.path.to_str() == binding["appPath"].as_str());
        if candidates.is_empty() {
            return Err(error(
                "targetUnavailable",
                "Open the selected application window first.",
            ));
        }
        let dialog = self
            .devices
            .claim(&[DeviceResource::Dialog])
            .map_err(|_| error("busy", "A device is in use."))?;
        let i = select::choose(self.owner, &candidates, foreground, self.stop)
            .ok_or_else(|| error("cancelled", "Window selection was cancelled."))?;
        drop(dialog);
        let window = candidates.swap_remove(i);
        if !window.current() || (self.stop)() {
            return Err(error("targetChanged", "The selected window changed."));
        }
        if targets
            .iter()
            .any(|(id, t)| Some(id) != replace.as_ref() && t.window.target == window.target)
        {
            return Err(error(
                "targetInUse",
                "This window belongs to another active grant.",
            ));
        }
        let ttl = Duration::from_secs(600);
        let expires = Instant::now() + ttl;
        let until = (std::time::SystemTime::now() + ttl)
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| error("timeout", "Cannot verify the window grant deadline."))?;
        let expires_filetime = 116_444_736_000_000_000 + (until.as_nanos() / 100) as u64;
        let generation = self.generation;
        let grant = Grant {
            window: &window,
            expires_filetime,
            foreground,
        };
        let mut driver = Driver::start(generation, Some(grant), &|| {
            (self.stop)() || !window.current()
        })
        .map_err(failure)?;
        if !driver.available("accessibility") {
            return Err(error(
                "needsPermission",
                "Windows accessibility is unavailable.",
            ));
        }
        let DriverResult::Probe(probe) = driver
            .call(
                DriverRequest::Probe(DriverProbeRequest {
                    target: window.target,
                }),
                &|| (self.stop)() || !window.current(),
            )
            .map_err(failure)?
        else {
            return Err(error("engineFailed", "Invalid driver probe."));
        };
        if !window.current() || (self.stop)() || Instant::now() >= expires {
            return Err(error("targetChanged", "The selected window changed."));
        }
        let token = id();
        let reference = json!({"id":token,"bindingId":binding["bindingId"],"bindingRevision":binding["revision"], "capabilities":capabilities(&probe.routes,env.foreground_allowed),
            "hostGeneration":generation,"engine":"atd","engineGeneration":generation,"native":{"pid":window.target.pid,"processStart":window.start.to_string(),"windowId":window.target.window_id}});
        if let Some(previous) = replace {
            targets.remove(&previous);
        }
        targets.insert(
            token,
            Target {
                reference: reference.clone(),
                binding: binding.clone(),
                window,
                driver,
                routes: probe.routes,
                foreground,
                observed: false,
                task: env.task_id.clone(),
                run: env.run_id.clone(),
                observation: None,
                expires,
                last: Instant::now(),
            },
        );
        Ok(reference)
    }
}

impl Target {
    pub fn disable(&mut self, route: DriverRoute) {
        self.routes.retain(|available| *available != route);
        self.reference["capabilities"] = capabilities(&self.routes, self.foreground);
    }
    pub fn supports(&self, route: &DriverRoute) -> bool {
        self.routes.contains(route)
    }
    pub fn live(&self) -> bool {
        Instant::now() < self.expires
            && self.last.elapsed() < Duration::from_secs(120)
            && self.window.current()
            && self.driver.running()
    }
    pub fn visual_guard(&self) -> Option<super::visual_delivery::Guard> {
        let driver = self.driver.preview_guard()?;
        let window = self.window.visual_guard()?;
        let expires = self.expires.min(self.last + Duration::from_secs(120));
        Some(std::sync::Arc::new(move || {
            Instant::now() < expires && driver() && window()
        }))
    }
    pub fn touch(&mut self) {
        self.last = Instant::now()
    }
    pub fn preview(&self) -> Value {
        json!({"sourceId":self.reference["id"],"taskId":self.task,"runId":self.run,"kind":"native","label":self.binding["label"]})
    }
    pub fn capture(&mut self, stop: &dyn Fn() -> bool) -> Result<DriverCaptureResult, Value> {
        let req = DriverRequest::Capture(DriverCaptureRequest {
            target: self.window.target,
            max_long_edge: Some(1280),
        });
        match self.driver.call(req, stop).map_err(failure)? {
            DriverResult::Capture(frame)
                if frame.pixel_width > 0
                    && frame.pixel_height > 0
                    && frame.pixel_width.max(frame.pixel_height) <= 1280
                    && frame.jpeg_base64.len() <= 1_398_104 =>
            {
                Ok(frame)
            }
            _ => Err(error("engineFailed", "Invalid or oversized capture.")),
        }
    }
    pub fn observe(
        &mut self,
        op: &Value,
        devices: &DeviceArbiter,
        stop: &dyn Fn() -> bool,
    ) -> Reply {
        self.observation = None;
        if op.get("region").is_some() || op.get("surfaceRefId").is_some() {
            return Err(error(
                "unsupported",
                "Only the selected window is available.",
            ));
        }
        let flags = &op["include"];
        if flags["tree"] != true && flags["screenshot"] != true {
            return Err(error("unsupported", "Select a tree or a screenshot."));
        }
        self.observed = false;
        let obs = id();
        let at = now();
        let mut effects = vec!["read"];
        if self.routes.contains(&DriverRoute::AxText) || self.routes.contains(&DriverRoute::Text) {
            effects.push("input");
        }
        if self.routes.contains(&DriverRoute::AxAction)
            || self.routes.contains(&DriverRoute::Pointer)
        {
            effects.extend(["click", "submit"]);
        }
        let mut value = json!({"ref":{"id":obs,"targetRefId":self.reference["id"],"version":1,"capturedAt":at},
            "elements":[],"capabilities":effects});
        let mut problems = Vec::new();
        if flags["tree"] == true {
            let req = DriverSnapshotRequest {
                target: self.window.target,
                max_elements: Some(200),
                max_depth: Some(16),
            };
            let DriverResult::Snapshot(snapshot) = self
                .driver
                .call(DriverRequest::Snapshot(req), stop)
                .map_err(failure)?
            else {
                return Err(error("engineFailed", "Invalid observation."));
            };
            let mut elements = Vec::new();
            for el in &snapshot.elements {
                let mut e = json!({"ref":format!("{}.e{}",snapshot.snapshot_id,el.index),"role":el.role,"enabled":el.enabled.unwrap_or(false)});
                if let Some(name) = &el.label {
                    e["name"] = json!(name.chars().take(100).collect::<String>());
                }
                if let Some(v) = el.focused {
                    e["focused"] = json!(v);
                }
                elements.push(e);
            }
            if elements.is_empty() {
                problems.push("treeEmpty")
            }
            if snapshot.truncated {
                problems.push("treeTruncated")
            }
            value["elements"] = json!(elements);
            value["treeCapturedAt"] = json!(now());
            self.observation = Some((obs, snapshot));
        }
        if flags["screenshot"] == true {
            let _lease = devices
                .claim(&[DeviceResource::ScreenCapture])
                .map_err(|_| error("busy", "Another capture is active."))?;
            let frame = self.capture(stop)?;
            value["screenshot"] = json!({"mime":"image/jpeg","base64":frame.jpeg_base64});
            if flags["text"] == true {
                problems.push("textUnavailable")
            }
        }
        if !problems.is_empty() {
            value["problems"] = json!(problems)
        }
        self.observed = true;
        Ok(json!({"kind":"observation","observation":value}))
    }
}
pub(super) fn failure(f: DriverFailure) -> Value {
    if matches!(
        f.message.as_deref(),
        Some(SESSION_LOCKED_MESSAGE | SECURE_DESKTOP_MESSAGE | SESSION_REVOKED_MESSAGE)
    ) {
        return json!({"code":"locked","reason":"screenLocked","message":"Unlock the normal Windows desktop first."});
    }
    if f.message.as_deref() == Some(UIPI_MESSAGE) {
        return error("needsPermission", UIPI_MESSAGE);
    }
    let (code, reason) = match f.code {
        DriverRefusalCode::SecureInput => ("needsPermission", Some("secureInput")),
        DriverRefusalCode::Minimized => ("targetUnavailable", Some("minimized")),
        DriverRefusalCode::OffSpace => ("targetUnavailable", Some("offSpace")),
        DriverRefusalCode::TargetGone => ("targetChanged", None),
        DriverRefusalCode::StaleElement => ("staleObservation", None),
        DriverRefusalCode::UserTyping => ("inputInUse", None),
        DriverRefusalCode::Cancelled => ("cancelled", None),
        DriverRefusalCode::CapabilityUnavailable => ("needsPermission", None),
        _ => ("noBackgroundRoute", Some("noRoute")),
    };
    let mut e = error(
        code,
        f.message
            .as_deref()
            .unwrap_or("Windows refused this operation."),
    );
    if let Some(reason) = reason {
        e["reason"] = json!(reason)
    }
    e
}
