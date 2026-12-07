#[path = "../cdp_listener.rs"]
mod cdp_listener;
#[path = "../session/jpeg_observation.rs"]
mod jpeg_observation;

use serde_json::{Value, json};
use std::{
    io::{self, Write},
    process::{Command, Stdio},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{net::TcpListener, sync::oneshot};

fn command(scroll: bool) -> Value {
    if scroll {
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
            + 2500;
        json!({"id":1,"method":"Atd.scrollSelected","params":{"direction":"down","document":"f397998e-1400-453c-8bf9-9acd4f6fbeda","deadline":deadline}})
    } else {
        json!({"id":1,"method":"Page.captureScreenshot","params":{}})
    }
}

fn extension(command: Value, conn: &str, revoked: bool) -> io::Result<Option<Value>> {
    let mut shell_frame = Command::new("node")
        .arg("--experimental-transform-types")
        .arg(std::env::var_os("ATD_FIXTURE_DOCUMENT").unwrap())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = shell_frame.stdin.take().unwrap();
    serde_json::to_writer(
        &mut input,
        &json!({"command":command,"conn":conn,"revoked":revoked}),
    )?;
    drop(input);
    let out = shell_frame.wait_with_output()?;
    assert!(out.status.success());
    Ok(serde_json::from_slice(&out.stdout)?)
}

async fn run(scroll: bool, revoked: bool) {
    let nonce = "1".repeat(64);
    let path = format!("/devtools/browser/{nonce}");
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("ws://{}{path}", listener.local_addr().unwrap());
    let worker = std::env::var_os("ATD_FIXTURE_PACKED_WORKER").unwrap();
    let mut child = Command::new("node")
        .arg(worker)
        .env("ATD_BROWSER_CHANNEL", "windows-selected")
        .env("ATD_CDP_WS", url)
        .env_remove("NODE_OPTIONS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let message = command(scroll);
    let mut stdin = child.stdin.take().unwrap();
    serde_json::to_writer(&mut stdin, &message).unwrap();
    stdin.write_all(b"\n").unwrap();
    let (tx, rx) = oneshot::channel();
    let exchange = cdp_listener::serve(
        listener,
        &path,
        &message,
        rx,
        |call| {
            assert_eq!(call, message);
            if let Some(response) = extension(call, &nonce, revoked)? {
                let _ = tx.send(response);
            }
            Ok(())
        },
        |peer| peer.ip().is_loopback(),
    );
    let result = tokio::time::timeout(Duration::from_secs(8), exchange)
        .await
        .unwrap();
    if result.is_err() {
        drop(stdin);
    }
    let output = child.wait_with_output().unwrap();
    if !revoked {
        assert!(output.status.success());
        let value: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(value, result.unwrap());
        if scroll {
            assert_eq!(value["result"]["scroll"], "moved");
        } else {
            let data = value["result"]["data"].as_str().unwrap();
            assert_eq!(
                value["result"]["document"],
                "f397998e-1400-453c-8bf9-9acd4f6fbeda"
            );
            let result = jpeg_observation::result(
                &json!({"targetRef":{"id":"selected"}}),
                &nonce,
                "https://fixture.invalid/selected",
                data,
                "2026-12-07T00:00:00Z",
            )
            .unwrap();
            let observation = &result["observation"];
            assert_eq!(observation["ref"]["targetRefId"], "selected");
            assert_eq!(observation["capture"]["width"], 8);
            assert_eq!(observation["capture"]["height"], 6);
            assert_eq!(observation["screenshot"]["base64"], data);
        }
    } else {
        assert!(result.as_ref().is_err() || result.unwrap()["error"].is_object());
        if output.status.success() {
            assert!(serde_json::from_slice::<Value>(&output.stdout).unwrap()["error"].is_object());
        } else {
            assert!(output.stdout.is_empty());
        }
    }
}

#[test]
fn packed_worker_and_extension_consume_the_original_selection() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            run(false, false).await;
            run(true, false).await;
            run(true, true).await;
        });
}
