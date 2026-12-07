use super::*;
use crate::capabilities::shell_modules::{Domain, ShellModules};
use ai_win_core::capabilities::arbiter::DeviceArbiter;
use ai_win_relay::RelayState;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

fn ctx() -> Context {
    Context {
        relay: RelayState::new().unwrap(),
        devices: DeviceArbiter::default(),
        windows: ModuleWindows::default(),
        wake: Arc::new(|| {}),
    }
}
#[test]
fn production_provider_registers_and_shuts_down_when_storage_is_absent() {
    let c = ctx();
    let modules = ShellModules::register(
        &c,
        &[(
            Domain::Computer,
            &[|ctx| register_at(ctx, None, Box::new(chrome::reload_capture_recovery))],
        )],
    )
    .unwrap();
    assert!(modules.has_computer());
    assert!(modules.has_call("computer.preview.show"));
    assert!(modules.announcements().computer_hello.is_none());
    modules.shutdown();
    assert!(c.devices.held().is_empty());
}

#[test]
fn production_provider_hello_tracks_the_actual_host_lock_without_a_driver() {
    thread_local! {static PATH:RefCell<Option<PathBuf>> = const { RefCell::new(None) };}
    let dir = tempfile::tempdir().unwrap();
    PATH.with(|p| p.replace(Some(dir.path().into())));
    let lock = std::fs::File::create(dir.path().join("host.lock")).unwrap();
    lock.lock().unwrap();
    let c = ctx();
    let modules = ShellModules::register(
        &c,
        &[(
            Domain::Computer,
            &[|ctx| {
                let path = PATH.with(|p| p.borrow().clone()).unwrap();
                let recover = chrome::fixture_recovery(path.join("pending.json"), &ctx.devices)?;
                register_at(ctx, Some(path), recover)
            }],
        )],
    )
    .unwrap();
    assert!(modules.has_computer());
    assert!(modules.announcements().computer_hello.is_none());
    drop(lock);
    let end = Instant::now() + Duration::from_secs(6);
    let hello = loop {
        if let Some(v) = modules.announcements().computer_hello {
            break v;
        }
        assert!(
            Instant::now() < end,
            "host did not acquire its private fixture lock"
        );
        std::thread::sleep(Duration::from_millis(30));
    };
    assert_eq!(hello["type"], "computer.hello");
    assert_eq!(hello["host"]["protocol"], 12);
    assert_eq!(hello["host"]["lockHeld"], true);
    assert_eq!(hello["host"]["hostGeneration"], 1);
    assert!(
        hello["host"]["profiles"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["engine"] != "atd")
    );
    modules.shutdown();
    assert!(c.devices.held().is_empty());
    PATH.with(RefCell::take);
}
