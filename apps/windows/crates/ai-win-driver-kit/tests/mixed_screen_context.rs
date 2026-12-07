#[path = "fixtures/mixed_sources.rs"]
mod providers;
#[path = "../../ai-win-shell/src/computer/read_capture.rs"]
mod read_capture;
use providers::{imaging, utils};

// A 1 × 1 JPEG of one synthetic pixel.
const JPEG: &str = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z";
mod coordinator {
    use crate::{
        JPEG,
        providers::{chrome, desktop, native, sharing::Sharing},
        read_capture::ReadScope,
    };
    use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
    use serde_json::{Value, json};
    use std::{
        collections::BTreeMap,
        sync::Arc,
        time::{Duration, Instant},
    };

    mod visual_delivery {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../ai-win-shell/src/computer/coordinator/frame_proofs.rs"
        ));
    }
    mod context {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../ai-win-shell/src/computer/coordinator/context.rs"
        ));
    }
    struct Worker {
        sharing: Sharing,
        targets: BTreeMap<String, native::Target>,
        browsers: BTreeMap<String, context::BrowserSource>,
    }
    fn until() -> Instant {
        Instant::now() + Duration::from_secs(60)
    }
    fn environment() -> Value {
        json!({"taskId":"task","runId":"run","toolCallId":"service:screen-context"})
    }
    fn op() -> Value {
        json!({"kind":"screenContext","includeShared":true,"targetRefIds":["window","page"],"limit":4})
    }
    fn scopes() -> visual_delivery::Sources {
        ["window", "page"]
            .map(|id| (id.to_owned(), Arc::new(|| true) as visual_delivery::Guard))
            .into()
    }
    fn worker() -> (DeviceArbiter, Worker) {
        let devices = DeviceArbiter::default();
        let w = Worker {
            sharing: Sharing::new(devices.clone(), until()),
            targets: [(
                "window".into(),
                native::Target {
                    task: "task".into(),
                    run: "run".into(),
                    expires: until(),
                    binding: json!({"label":"Test window"}),
                    observed: true,
                    devices: devices.clone(),
                    calls: 0,
                },
            )]
            .into(),
            browsers: [(
                "page".into(),
                context::BrowserSource {
                    preview: json!({"label":"Test page","taskId":"task","runId":"run"}),
                    reference: json!({"id":"page","engine":"chrome"}),
                    observed: true,
                    expires: until(),
                    last_frame: None,
                },
            )]
            .into(),
        };
        (devices, w)
    }
    fn frames(v: &Value) -> Vec<&Value> {
        v["sources"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["state"] == "frame")
            .collect()
    }

    #[test]
    #[ignore = "requires the built workspace agent service and its Node dependencies"]
    fn actual_service_reads_the_mixed_context_and_remembers_only_the_shared_cursor() {
        use std::io::{BufRead, BufReader};
        use std::path::Path;
        use std::process::{Command, Stdio};

        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .canonicalize()
            .unwrap()
            .join("tests/fixtures/mixed-service.mjs");
        let mut child = Command::new("node")
            .arg(fixture)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut input)
            .unwrap();
        let request: Value = serde_json::from_str(&input).unwrap();
        assert_eq!(request["env"]["toolCallId"], "service:screen-context");
        assert_eq!(request["env"]["foregroundAllowed"], false);
        assert_eq!(request["op"], op());
        let (_, mut w) = worker();
        let reply = w
            .context(&request["op"], &request["env"], &|| false, &mut scopes())
            .unwrap();
        serde_json::to_writer(child.stdin.take().unwrap(), &reply).unwrap();
        assert!(child.wait().unwrap().success());
    }

    #[test]
    fn shared_native_and_selected_page_are_delivered_by_one_context_under_one_physical_lease() {
        let (devices, mut w) = worker();
        let mut proofs = scopes();
        let reply = w
            .context(&op(), &environment(), &|| false, &mut proofs)
            .unwrap();
        assert_eq!(
            frames(&reply)
                .iter()
                .map(|f| f["sourceId"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["share-source", "window", "page"]
        );
        assert!(
            frames(&reply)
                .iter()
                .all(|f| f["base64"] == JPEG && f["mime"] == "image/jpeg")
        );
        assert_eq!(w.targets["window"].calls, 1);
        assert_eq!(devices.held(), [DeviceResource::ScreenCapture]);
        let shared = w.sharing.sources["share-source"].clone();
        let all = visual_delivery::bind(reply["sources"].as_array().unwrap(), &proofs, |f| {
            let s = shared.clone();
            (f["sourceId"] == "share-source")
                .then(|| Arc::new(move || !s.closed()) as visual_delivery::Guard)
        });
        assert_eq!(all.len(), 3);
        assert!(all.values().all(|valid| valid()));
        shared.close();
        assert!(all.values().all(|valid| !valid()));
    }

    #[test]
    fn selection_and_budget_exclude_unobserved_foreign_and_unrequested_targets() {
        let (_, mut w) = worker();
        let mut limited = op();
        limited["limit"] = json!(1);
        let one = w
            .context(&limited, &environment(), &|| false, &mut scopes())
            .unwrap();
        assert_eq!(frames(&one).len(), 1);
        assert_eq!(w.targets["window"].calls, 0);
        for field in ["taskId", "runId"] {
            let mut foreign = environment();
            foreign[field] = json!("different");
            let reply = w
                .context(&op(), &foreign, &|| false, &mut scopes())
                .unwrap();
            assert!(frames(&reply).is_empty());
        }
        w.targets.get_mut("window").unwrap().observed = false;
        w.browsers.get_mut("page").unwrap().observed = false;
        let reply = w
            .context(&op(), &environment(), &|| false, &mut scopes())
            .unwrap();
        assert_eq!(frames(&reply).len(), 1);
        assert_eq!(w.targets["window"].calls, 0);
    }

    #[test]
    fn closure_during_sample_cannot_fall_back_to_an_independent_capture() {
        let (devices, mut w) = worker();
        w.sharing.close_during_sample = true;
        let reply = w
            .context(&op(), &environment(), &|| false, &mut scopes())
            .unwrap();
        assert!(frames(&reply).is_empty());
        assert_eq!(w.targets["window"].calls, 0);
        assert!(devices.held().is_empty());
    }

    #[test]
    fn an_inflight_read_keeps_recorder_picker_and_other_readers_out_until_it_stops() {
        let (devices, mut w) = worker();
        let scope = w.sharing.read_scope(true);
        assert!(scope.claim("task", "else").is_err());
        assert!(scope.claim("else", "run").is_err());
        let read = scope.claim("task", "run").unwrap();
        assert!(w.sharing.lease.as_ref().unwrap().reading());
        assert!(scope.claim("task", "run").is_err());
        assert!(w.sharing.read_scope(false).claim("task", "run").is_err());
        w.sharing.lease.take();
        assert!(!scope.current());
        assert!(scope.claim("task", "run").is_err());
        for device in [DeviceResource::Dialog, DeviceResource::ScreenCapture] {
            assert!(devices.claim(&[device]).is_err());
        }
        drop(read);
        let dialog = devices.claim(&[DeviceResource::Dialog]).unwrap();
        assert!(
            ReadScope::independent(&devices)
                .claim("task", "run")
                .is_err()
        );
        drop(dialog);
        let new = Sharing::new(devices.clone(), until());
        assert!(new.read_scope(true).claim("task", "run").is_ok());
        assert!(scope.claim("task", "run").is_err());
        drop(new);
        let expired = Sharing::new(devices, Instant::now());
        assert!(expired.read_scope(true).claim("task", "run").is_err());
    }

    #[test]
    fn cached_direct_observation_and_new_context_frame_keep_separate_receipts() {
        let (_, mut w) = worker();
        let b = w.browsers.get_mut("page").unwrap();
        let old =
            json!({"observation":{"ref":{"id":"direct-capture"},"screenshot":{"base64":JPEG}}});
        let new = json!({"observation":{"ref":{"id":"new-capture"},"screenshot":{"base64":JPEG}}});
        let proofs = scopes();
        assert!(b.frame_guard(&new, proofs.get("page")).is_none());
        let valid = b.frame_guard(&old, proofs.get("page")).unwrap();
        let stopped = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let signal = stopped.clone();
        b.cache_frame(b.image(&old), Some(valid), move || {
            signal.load(std::sync::atomic::Ordering::Acquire)
        });
        assert!(
            b.last_frame
                .as_ref()
                .is_some_and(|(_, f, v)| f["base64"] == JPEG && v())
        );
        stopped.store(true, std::sync::atomic::Ordering::Release);
        assert!(!b.last_frame.as_ref().unwrap().2());
    }
}
