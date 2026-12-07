use super::super::engines::PreparedSelectedWorker;
use super::cdp_listener;
use serde_json::{Value, json};
use std::{io, time::Duration};
use tokio::{
    net::TcpListener,
    sync::oneshot,
    time::{sleep, timeout},
};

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

pub(super) fn exchange(
    worker: Box<dyn PreparedSelectedWorker>,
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
            let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
            let local = listener.local_addr()?;
            let path = format!("/devtools/browser/{nonce}");
            let url = format!("ws://{local}{path}");
            let command = command.message();
            let (session, stdout) = worker.start(&url, &command, stopped)?;
            let exchange = cdp_listener::serve(listener, &path, &command, response, send, |peer| session.owns(peer, local));
            let verified = async {
                let value = exchange.await?;
                let reported = stdout.await.map_err(io::Error::other)??;
                if stopped() || value != reported { return Err(io::ErrorKind::PermissionDenied.into()); }
                Ok(reported)
            };
            tokio::select! {
                result = timeout(Duration::from_secs(8), verified) => result.map_err(io::Error::other)?,
                () = stop_when(stopped) => Err(io::ErrorKind::Interrupted.into()),
            }
        })
}

async fn stop_when(stopped: &dyn Fn() -> bool) {
    while !stopped() {
        sleep(Duration::from_millis(20)).await;
    }
}
