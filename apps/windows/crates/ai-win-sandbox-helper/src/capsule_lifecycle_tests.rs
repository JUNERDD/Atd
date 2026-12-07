use super::*;
use windows_sys::Win32::System::Threading::GetCurrentProcess;

fn private(path: &Path) -> io::Result<()> {
    create_launch_directory(path, true)
}

fn fixture_registry(root: &Path) -> io::Result<Registry> {
    let base = root.join(BASE);
    private(&base)?;
    Ok(Registry {
        _pin: directory_pin(&base)?,
        base,
    })
}

#[test]
fn scavenge_keeps_current_owner_and_uses_creation_time_to_reap_stale_pid() -> io::Result<()> {
    let root = tempfile::tempdir()?;
    let registry = fixture_registry(root.path())?;
    // SAFETY: GetCurrentProcess returns the querying process pseudohandle.
    let live = LaunchOwner::read(unsafe { GetCurrentProcess() })?;
    let reused = LaunchOwner {
        created: live.created - 1,
        ..live
    };
    let live_root = registry.owner_path(live);
    let old_root = registry.owner_path(reused);
    let id = "launch-abcd1234abcd1234abcd1234abcd1234";
    let legacy = registry.base.join(id);
    for dir in [&live_root, &old_root, &legacy] {
        private(dir)?;
    }

    let initial = old_root.join(id);
    private(&initial)?;
    fs::write(initial.join("ipc.key"), b"synthetic early handoff data")?;
    let active = live_root.join(id);
    private(&active)?;
    fs::write(active.join("stdout"), b"synthetic active stdout")?;
    fs::write(legacy.join("stdout"), b"unproven legacy owner")?;

    registry.scavenge()?;
    assert!(active.join("stdout").is_file());
    assert!(legacy.join("stdout").is_file());
    assert!(!old_root.exists());

    fs::write(
        legacy.join("spool.owner"),
        format!("{}:{}", reused.pid, reused.created),
    )?;
    registry.scavenge()?;
    assert!(!legacy.exists());
    Ok(())
}

#[test]
fn capsule_delete_preserves_active_pins_and_rejects_hardlinked_contents() -> io::Result<()> {
    let root = tempfile::tempdir()?;
    let registry = fixture_registry(root.path())?;
    let capsule = registry
        .base
        .join("launch-abcd1234abcd1234abcd1234abcd1234");
    private(&capsule)?;
    let pin = directory_pin(&capsule)?;
    assert!(remove_capsule(&capsule).is_err_and(|error| busy(&error)));
    drop(pin);

    let outside = root.path().join("untouched");
    fs::write(&outside, b"separate fixture data")?;
    fs::hard_link(&outside, capsule.join("stdout"))?;
    fs::write(capsule.join("ipc.key"), b"owned fixture material")?;
    assert!(remove_capsule(&capsule).is_err());
    assert_eq!(fs::read(&outside)?, b"separate fixture data");
    assert!(capsule.join("ipc.key").is_file());

    fs::remove_file(capsule.join("stdout"))?;
    remove_capsule(&capsule)?;
    assert!(!capsule.exists());
    assert_eq!(fs::read(&outside)?, b"separate fixture data");
    Ok(())
}

#[test]
fn capsule_delete_does_not_traverse_directory_junctions() -> io::Result<()> {
    let root = tempfile::tempdir()?;
    let registry = fixture_registry(root.path())?;
    let outside = root.path().join("outside");
    fs::create_dir(&outside)?;
    fs::write(outside.join("ipc.key"), b"independent material")?;
    let capsule = registry
        .base
        .join("launch-abcd1234abcd1234abcd1234abcd1234");
    let node = std::env::var_os("ATD_SMOKE_NODE_EXE").unwrap_or_else(|| "node.exe".into());
    let status = std::process::Command::new(node)
        .args([
            "-e",
            "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
        ])
        .arg(&outside)
        .arg(&capsule)
        .status()?;
    assert!(status.success());
    assert!(remove_capsule(&capsule).is_err());
    assert_eq!(fs::read(outside.join("ipc.key"))?, b"independent material");
    fs::remove_dir(capsule)?;
    Ok(())
}

#[test]
fn scavenge_reaps_unstarted_sibling_while_guardian_still_holds_owner() -> io::Result<()> {
    let root = tempfile::tempdir()?;
    let registry = fixture_registry(root.path())?;
    // SAFETY: GetCurrentProcess returns the querying process pseudohandle.
    let live = LaunchOwner::read(unsafe { GetCurrentProcess() })?;
    let stale = registry.owner_path(LaunchOwner {
        created: live.created - 1,
        ..live
    });
    private(&stale)?;
    let active = stale.join("launch-abcd1234abcd1234abcd1234abcd1234");
    let pending = stale.join("launch-abcd1234abcd1234abcd1234abcd1235");
    private(&active)?;
    private(&pending)?;
    fs::write(active.join("ipc.key"), b"live guardian data")?;
    fs::write(pending.join("ipc.key"), b"unstarted sandbox data")?;
    let owner_pin = directory_pin(&stale)?;
    let capsule_pin = directory_pin(&active)?;

    registry.scavenge()?;
    assert!(active.join("ipc.key").is_file());
    assert!(!pending.exists());

    drop(capsule_pin);
    drop(owner_pin);
    registry.scavenge()?;
    assert!(!stale.exists());
    Ok(())
}
