#[path = "../cdp_listener.rs"]
mod cdp_listener;
#[path = "../session/jpeg_observation.rs"]
mod jpeg_observation;

use serde_json::{Value, json};
use std::{
    cell::Cell,
    io::{self, Write},
    process::{Child, Command, Output, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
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

// These children emit a bounded fixture response. A live extension timer or a broken worker
// must not leave a loopback peer waiting beyond the fixture's deadline.
fn wait_bounded(mut child: Child, label: &str, limit: Duration) -> io::Result<Output> {
    let deadline = Instant::now() + limit;
    loop {
        if child.try_wait()?.is_some() {
            return child.wait_with_output();
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("{label} did not exit within {limit:?}"),
            ));
        }
        thread::sleep(Duration::from_millis(10));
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
    let out = wait_bounded(
        shell_frame,
        "selected extension fixture",
        Duration::from_secs(3),
    )?;
    if !out.status.success() {
        return Err(io::Error::other(format!(
            "selected extension fixture exited with {}",
            out.status
        )));
    }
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
    let reached_extension = Cell::new(false);
    let exchange = cdp_listener::serve(
        listener,
        &path,
        &message,
        rx,
        |call| {
            assert_eq!(call, message);
            let response = extension(call, &nonce, revoked)?;
            reached_extension.set(true);
            if let Some(response) = response {
                let _ = tx.send(response);
            }
            Ok(())
        },
        |peer| peer.ip().is_loopback(),
    );
    let result = tokio::time::timeout(Duration::from_secs(8), exchange)
        .await
        .unwrap_or_else(|_| {
            Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "loopback exchange timed out",
            ))
        });
    let output = if result.is_err() {
        drop(stdin);
        wait_bounded(child, "packed browser worker", Duration::from_secs(3))
    } else {
        let output = wait_bounded(child, "packed browser worker", Duration::from_secs(3));
        drop(stdin);
        output
    }
    .unwrap();
    if !revoked {
        assert!(
            output.status.success(),
            "packed browser worker exited with {} after {result:?}",
            output.status
        );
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
        assert!(
            reached_extension.get(),
            "the extension must prove the page changed"
        );
        assert!(result.as_ref().is_err() || result.unwrap()["error"].is_object());
        if output.status.success() {
            assert!(serde_json::from_slice::<Value>(&output.stdout).unwrap()["error"].is_object());
        } else {
            assert!(output.stdout.is_empty());
        }
    }
}

fn scenario(scroll: bool, revoked: bool) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(run(scroll, revoked));
}

#[test]
fn packed_worker_and_extension_capture_the_original_selection() {
    scenario(false, false);
}

#[test]
fn packed_worker_and_extension_scroll_the_original_selection() {
    scenario(true, false);
}

#[test]
fn packed_worker_and_extension_refuse_a_replacement_at_the_same_url() {
    scenario(true, true);
}
