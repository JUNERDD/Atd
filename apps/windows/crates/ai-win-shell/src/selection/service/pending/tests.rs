// This suite compiles the production Read, Worker and DeviceArbiter in the portable
// service-async runner. The external UIA provider, native dialog and transport are synthetic.
use super::*;
use crate::ProviderCall;
use crate::capabilities::shell_modules::{Invocation, ServiceOperation};
use ai_win_core::capabilities::{
    arbiter::DeviceResource,
    surfaces::{RendererSurface::Panel, SurfaceChange},
};
use serde_json::{Value, json};
use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const LIMIT: Duration = Duration::from_millis(400);
type Reply = mpsc::Receiver<Result<Value, String>>;

struct Harness {
    state: State,
    provider: mpsc::Receiver<ProviderCall>,
    reads: Arc<std::sync::atomic::AtomicUsize>,
    wake: mpsc::Receiver<()>,
}

impl Harness {
    fn new() -> Self {
        let (provider, receive) = mpsc::channel();
        let (signal, wake) = mpsc::channel();
        let devices = DeviceArbiter::default();
        let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let worker = worker::Worker::start(
            Arc::new(move || {
                let _ = signal.send(());
            }),
            Arc::new(RelayState {
                provider,
                reads: reads.clone(),
            }),
            devices.clone(),
        )
        .unwrap();
        let mut life = SurfaceLifecycle::default();
        life.open(Panel, true);
        life.ready(Panel).unwrap();
        Self {
            state: State {
                windows: ModuleWindows {
                    role: SurfaceRole::Surfaces,
                    shared: RefCell::default(),
                    life: RefCell::new(life),
                    visible: Cell::new(true),
                },
                devices,
                worker,
                service: RefCell::default(),
            },
            provider: receive,
            reads,
            wake,
        }
    }
    fn begin(&self, kind: &str) -> (Invocation, Reply) {
        let invocation = Invocation(Arc::new(AtomicBool::new(true)));
        let (send, receive) = mpsc::channel();
        let consumer = match kind {
            "task" => json!({"kind":kind,"taskId":"fixture","runId":"r"}),
            "renderer" => json!({"kind":kind}),
            _ => panic!("unknown synthetic consumer"),
        };
        self.state.begin_service_read(
            self.state.windows.owner(Panel).unwrap().hwnd,
            &consumer,
            ServiceOperation(invocation.clone(), send),
        );
        (invocation, receive)
    }
    fn pending_tick(&self) {
        let started = Instant::now();
        self.state.poll_service_read();
        assert!(
            started.elapsed() < LIMIT,
            "STA tick waited for external work"
        );
    }
    fn work(&self, phase: &str) -> ProviderCall {
        let call = self.provider.recv_timeout(LIMIT).unwrap();
        assert_eq!(call.phase, phase);
        call
    }
    fn missing(&self, resource: DeviceResource) -> bool {
        self.state.devices.claim(&[resource]).is_err()
    }
}
impl Drop for Harness {
    fn drop(&mut self) {
        self.state.cancel_service_read();
        self.state.worker.close();
    }
}

#[test]
fn stuck_probe_leaves_sta_available_and_cancel_keeps_input_leased_until_worker_returns() {
    let h = Harness::new();
    let (invocation, result) = h.begin("renderer");
    let probe = h.work("probe");
    h.pending_tick();
    let (_, overlap) = h.begin("task");
    assert_eq!(overlap.recv().unwrap(), Err(Failure::Busy.message()));
    invocation.0.store(false, Ordering::Release);
    h.pending_tick();
    assert_eq!(result.recv().unwrap(), Err(Failure::Interrupted.message()));
    assert!(h.missing(DeviceResource::ForegroundInput));
    let (_, while_exiting) = h.begin("task");
    assert_eq!(while_exiting.recv().unwrap(), Err(Failure::Busy.message()));
    probe.finish.send(()).unwrap();
    h.wake.recv_timeout(LIMIT).unwrap();
    let deadline = Instant::now() + LIMIT;
    while h.missing(DeviceResource::ForegroundInput) {
        assert!(Instant::now() < deadline);
        thread::yield_now();
    }
    assert!(
        h.provider.try_recv().is_err(),
        "cancelled probe queued a text read"
    );
}

#[test]
fn invalidation_during_consent_rejects_late_yes_without_a_read() {
    let h = Harness::new();
    let (entered, dialog) = mpsc::sync_channel(1);
    let (resume, hold) = mpsc::sync_channel(1);
    let hold = Mutex::new(hold);
    *DIALOG.lock().unwrap() = Some(Arc::new(move || {
        entered.send(()).unwrap();
        hold.lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(3))
            .unwrap()
    }));
    let (_, result) = h.begin("renderer");
    h.work("probe").finish.send(()).unwrap();
    h.wake.recv_timeout(LIMIT).unwrap();
    h.pending_tick();
    dialog.recv_timeout(LIMIT).unwrap();
    h.pending_tick();
    let token = h.state.windows.document(Panel).unwrap();
    h.state.windows.life.borrow_mut().invalidate(Panel);
    h.state.windows.life.borrow_mut().ready(Panel).unwrap();
    h.state.service_changed(&SurfaceChange::Invalidated(token));
    assert_eq!(
        result.recv_timeout(LIMIT).unwrap(),
        Err(Failure::Interrupted.message())
    );
    assert!(h.missing(DeviceResource::Dialog));
    assert!(h.missing(DeviceResource::ForegroundInput));
    resume.send(true).unwrap();
    let deadline = Instant::now() + LIMIT;
    while h.missing(DeviceResource::Dialog) {
        assert!(Instant::now() < deadline);
        thread::yield_now();
    }
    h.pending_tick();
    assert!(h.provider.try_recv().is_err());
    DIALOG.lock().unwrap().take();
}

