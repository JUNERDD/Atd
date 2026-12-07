// Synthetic pixel providers for the portable coordinator test. The coordinator, sharing
// membership, device arbiter, read admission and per-source delivery checks use production code.
use crate::{
    JPEG,
    read_capture::{Current, ReadScope, SharedCapture},
};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use ai_win_driver_kit::DriverCaptureResult;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

pub(crate) mod utils {
    use super::*;
    pub type Reply = Result<Value, Value>;
    pub fn error(code: &str, message: &str) -> Value {
        json!({"code":code,"message":message})
    }
    pub fn now() -> String {
        "2026-12-07T00:00:00.000Z".into()
    }
}

pub(crate) mod imaging {
    pub fn preview_jpeg(data: &str) -> Result<(u32, u32, String), ()> {
        (data == crate::JPEG)
            .then(|| (1, 1, data.to_owned()))
            .ok_or(())
    }
}

pub(crate) mod desktop {
    pub fn interactive() -> bool {
        true
    }
}

pub(crate) mod native {
    use super::*;
    pub struct Target {
        pub task: String,
        pub run: String,
        pub expires: Instant,
        pub binding: Value,
        pub observed: bool,
        pub devices: DeviceArbiter,
        pub calls: usize,
    }
    impl Target {
        pub fn live(&self) -> bool {
            Instant::now() < self.expires
        }
        pub fn capture(&mut self, stop: &dyn Fn() -> bool) -> Result<DriverCaptureResult, Value> {
            if stop() {
                return Err(utils::error("cancelled", "Read stopped"));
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
}

pub(crate) mod chrome {
    use super::*;
    pub fn context_observation(
        op: &Value,
        env: &Value,
        stop: &dyn Fn() -> bool,
        scope: &ReadScope,
    ) -> Result<(Value, Current), Value> {
        assert_eq!(
            op["include"],
            json!({"tree":false,"text":false,"screenshot":true})
        );
        assert_eq!(op["targetRef"]["id"], "page");
        let _reading = scope
            .claim(
                env["taskId"].as_str().unwrap(),
                env["runId"].as_str().unwrap(),
            )
            .map_err(|e| utils::error("busy", e))?;
        if stop() {
            return Err(utils::error("cancelled", "Read stopped"));
        }
        let reply =
            json!({"observation":{"ref":{"id":"new-capture"},"screenshot":{"base64":JPEG}}});
        Ok((reply, scope.guard(Arc::new(|| true))))
    }
    pub fn preview_guard(env: &Value, reference: &Value) -> Option<Current> {
        (env["observationRefId"] == "direct-capture" && reference["id"] == "page")
            .then(|| Arc::new(|| true) as Current)
    }
}

pub(crate) mod sharing {
    use super::*;
    mod context {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../ai-win-shell/src/computer/sharing/context.rs"
        ));
    }
    #[derive(Clone)]
    pub struct Source(Arc<AtomicBool>);
    impl Source {
        pub fn closed(&self) -> bool {
            self.0.load(Ordering::Acquire)
        }
        fn lifetime(&self) -> Self {
            self.clone()
        }
        pub fn close(&self) {
            self.0.store(true, Ordering::Release);
        }
    }
    pub struct Sharing {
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
            self.sources.keys().map(|id|json!({"sourceId":id,"mime":"image/jpeg","base64":JPEG,"capturedAt":utils::now(),
                "checkedAt":utils::now(),"label":"Selected","width":1,"height":1,"sequence":7,"state":"frame"})).collect()
        }
        fn shared_cursors(&self) -> Vec<Value> {
            self.sources
                .keys()
                .map(|id| json!({"sourceId":id,"sequence":0}))
                .collect()
        }
    }
}
