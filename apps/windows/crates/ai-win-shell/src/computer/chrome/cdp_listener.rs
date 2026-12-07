use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::io;
use tokio::{net::TcpListener, sync::oneshot};
use tokio_tungstenite::{
    accept_hdr_async_with_config,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
        protocol::WebSocketConfig,
    },
};

pub(super) const MAX_RESPONSE: usize = 1_700_000;

pub(super) async fn serve(
    listener: TcpListener,
    path: &str,
    command: &Value,
    response: oneshot::Receiver<Value>,
    send: impl FnOnce(Value) -> io::Result<()>,
    owns_peer: impl Fn(std::net::SocketAddr) -> bool,
) -> io::Result<Value> {
    let (socket, peer) = listener.accept().await?;
    if !peer.ip().is_loopback() || !owns_peer(peer) {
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
    if value(ws.next().await, 256)? != *command || !owns_peer(peer) {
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
    Ok(value)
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