#[test]
fn task_visibility_can_revoke_a_completed_read_before_delivery() {
    let h = Harness::new();
    let (_, result) = h.begin("task");
    h.work("read").finish.send(()).unwrap();
    h.wake.recv_timeout(LIMIT).unwrap();
    h.state.windows.visible.set(false);
    h.state.service_changed(&SurfaceChange::Visibility(false));
    assert_eq!(
        result.recv_timeout(LIMIT).unwrap(),
        Err(Failure::Interrupted.message())
    );
    h.pending_tick();
    let (_, hidden) = h.begin("task");
    assert_eq!(
        hidden.recv_timeout(LIMIT).unwrap(),
        Err(Failure::Declined.message())
    );
    assert!(h.provider.try_recv().is_err());
}

#[test]
fn visible_task_and_prompted_renderer_each_deliver_once() {
    let h = Harness::new();
    for kind in ["task", "renderer"] {
        let (_, result) = h.begin(kind);
        if kind == "renderer" {
            *DIALOG.lock().unwrap() = Some(Arc::new(|| true));
            h.work("probe").finish.send(()).unwrap();
            h.wake.recv_timeout(LIMIT).unwrap();
            let until = Instant::now() + LIMIT;
            loop {
                h.pending_tick();
                if let Ok(call) = h.provider.try_recv() {
                    assert_eq!(call.phase, "read");
                    call.finish.send(()).unwrap();
                    break;
                }
                assert!(Instant::now() < until);
                thread::yield_now();
            }
        } else {
            h.work("read").finish.send(()).unwrap();
        }
        h.wake.recv_timeout(LIMIT).unwrap();
        h.pending_tick();
        assert_eq!(
            result.recv_timeout(LIMIT).unwrap(),
            Ok(json!({"text":"chosen fixture text"}))
        );
        assert!(result.recv_timeout(LIMIT).is_err());
    }
    DIALOG.lock().unwrap().take();
}

#[test]
fn worker_checks_immediate_panel_revocation_before_reading_even_without_a_surface_event() {
    for navigate in [false, true] {
        let h = Harness::new();
        let (_, result) = h.begin("task");
        let paused = h.work("read");
        let window = &h.state.windows;
        if navigate {
            window.shared.borrow_mut().panel_read.invalidate();
            window.life.borrow_mut().invalidate(Panel);
            window.life.borrow_mut().ready(Panel).unwrap();
        } else {
            window.visible.set(false);
            window.shared.borrow_mut().panel_read.hidden();
            window.visible.set(true);
        }
        // The STA has not yet dispatched any coalesced lifecycle notification.
        paused.finish.send(()).unwrap();
        h.wake.recv_timeout(LIMIT).unwrap();
        assert_eq!(
            h.reads.load(Ordering::Acquire),
            0,
            "provider read after revoke"
        );
        h.pending_tick();
        assert_eq!(
            result.recv_timeout(LIMIT).unwrap(),
            Err(Failure::Interrupted.message())
        );
    }
}

#[test]
fn denied_prompt_releases_foreground_before_the_next_worker_reap() {
    let h = Harness::new();
    *DIALOG.lock().unwrap() = Some(Arc::new(|| false));
    let (_, declined) = h.begin("renderer");
    h.work("probe").finish.send(()).unwrap();
    h.wake.recv_timeout(LIMIT).unwrap();
    let until = Instant::now() + LIMIT;
    loop {
        h.pending_tick();
        if let Ok(reply) = declined.try_recv() {
            assert_eq!(reply, Err(Failure::Declined.message()));
            break;
        }
        assert!(Instant::now() < until);
        thread::yield_now();
    }
    assert!(
        !h.missing(DeviceResource::ForegroundInput),
        "an idle UIA reservation kept the foreground lease after No"
    );
    assert!(
        !h.missing(DeviceResource::Dialog),
        "a returned prompt retained the dialog"
    );
    let (_, next) = h.begin("task");
    h.work("read").finish.send(()).unwrap();
    h.wake.recv_timeout(LIMIT).unwrap();
    h.pending_tick();
    assert_eq!(
        next.recv_timeout(LIMIT).unwrap(),
        Ok(json!({"text":"chosen fixture text"}))
    );
    DIALOG.lock().unwrap().take();
}
