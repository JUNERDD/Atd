#![cfg(target_os = "macos")]

use ai_win_driver_kit::*;
use std::{
    fs,
    io::BufReader,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

// Build the repository's Swift v2 models and the host's actual stream codec without
// starting an app or consulting the development signing configuration.
struct Workspace(PathBuf);

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn compile(command: &mut Command) {
    let result = command.output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
fn actual_swift_host_streams_hello_cancel_and_decodes_extended_failure() {
    let kit = Path::new(env!("CARGO_MANIFEST_DIR"))
        .canonicalize()
        .unwrap();
    let sources = kit.join("../../../../apps/macos/Sources");
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = Workspace(
        std::env::temp_dir().join(format!("atd-swift-wire-{}-{stamp}", std::process::id())),
    );
    fs::create_dir(&dir.0).unwrap();
    let mut model = Command::new("swiftc");
    model.current_dir(&dir.0).args([
        "-emit-library",
        "-static",
        "-emit-module",
        "-module-name",
        "AIComputerDriverKit",
    ]);
    for file in fs::read_dir(sources.join("AIComputerDriverKit")).unwrap() {
        let file = file.unwrap().path();
        if file.extension().is_some_and(|ext| ext == "swift") {
            model.arg(file);
        }
    }
    compile(&mut model);
    let binary = dir.0.join("wire-probe");
    compile(
        Command::new("swiftc")
            .current_dir(&dir.0)
            .args(["-I", ".", "-L", ".", "-lAIComputerDriverKit"])
            .arg(sources.join("AICore/Computer/Native/DriverFrameCodec.swift"))
            .arg(kit.join("tests/fixtures/WireProbe.swift"))
            .arg("-o")
            .arg(&binary),
    );

    let mut probe = Command::new(binary)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut output = BufReader::new(probe.stdout.take().unwrap());
    let first: DriverRequestFrame = read_frame(&mut output).unwrap().unwrap();
    assert!(matches!(first.request, DriverRequest::Hello(ref h) if h.client_protocol_version == 2));
    assert_eq!(first.id, 21);
    let second: DriverRequestFrame = read_frame(output).unwrap().unwrap();
    assert!(matches!(second.request, DriverRequest::Cancel(ref c) if c.cancel_id == first.id));
    assert_eq!(second.id, 22);

    let hello = DriverHello {
        protocol_version: PROTOCOL_VERSION,
        generation: 8,
        attributed_bundle_id: None,
        capabilities: vec![],
    };
    let mut input = probe.stdin.take().unwrap();
    write_frame(
        &mut input,
        &DriverOutgoing::Event {
            event: DriverEvent::Ready(hello.clone()),
        },
    )
    .unwrap();
    write_frame(
        &mut input,
        &DriverOutgoing::Response {
            response: DriverResponseFrame::new(first.id, Ok(DriverResult::Hello(hello))),
        },
    )
    .unwrap();
    let mut failure = DriverFailure::new(DriverRefusalCode::StaleElement, "fixture");
    failure.foreground = Some(DriverForegroundFailure {
        frontmost: DriverFrontmostCheck {
            frontmost_pid_before: Some(10),
            frontmost_pid_after: Some(10),
            target_raised: true,
        },
        user_window_restored: Some(true),
        pointer_moved: Some(true),
    });
    write_frame(
        &mut input,
        &DriverOutgoing::Response {
            response: DriverResponseFrame::new(23, Err(failure)),
        },
    )
    .unwrap();
    drop(input);
    assert!(probe.wait().unwrap().success());
}
