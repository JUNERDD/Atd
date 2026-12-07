#[path = "../../ai-win-shell/src/computer/native_capabilities.rs"]
mod native_capabilities;

use ai_win_driver_kit::DriverRoute;
use serde_json::json;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

#[test]
#[ignore = "requires the installed service package dependencies and the workspace Node version"]
fn service_admits_native_click_and_submit_with_a_final_read_only_wait() {
    let protocol = Path::new(env!("CARGO_MANIFEST_DIR"))
        .canonicalize()
        .unwrap();
    let root = protocol.join("../../../..");
    let routes = [DriverRoute::AxAction, DriverRoute::Pointer];
    let data = json!({
        "profile":native_capabilities::native_profile(),
        "foreground":native_capabilities::capabilities(&routes,true),
        "background":native_capabilities::capabilities(&routes,false),
    });
    let mut child = Command::new("node")
        .current_dir(root)
        .args([
            "--experimental-transform-types",
            "--import",
            "./packages/agent-contracts/test/register-source.mjs",
        ])
        .arg(protocol.join("tests/fixtures/native-service.mjs"))
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    input
        .write_all(&serde_json::to_vec(&data).unwrap())
        .unwrap();
    drop(input);
    assert!(child.wait().unwrap().success());
}
