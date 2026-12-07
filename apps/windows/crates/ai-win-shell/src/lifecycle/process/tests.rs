use super::*;
use crate::lifecycle::broker::fresh_pipe;
use std::{
    fs, thread,
    time::{Duration, Instant},
};

#[test]
fn an_unresumed_service_is_reaped_when_the_launch_is_abandoned() {
    let installation = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let resources = installation.path().join("resources");
    let node = resources.join("node/node.exe");
    let script = resources.join("agent-service/dist/cli.js");
    fs::create_dir_all(node.parent().unwrap()).unwrap();
    fs::create_dir_all(script.parent().unwrap()).unwrap();
    // The image is never resumed. It is a local test binary in a synthetic installation.
    fs::copy(env::current_exe().unwrap(), &node).unwrap();
    fs::write(script, "").unwrap();

    let suspended =
        launch_suspended(installation.path(), data.path(), &fresh_pipe().unwrap()).unwrap();
    let observer = Process::existing(suspended.process.pid).unwrap();
    assert!(observer.alive());
    assert_eq!(
        observer.created().unwrap(),
        suspended.process.created().unwrap()
    );
    assert!(suspended.process.job_contains(&observer).unwrap());
    drop(suspended);

    let until = Instant::now() + Duration::from_secs(5);
    while observer.alive() && Instant::now() < until {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(!observer.alive());
}

#[test]
fn bundled_service_environment_contains_only_its_fresh_broker_name() {
    let pipe = fresh_pipe().unwrap();
    let block = environment(Path::new(r"C:\example\node"), &pipe).unwrap();
    let variables = block
        .split(|value| *value == 0)
        .map(String::from_utf16_lossy);
    let name = format!("{BROKER_ENV}=");
    let pairs = variables
        .filter(|variable| variable.to_ascii_uppercase().starts_with(&name))
        .collect::<Vec<_>>();
    assert_eq!(pairs, [format!("{name}{pipe}")]);
}
