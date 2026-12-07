use super::super::{super::browser, cdp_relay};
use super::now;
use super::{
    Channel,
    captures::Capture,
    recovery::{Kind, Recorded},
    runs::public_url,
    store,
    targets::{Reply, active, error, not_allowed, unavailable},
};
use ai_win_core::capabilities::arbiter::DeviceResource;
#[path = "jpeg_observation.rs"]
mod jpeg_observation;
use serde_json::{Value, json};
use tokio::sync::oneshot;
impl Channel {
    pub(super) fn observe(
        &self,
        op: &Value,
        envelope: &Value,
        stopped: &dyn Fn() -> bool,
    ) -> Reply {
        if op["include"]["screenshot"] != true
            || op.get("region").is_some()
            || op.get("surfaceRefId").is_some()
        {
            return Err(error(
                "unsupported",
                "Observe a screenshot of the selected Chrome tab.",
            ));
        }
        if !browser::screen_unlocked() {
            return Err(error("locked", "The Windows session is locked."));
        }
        let conn = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot identify the selection."))?;
        let run_id = envelope["runId"].as_str().ok_or_else(not_allowed)?;
        let proof = store::random_hex()
            .map_err(|_| error("engineFailed", "Cannot seal the selected Chrome operation."))?;
        let worker = browser::selected_worker::prepare()
            .map_err(|reason| error("targetUnavailable", &reason))?;
        let (sender, receiver) = oneshot::channel();
        let (tx, url, selection, record) = {
            let mut state = self.inner.lock().unwrap();
            let run = active(&mut state, envelope).ok_or_else(not_allowed)?;
            let tab = run
                .tab
                .as_ref()
                .filter(|tab| tab.visible)
                .ok_or_else(not_allowed)?;
            if run.target.as_ref() != Some(&op["targetRef"]) {
                return Err(not_allowed());
            }
            let target = tab.target.as_ref().ok_or_else(not_allowed)?;
            let deadline = super::deadline::for_selection(envelope, run.until)?;
            let selection = json!({"runId":run_id,"tabId":tab.id,"targetId":target,"url":tab.url,"proof":proof,"deadline":deadline});
            let (install, connection, url) = (
                run.installation.clone(),
                run.connection.clone(),
                tab.url.clone(),
            );
            let profile = state
                .profiles
                .get(&install)
                .filter(|p| p.paired && p.capture_supported && p.id == connection)
                .ok_or_else(unavailable)?;
            let tx = profile.tx.clone();
            let process = profile.process.clone();
            let lease = self
                .devices
                .claim(&[DeviceResource::ScreenCapture])
                .map_err(|_| error("busy", "Another screen capture is running or stopping."))?;
            let operation = envelope["operationId"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let record = Recorded::new(&conn, &install, &operation, &proof, Kind::Capture, profile);
            state.runs.captures.insert(
                conn.clone(),
                Capture::new(
                    run_id.to_owned(),
                    operation,
                    install,
                    connection,
                    process,
                    lease,
                    sender,
                ),
            );
            (tx, url, selection, record)
        };
        let response = cdp_relay::exchange(
            worker,
            &conn,
            cdp_relay::Command::Screenshot,
            receiver,
            |command| {
                let frames = [
                    json!({"v":1,"t":"cdp.open","conn":conn,"selection":selection}),
                    json!({"v":1,"t":"cdp","conn":conn,"msg":serde_json::to_string(&command)?}),
                ];
                let mut state = self.inner.lock().unwrap();
                if stopped()
                    || !browser::screen_unlocked()
                    || active(&mut state, envelope).is_none_or(|run| {
                        !run.tab
                            .as_ref()
                            .is_some_and(|tab| tab.visible && tab.url == url)
                    })
                {
                    return Err(std::io::ErrorKind::Interrupted.into());
                }
                state.runs.captures.dispatch(&conn, &tx, frames, record)
            },
            &|| stopped() || !browser::screen_unlocked() || self.relay.endpoint().is_none(),
        );
        self.stop_capture(&conn);
        let mut state = self.inner.lock().unwrap();
        if stopped()
            || active(&mut state, envelope)
                .and_then(|run| run.tab.as_ref())
                .is_none_or(|tab| !tab.visible || tab.url != url)
        {
            return Err(not_allowed());
        }
        if !browser::screen_unlocked() {
            return Err(error("locked", "The Windows session is locked."));
        }
        let frame = response.map_err(|_| {
            error(
                "targetUnavailable",
                "Chrome could not capture the authorized page.",
            )
        })?;
        let data = frame["result"]["data"].as_str().ok_or_else(|| {
            error(
                "targetUnavailable",
                "Chrome could not capture the authorized page.",
            )
        })?;
        let observed = jpeg_observation::result(
            op,
            &conn,
            &public_url(&url).ok_or_else(not_allowed)?,
            data,
            &now(),
        )
        .ok_or_else(not_allowed)?;
        if let Some(run) = active(&mut state, envelope) {
            super::scroll::Observed::remember(run, &conn, &frame["result"]["document"]);
        }
        Ok(observed)
    }
}
