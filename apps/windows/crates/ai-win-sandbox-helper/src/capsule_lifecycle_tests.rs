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

#[test]
fn late_guardian_reaps_its_released_capsule_while_service_and_sibling_live() -> io::Result<()> {
    let root = tempfile::tempdir()?;
    let registry = fixture_registry(root.path())?;
    // SAFETY: GetCurrentProcess returns the test service's process pseudohandle.
    let service = unsafe { GetCurrentProcess() };
    let owner = registry.owner_path(LaunchOwner::read(service)?);
    let id = "844229708f8b416bb09c4560bf8f195c";
    let finished = owner.join(format!("launch-{id}"));
    let active = owner.join("launch-844229708f8b416bb09c4560bf8f195d");
    for dir in [&owner, &finished, &active] {
        private(dir)?;
    }
    for file in ["stdout", "stderr", "ipc.key", "guardian.started"] {
        fs::write(finished.join(file), b"synthetic finished run data")?;
        fs::write(active.join(file), b"synthetic active run data")?;
    }
    let pin = directory_pin(&finished)?;
    let sibling_pin = directory_pin(&active)?;

    // Before Node finishes reading, even a completed guardian leaves all files intact.
    reap_released(&owner, id)?;
    assert!(finished.join("stdout").is_file());
    // Node can publish its release before the guardian's delayed teardown finishes.
    record_release(&owner, id)?;
    record_release(&owner, id)?;
    assert!(reap_released(&owner, id).is_err_and(|error| busy(&error)));
    registry.scavenge()?;
    assert!(finished.join("ipc.key").is_file());
    fs::write(finished.join("guardian.done"), [])?;
    drop(pin);

    reap_released(&owner, id)?;
    assert!(!finished.exists());
    assert!(!owner.join(format!("{RELEASED}{id}")).exists());
    assert!(parent_alive(service)?);
    assert!(active.join("ipc.key").is_file());
    assert!(active.join("stderr").is_file());
    drop(sibling_pin);
    registry.scavenge()?;
    assert!(active.join("stdout").is_file());
    Ok(())
}

#[test]
fn recovery_retries_interrupted_releases_while_the_owner_is_still_live() -> io::Result<()> {
    let root = tempfile::tempdir()?;
    let registry = fixture_registry(root.path())?;
    // SAFETY: GetCurrentProcess returns the test service's process pseudohandle.
    let owner = registry.owner_path(LaunchOwner::read(unsafe { GetCurrentProcess() })?);
    private(&owner)?;
    let interrupted = "f9fb46877646402e8383b1368da6db88";
    let removed = "f9fb46877646402e8383b1368da6db89";
    let reader = owner.join(format!("launch-{interrupted}"));
    private(&reader)?;
    fs::write(reader.join("stdout"), b"synthetic retained output")?;

    // Model both breakpoints in deletion: some final files remain, or only the receipt remains.
    record_release(&owner, interrupted)?;
    record_release(&owner, removed)?;
    let receipt = owner.join(format!("{RELEASED}{interrupted}"));
    let output = open(&reader.join("stdout"), FILE_READ_DATA, SHARE)?;
    registry.scavenge()?;
    assert!(receipt.is_file());
    assert!(reader.join("stdout").is_file());
    assert!(!owner.join(format!("{RELEASED}{removed}")).exists());
    drop(output);

    registry.scavenge()?;
    registry.scavenge()?;
    assert!(owner.is_dir());
    assert!(!receipt.exists());
    assert!(!reader.exists());
    Ok(())
}
