use std::time::Duration;

use futures_util::{Sink, SinkExt};
use tokio::net::TcpStream;
use tokio_tungstenite::{
    WebSocketStream, client_async_with_config,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        http::HeaderValue,
        protocol::{CloseFrame, WebSocketConfig, frame::coding::CloseCode},
    },
};

use crate::Endpoint;

pub(crate) use ai_win_core::bridge::backlog::MAX_FRAME_PAYLOAD_BYTES as MAX_MESSAGE_BYTES;
pub(crate) const SERVICE_RESTART: u16 = 1012;
pub(crate) const SERVICE_RESTART_REASON: &str = "The agent service restarted.";
pub(crate) type ServiceSocket = WebSocketStream<TcpStream>;

pub(crate) async fn connect(endpoint: &Endpoint) -> Result<ServiceSocket, ()> {
    if !endpoint.owner_is_current() {
        return Err(());
    }
    let mut request = endpoint
        .socket_url()
        .into_client_request()
        .map_err(|_| ())?;
    let mut auth =
        HeaderValue::from_str(&format!("Bearer {}", endpoint.token())).map_err(|_| ())?;
    auth.set_sensitive(true);
    request.headers_mut().insert("authorization", auth);
    request
        .headers_mut()
        .insert("sec-websocket-protocol", HeaderValue::from_static("ai.v1"));
    let config = WebSocketConfig::default()
        .max_frame_size(Some(MAX_MESSAGE_BYTES))
        .max_message_size(Some(MAX_MESSAGE_BYTES));
    let url = url::Url::parse(&endpoint.socket_url()).map_err(|_| ())?;
    let port = url.port_or_known_default().ok_or(())?;
    let addresses = match url.host() {
        Some(url::Host::Ipv4(ip)) if ip.is_loopback() => {
            vec![std::net::SocketAddr::new(ip.into(), port)]
        }
        Some(url::Host::Ipv6(ip)) if ip.is_loopback() => {
            vec![std::net::SocketAddr::new(ip.into(), port)]
        }
        Some(url::Host::Domain("localhost")) => vec![
            ([127, 0, 0, 1], port).into(),
            (std::net::Ipv6Addr::LOCALHOST, port).into(),
        ],
        _ => return Err(()),
    };
    let (connection, response) = tokio::time::timeout(Duration::from_secs(8), async {
        let stream = TcpStream::connect(addresses.as_slice())
            .await
            .map_err(|_| ())?;
        if !endpoint.owner_is_current() {
            return Err(());
        }
        client_async_with_config(request, stream, Some(config))
            .await
            .map_err(|_| ())
    })
    .await
    .map_err(|_| ())??;
    if !response
        .headers()
        .get("sec-websocket-protocol")
        .is_some_and(|value| value == "ai.v1")
    {
        return Err(());
    }
    Ok(connection)
}

pub(crate) async fn send(
    socket: &mut (impl Sink<Message> + Unpin),
    frame: Message,
) -> Result<(), ()> {
    tokio::time::timeout(Duration::from_secs(5), socket.send(frame))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

pub(crate) async fn close(socket: &mut ServiceSocket, code: u16, reason: &str) {
    let mut end = reason.len().min(123);
    while !reason.is_char_boundary(end) {
        end -= 1;
    }
    let frame = CloseFrame {
        code: CloseCode::from(code),
        reason: reason[..end].into(),
    };
    let _ = send(socket, Message::Close(Some(frame))).await;
}
