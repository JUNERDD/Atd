use serde_json::{Value, json};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use super::{FIRST, SECOND, SERVICE, TASK, TOKEN};

struct Ledger {
    submit_wait: Option<(mpsc::SyncSender<()>, mpsc::Receiver<()>)>,
    created: usize,
    submitted: Vec<Value>,
    snapshots: usize,
    miss_first_answer: bool,
    summaries: usize,
    status: &'static str,
}

pub(super) struct ServiceFixture {
    pub(super) endpoint: ai_win_relay::Endpoint,
    ledger: Arc<Mutex<Ledger>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}

impl ServiceFixture {
    pub(super) fn start() -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = ai_win_relay::Endpoint::new(
            &format!("http://{}", listener.local_addr().unwrap()),
            TOKEN,
            SERVICE,
            1,
        )
        .unwrap();
        let ledger = Arc::new(Mutex::new(Ledger {
            submit_wait: None,
            created: 0,
            submitted: Vec::new(),
            snapshots: 0,
            miss_first_answer: false,
            summaries: 0,
            status: "queued",
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let worker = {
            let ledger = ledger.clone();
            let stop = stop.clone();
            thread::spawn(move || {
                while !stop.load(Ordering::Acquire) {
                    match listener.accept() {
                        Ok((socket, _)) => serve(socket, &ledger),
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(5))
                        }
                        Err(e) => panic!("{e}"),
                    }
                }
            })
        };
        Self {
            endpoint,
            ledger,
            stop,
            worker: Some(worker),
        }
    }
    pub(super) fn hold_submission(&self) -> (mpsc::Receiver<()>, mpsc::SyncSender<()>) {
        let (arrived, wait) = mpsc::sync_channel(1);
        let (release, resume) = mpsc::sync_channel(1);
        self.ledger.lock().unwrap().submit_wait = Some((arrived, resume));
        (wait, release)
    }

    pub(super) fn counts(&self) -> (usize, usize) {
        let ledger = self.ledger.lock().unwrap();
        (ledger.created, ledger.snapshots)
    }

    pub(super) fn miss_first_answer(&self) {
        self.ledger.lock().unwrap().miss_first_answer = true;
    }

    pub(super) fn summary_status(&self, status: &'static str) {
        self.ledger.lock().unwrap().status = status;
    }

    pub(super) fn summary_reads(&self) -> usize {
        self.ledger.lock().unwrap().summaries
    }

    pub(super) fn submitted(&self) -> Vec<Value> {
        self.ledger.lock().unwrap().submitted.clone()
    }
}

impl Drop for ServiceFixture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.worker.take().unwrap().join().unwrap();
    }
}

fn serve(mut socket: TcpStream, ledger: &Mutex<Ledger>) {
    socket.set_nonblocking(false).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut reader = BufReader::new(&socket);
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap().to_owned();
    let path = parts.next().unwrap().to_owned();
    let mut authenticated = false;
    let mut length = 0_usize;
    loop {
        line.clear();
        reader.read_line(&mut line).unwrap();
        if line == "\r\n" || line.is_empty() {
            break;
        }
        let (header, value) = line.trim_end().split_once(':').unwrap();
        match header.to_ascii_lowercase().as_str() {
            "authorization" => authenticated = value.trim() == format!("Bearer {TOKEN}"),
            "content-length" => length = value.trim().parse().unwrap(),
            _ => (),
        }
    }
    assert!(authenticated);
    assert!(length <= 512 * 1024, "fixture request too large");
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).unwrap();
    if method == "POST" && path == "/v1/tasks" {
        let wait = ledger.lock().unwrap().submit_wait.take();
        if let Some((arrived, resume)) = wait {
            arrived.send(()).unwrap();
            resume.recv_timeout(Duration::from_secs(3)).unwrap();
        }
    }
    let mut ledger = ledger.lock().unwrap();
    let (status, body) = match (method.as_str(), path.as_str()) {
        ("POST", "/v1/tasks") => {
            ledger.created += 1;
            ledger
                .submitted
                .push(serde_json::from_slice(&bytes).unwrap());
            let run = match ledger.created {
                1 => FIRST,
                2 => SECOND,
                _ => panic!("unexpected submit"),
            };
            (
                "200 OK",
                json!({"taskId":TASK,"runId":run,"duplicate":false}),
            )
        }
        ("GET", "/v1/tasks/fixture-task/summary") => {
            ledger.summaries += 1;
            (
                "200 OK",
                json!({
                    "summary":{"task":{"id":TASK,"title":"Real fixture task","runs":[
                        {"id":FIRST,"status":ledger.status},{"id":SECOND,"status":"queued"}
                    ]}}
                }),
            )
        }
        ("GET", "/v1/tasks/fixture-task/snapshot") => {
            ledger.snapshots += 1;
            let settled = if ledger.miss_first_answer && ledger.snapshots == 1 {
                json!({"kind":"assistant","runId":FIRST,"text":"Interim reply","streaming":true})
            } else {
                json!({"kind":"assistant","runId":FIRST,"text":"The settled answer","streaming":false})
            };
            (
                "200 OK",
                json!({
                    "snapshot":{"task":{"id":TASK,"title":"Real fixture task","runs":[{"id":FIRST,"status":"completed"}]},
                    "blocks":[
                        {"kind":"assistant","runId":"a-different-run","text":"wrong run","streaming":false},
                        settled,
                        {"kind":"assistant","runId":FIRST,"text":"still streaming","streaming":true},
                        {"kind":"tool","runId":FIRST,"text":"private tool output","streaming":false}
                    ]}
                }),
            )
        }
        ("GET", "/v1/settings") => ("404 Not Found", json!({})),
        _ => panic!("Unexpected fixture route {method} {path}"),
    };
    let bytes = serde_json::to_vec(&body).unwrap();
    write!(socket, "HTTP/1.1 {status}\r\nx-service-id: {SERVICE}\r\nx-protocol-version: 1\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", bytes.len()).unwrap();
    socket.write_all(&bytes).unwrap();
}
