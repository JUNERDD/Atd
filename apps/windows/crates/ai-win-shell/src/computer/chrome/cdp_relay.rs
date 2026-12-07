use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{io, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::oneshot,
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    accept_hdr_async_with_config, client_async,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
        protocol::WebSocketConfig,
    },
};

const CAPTURE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_RESPONSE: usize = 1_700_000;

pub enum Command<'a> {
    Screenshot,
    Scroll {
        direction: &'a str,
        document: &'a str,
        deadline: i64,
    },
}

impl Command<'_> {
    fn message(self) -> Value {
        match self {
            Self::Screenshot => json!({"id":1,"method":"Page.captureScreenshot","params":{}}),
            Self::Scroll {
                direction,
                document,
                deadline,
            } => json!({
                "id":1,"method":"Atd.scrollSelected","params":{
                    "direction":direction,"document":document,"deadline":deadline
                }
            }),
        }
    }
}

pub fn exchange(
    nonce: &str,
    command: Command<'_>,
    response: oneshot::Receiver<Value>,
    send: impl FnOnce(Value) -> io::Result<()>,
    stopped: &dyn Fn() -> bool,
) -> io::Result<Value> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let exchange = timeout(
                CAPTURE_TIMEOUT,
                round_trip(nonce, command.message(), response, send),
            );
            tokio::select! {
                result = exchange => result.map_err(io::Error::other)?,
                () = stop_when(stopped) => Err(io::ErrorKind::Interrupted.into()),
            }
        })
}

async fn stop_when(stopped: &dyn Fn() -> bool) {
    while !stopped() {
        sleep(Duration::from_millis(20)).await;
    }
}

async fn round_trip(
    nonce: &str,
    command: Value,
    response: oneshot::Receiver<Value>,
    send: impl FnOnce(Value) -> io::Result<()>,
) -> io::Result<Value> {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
    let local = listener.local_addr()?;
    let path = format!("/devtools/browser/{nonce}");
    let ((), result) = tokio::try_join!(
        accept(&listener, &path, response, &command, send),
        read(local, &path, &command),
    )?;
    Ok(result)
}

async fn accept(
    listener: &TcpListener,
    path: &str,
    response: oneshot::Receiver<Value>,
    command: &Value,
    send: impl FnOnce(Value) -> io::Result<()>,
) -> io::Result<()> {
    let (socket, peer) = listener.accept().await?;
    if !peer.ip().is_loopback() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let host = listener.local_addr()?.to_string();
    let bounds = WebSocketConfig::default()
        .max_message_size(Some(512))
        .max_frame_size(Some(512));
    let mut ws = accept_hdr_async_with_config(
        socket,
        |request: &Request, reply: Response| {
            let matches = request.uri().path_and_query().map(|url| url.as_str()) == Some(path)
                && request
                    .headers()
                    .get("host")
                    .and_then(|value| value.to_str().ok())
                    == Some(host.as_str())
                && !request.headers().contains_key("origin");
            if matches {
                Ok(reply)
            } else {
                let mut reject =
                    tokio_tungstenite::tungstenite::handshake::server::ErrorResponse::new(None);
                *reject.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
                Err(reject)
            }
        },
        Some(bounds),
    )
    .await
    .map_err(io::Error::other)?;
    if value(ws.next().await, 256)? != *command {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    // Send this generated command only. Never forward client-supplied parameters.
    send(command.clone())?;
    let value = response.await.map_err(io::Error::other)?;
    let text = serde_json::to_string(&value)?;
    if text.len() > MAX_RESPONSE {
        return Err(io::ErrorKind::InvalidData.into());
    }
    ws.send(Message::Text(text.into()))
        .await
        .map_err(io::Error::other)?;
    Ok(())
}

async fn read(local: std::net::SocketAddr, path: &str, command: &Value) -> io::Result<Value> {
    let socket = TcpStream::connect(local).await?;
    let request = format!("ws://{local}{path}");
    let (mut ws, _) = client_async(request, socket)
        .await
        .map_err(io::Error::other)?;
    ws.send(Message::Text(serde_json::to_string(command)?.into()))
        .await
        .map_err(io::Error::other)?;
    value(ws.next().await, MAX_RESPONSE)
}

fn value(
    msg: Option<Result<Message, tokio_tungstenite::tungstenite::Error>>,
    max: usize,
) -> io::Result<Value> {
    match msg {
        Some(Ok(Message::Text(text))) if text.len() <= max => Ok(serde_json::from_str(&text)?),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_relay_dispatches_only_its_generated_command() {
        let nonce = "a37c4e4c3804f8763a13ed88b2eea7358280bb05baa5e8f1bbd3bc469d8f99d8";
        let (tx, rx) = oneshot::channel();
        let result = exchange(
            nonce,
            Command::Screenshot,
            rx,
            move |command| {
                assert_eq!(
                    command,
                    json!({"id":1,"method":"Page.captureScreenshot","params":{}})
                );
                let _ = tx.send(json!({"id":1,"result":{"data":"opaque-test-image"}}));
                Ok(())
            },
            &|| false,
        )
        .unwrap();
        assert_eq!(result["result"]["data"], "opaque-test-image");
    }
}
