use super::shell_modules::{
    ComputerModule, Context, Domain, Extension, Register, ServiceConnectionChange, ShellModules,
};
use crate::app::module_windows::ModuleWindows;
use ai_win_core::capabilities::{
    arbiter::{DeviceArbiter, DeviceResource, Lease},
    surfaces::RendererSurface,
};
use ai_win_relay::{RelayState, control_inbox::ComputerEvent};
use serde_json::Value;
use std::{
    cell::RefCell,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
};

mod surfaces_provider {
    use super::*;

    struct Recorder(RefCell<Option<Lease>>);
    impl Extension for Recorder {
        fn shutdown(&self) {
            self.0.borrow_mut().take();
        }
    }

    pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
        assert!(context.windows.allows(RendererSurface::Onboarding));
        let lease = context.devices.claim(&[DeviceResource::ScreenCapture])?;
        (context.wake)();
        Ok(Some(Box::new(Recorder(RefCell::new(Some(lease))))))
    }
}

mod computer_provider {
    use super::*;

    struct Computer;
    impl ComputerModule for Computer {
        fn hello(&self) -> Option<Value> {
            None
        }
        fn receive(&self, _: ComputerEvent) {}
    }
    impl Extension for Computer {
        fn computer(&self) -> Option<&dyn ComputerModule> {
            Some(self)
        }
    }

    pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
        assert!(!context.windows.allows(RendererSurface::Onboarding));
        assert!(
            context
                .devices
                .claim(&[DeviceResource::ScreenCapture])
                .is_err()
        );
        (context.wake)();
        Ok(Some(Box::new(Computer)))
    }
}

fn test_context() -> (Context, Arc<AtomicUsize>) {
    let wakes = Arc::new(AtomicUsize::default());
    let count = wakes.clone();
    let context = Context {
        relay: RelayState::new().unwrap(),
        devices: DeviceArbiter::default(),
        windows: ModuleWindows::default(),
        wake: Arc::new(move || {
            count.fetch_add(1, Ordering::Relaxed);
        }),
    };
    (context, wakes)
}

#[test]
fn domains_share_live_ownership_but_only_one_receives_computer_work() {
    let (context, wakes) = test_context();
    let surfaces: &[Register] = &[surfaces_provider::register];
    let computer: &[Register] = &[computer_provider::register];
    let modules = ShellModules::register(
        &context,
        &[(Domain::Surfaces, surfaces), (Domain::Computer, computer)],
    )
    .unwrap();
    assert!(modules.has_computer());
    assert_eq!(wakes.load(Ordering::Relaxed), 2);
    assert_eq!(context.devices.held(), vec![DeviceResource::ScreenCapture]);
    modules.shutdown();
    assert!(context.devices.held().is_empty());
    let duplicate: &[Register] = &[computer_provider::register, computer_provider::register];
    let result = ShellModules::register(
        &context,
        &[(Domain::Surfaces, surfaces), (Domain::Computer, duplicate)],
    );
    assert!(matches!(result, Err(message) if message.contains("Conflicting computer")));
    assert!(context.devices.held().is_empty());
}

#[test]
fn connection_lifecycle_reaches_registered_extensions_without_computer() {
    use ServiceConnectionChange::{Connected, Disconnected};
    thread_local! {
        static SEEN: RefCell<Vec<(&'static str, ServiceConnectionChange)>> = const { RefCell::new(Vec::new()) };
    }

    struct Observer(&'static str);
    impl Extension for Observer {
        fn service_connection(&self, change: ServiceConnectionChange) {
            SEEN.with(|seen| seen.borrow_mut().push((self.0, change)));
        }
    }

    let (context, _) = test_context();
    let modules = ShellModules::register(
        &context,
        &[
            (
                Domain::Surfaces,
                &[|_| Ok(Some(Box::new(Observer("surfaces"))))],
            ),
            (
                Domain::SystemIntegration,
                &[|_| Ok(Some(Box::new(Observer("system"))))],
            ),
        ],
    )
    .unwrap();
    assert!(!modules.has_computer());
    modules.service_connection(Connected(10));
    modules.service_connection(Disconnected(10));
    SEEN.with(|seen| {
        assert_eq!(
            seen.take(),
            [
                ("surfaces", Connected(10)),
                ("system", Connected(10)),
                ("surfaces", Disconnected(10)),
                ("system", Disconnected(10)),
            ]
        )
    });
}

thread_local! {
    static STOPPED_WORKERS: RefCell<Vec<&'static str>> = const { RefCell::new(Vec::new()) };
}

struct WorkerExtension {
    name: &'static str,
    calls: &'static [&'static str],
    computer: bool,
    stop: mpsc::Sender<()>,
    worker: RefCell<Option<JoinHandle<()>>>,
}

impl WorkerExtension {
    fn spawn(
        name: &'static str,
        calls: &'static [&'static str],
        computer: bool,
    ) -> Box<dyn Extension> {
        let (stop, receive) = mpsc::channel();
        let worker = thread::spawn(move || {
            let _ = receive.recv();
        });
        Box::new(Self {
            name,
            calls,
            computer,
            stop,
            worker: RefCell::new(Some(worker)),
        })
    }
}

