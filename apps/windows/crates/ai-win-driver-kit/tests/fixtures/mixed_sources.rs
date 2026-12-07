// Synthetic pixel providers for the portable coordinator test. The coordinator, sharing
// membership, device arbiter, read admission and per-source delivery checks use production code.
use crate::JPEG;
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use ai_win_driver_kit::{
    DriverCaptureResult,
    computer::{
        read_capture::{Current, ReadScope, SharedCapture},
        screen_context::{ContextRuntime, NativeWindowTarget, SharingSession},
        validation::error,
    },
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

pub(crate) struct SyntheticRuntime;

impl ContextRuntime for SyntheticRuntime {
    fn now(&self) -> String {
        "2026-12-07T00:00:00.000Z".into()
    }

    fn desktop_interactive(&self) -> bool {
        true
    }

    fn preview_jpeg(&self, data: &str) -> Option<(u32, u32, String)> {
        (data == JPEG).then(|| (1, 1, data.to_owned()))
    }

    fn chrome_context_observation(
        &self,
        op: &Value,
        task_id: &str,
        run_id: &str,
        stop: &dyn Fn() -> bool,
        scope: &ReadScope,
    ) -> Result<(Value, Current), Value> {
        assert_eq!(
            op["include"],
            json!({"tree": false, "text": false, "screenshot": true})
        );
        assert_eq!(op["targetRef"]["id"], "page");
        let _reading = scope.claim(task_id, run_id).map_err(|e| error("busy", e))?;
        if stop() {
            return Err(error("cancelled", "Read stopped"));
        }
        let reply =
            json!({"observation": {"ref": {"id": "new-capture"}, "screenshot": {"base64": JPEG}}});
        Ok((reply, scope.guard(Arc::new(|| true))))
    }
}

pub(crate) fn chrome_preview_guard(env: &Value, reference: &Value) -> Option<Current> {
    (env["observationRefId"] == "direct-capture" && reference["id"] == "page")
        .then(|| Arc::new(|| true) as Current)
}

pub(crate) struct Target {
    pub task: String,
    pub run: String,
    pub expires: Instant,
    pub binding: Value,
    pub observed: bool,
    pub devices: DeviceArbiter,
    pub calls: usize,
}

impl NativeWindowTarget for Target {
    fn task_id(&self) -> &str {
        &self.task
    }

    fn run_id(&self) -> &str {
        &self.run
    }

    fn label(&self) -> &Value {
        &self.binding["label"]
    }

    fn observed(&self) -> bool {
        self.observed
    }

    fn expires(&self) -> Instant {
        self.expires
    }

    fn live(&self) -> bool {
        Instant::now() < self.expires
    }

    fn capture(&mut self, stop: &dyn Fn() -> bool) -> Result<DriverCaptureResult, Value> {
        if stop() {
            return Err(error("cancelled", "Read stopped"));
        }
        self.calls += 1;
        assert!(
            self.devices
                .claim(&[DeviceResource::ScreenCapture])
                .is_err()
        );
        assert!(self.devices.claim(&[DeviceResource::Dialog]).is_err());
        Ok(DriverCaptureResult {
            jpeg_base64: JPEG.into(),
            pixel_width: 1,
            pixel_height: 1,
            scale_factor: 1.,
        })
    }
}

#[derive(Clone)]
pub(crate) struct Source(Arc<AtomicBool>);

impl Source {
    pub fn closed(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    pub fn close(&self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(crate) struct Sharing {
    devices: DeviceArbiter,
    pub lease: Option<SharedCapture>,
    pub task: String,
    pub run: String,
    pub sources: BTreeMap<String, Source>,
    pub close_during_sample: bool,
}

impl Sharing {
    pub fn new(devices: DeviceArbiter, expires: Instant) -> Self {
        let lease = devices.claim(&[DeviceResource::ScreenCapture]).unwrap();
        Self {
            devices,
            lease: Some(SharedCapture::new(
                lease,
                "task".into(),
                "run".into(),
                expires,
            )),
            task: "task".into(),
            run: "run".into(),
            sources: [("share-source".into(), Source(Arc::default()))].into(),
            close_during_sample: false,
        }
    }
}

impl SharingSession for Sharing {
    fn devices(&self) -> &DeviceArbiter {
        &self.devices
    }

    fn lease(&self) -> Option<&SharedCapture> {
        self.lease.as_ref()
    }

    fn task_id(&self) -> &str {
        &self.task
    }

    fn run_id(&self) -> &str {
        &self.run
    }

    fn any_source_live(&self) -> Current {
        let sources: Vec<_> = self.sources.values().cloned().collect();
        Arc::new(move || sources.iter().any(|s| !s.closed()))
    }

    fn maintain(&mut self) {
        self.sources.retain(|_, s| !s.closed());
        if self.sources.is_empty() {
            self.lease.take();
        }
    }

    fn sample(&mut self, _after: &Value) -> Vec<Value> {
        if self.close_during_sample {
            self.sources.values().for_each(Source::close);
            self.maintain();
        }
        let now = SyntheticRuntime.now();
        self.sources
            .keys()
            .map(|id| {
                json!({
                    "sourceId": id,
                    "mime": "image/jpeg",
                    "base64": JPEG,
                    "capturedAt": now,
                    "checkedAt": now,
                    "label": "Selected",
                    "width": 1,
                    "height": 1,
                    "sequence": 7,
                    "state": "frame",
                })
            })
            .collect()
    }

    fn shared_cursors(&self) -> Vec<Value> {
        self.sources
            .keys()
            .map(|id| json!({"sourceId": id, "sequence": 0}))
            .collect()
    }
}