impl ComputerModule for WorkerExtension {
    fn hello(&self) -> Option<Value> {
        None
    }

    fn receive(&self, _: ComputerEvent) {}
}

impl Extension for WorkerExtension {
    fn calls(&self) -> &[&'static str] {
        self.calls
    }

    fn computer(&self) -> Option<&dyn ComputerModule> {
        self.computer.then_some(self)
    }

    fn shutdown(&self) {
        let worker = self
            .worker
            .borrow_mut()
            .take()
            .expect("worker stopped twice");
        self.stop.send(()).unwrap();
        worker.join().unwrap();
        STOPPED_WORKERS.with(|workers| workers.borrow_mut().push(self.name));
    }
}

fn assert_stopped(expected: &[&str]) {
    STOPPED_WORKERS.with(|workers| assert_eq!(workers.take(), expected));
}

fn routed_worker(_: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    Ok(Some(WorkerExtension::spawn(
        "route owner",
        &["toolbar.set"],
        false,
    )))
}

fn computer_worker(_: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    Ok(Some(WorkerExtension::spawn("computer owner", &[], true)))
}

#[test]
fn rejected_route_shuts_down_its_worker_before_rolling_back_the_route_owner() {
    let (context, _) = test_context();
    let registrations: &[Register] = &[routed_worker, |_| {
        Ok(Some(WorkerExtension::spawn(
            "duplicate route",
            &["toolbar.set"],
            false,
        )))
    }];
    let result = ShellModules::register(&context, &[(Domain::Surfaces, registrations)]);
    assert!(
        matches!(result, Err(message) if message.contains("duplicate shell handler: toolbar.set"))
    );
    assert_stopped(&["duplicate route", "route owner"]);
}

#[test]
fn rejected_computer_shuts_down_for_a_duplicate_owner_or_a_wrong_domain() {
    let (context, _) = test_context();
    let registrations: &[Register] = &[computer_worker, |_| {
        Ok(Some(WorkerExtension::spawn(
            "duplicate computer",
            &[],
            true,
        )))
    }];
    let result = ShellModules::register(&context, &[(Domain::Computer, registrations)]);
    assert!(matches!(result, Err(message) if message.contains("Conflicting computer")));
    assert_stopped(&["duplicate computer", "computer owner"]);

    let result = ShellModules::register(&context, &[(Domain::Surfaces, &[computer_worker])]);
    assert!(matches!(result, Err(message) if message.contains("Conflicting computer")));
    assert_stopped(&["computer owner"]);
}

#[test]
fn factory_error_rolls_back_preceding_workers_and_skips_unavailable_factories() {
    let (context, _) = test_context();
    let registrations: &[Register] = &[
        |_| Ok(None),
        routed_worker,
        |_| Err("factory failed".into()),
    ];
    let result = ShellModules::register(&context, &[(Domain::Surfaces, registrations)]);
    assert!(matches!(result, Err(message) if message == "factory failed"));
    assert_stopped(&["route owner"]);
}

#[test]
fn accepted_workers_are_available_until_shutdown_and_stop_once_in_reverse_order() {
    let (context, _) = test_context();
    let modules = ShellModules::register(
        &context,
        &[
            (Domain::Surfaces, &[routed_worker]),
            (Domain::Computer, &[|_| Ok(None), computer_worker]),
        ],
    )
    .unwrap();
    assert!(modules.has_call("toolbar.set"));
    assert!(modules.has_computer());
    assert_stopped(&[]);
    modules.shutdown();
    modules.shutdown();
    drop(modules);
    assert_stopped(&["computer owner", "route owner"]);
}

#[test]
fn host_intercepted_app_and_update_routes_are_rejected_for_modules() {
    struct Reserved(&'static [&'static str], &'static [&'static str]);
    impl Extension for Reserved {
        fn calls(&self) -> &[&'static str] {
            self.0
        }
        fn posts(&self) -> &[&'static str] {
            self.1
        }
    }
    let (context, _) = test_context();
    let cases: [(&str, Register); 5] = [
        ("app.about", |_| {
            Ok(Some(Box::new(Reserved(&["app.about"], &[]))))
        }),
        ("update.check", |_| {
            Ok(Some(Box::new(Reserved(&[], &["update.check"]))))
        }),
        ("update.install", |_| {
            Ok(Some(Box::new(Reserved(&[], &["update.install"]))))
        }),
        ("update.releaseNotesShown", |_| {
            Ok(Some(Box::new(Reserved(&[], &["update.releaseNotesShown"]))))
        }),
        ("update.dismissReleaseNotes", |_| {
            Ok(Some(Box::new(Reserved(
                &[],
                &["update.dismissReleaseNotes"],
            ))))
        }),
    ];
    for (route, factory) in cases {
        let result = ShellModules::register(&context, &[(Domain::SystemIntegration, &[factory])]);
        assert!(
            matches!(result, Err(message) if message.contains(route)),
            "{route}"
        );
    }
}
