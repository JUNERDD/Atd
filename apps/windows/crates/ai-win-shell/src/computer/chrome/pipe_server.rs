use ai_win_chrome_host::{
    framing,
    hello::{self, HostHello},
    identity::{self, HeldProcess, VerifiedBrowserExt},
    k2::K2OutboundFrame,
    pipe::{self, Pipe},
};
use serde_json::json;
use std::{
    fs::File,
    io,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use super::{
    super::process::pinned_sibling,
    session::{Channel, Link},
};

const IDLE_POLL: Duration = Duration::from_millis(20);
const IO_TIMEOUT: Duration = Duration::from_secs(4);

pub struct Server(Arc<AtomicBool>);

impl Server {
    pub fn start(channel: Arc<Channel>) -> io::Result<Self> {
        pinned_sibling(hello::EXE).map_err(io::Error::other)?;
        let sid = identity::current_sid()?;
        let name = pipe::name(&sid);
        let first = pipe::listen(&name, &sid, true)?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let stop = shutdown.clone();
        thread::Builder::new()
            .name("atd-chrome-pipe".into())
            .spawn(move || {
                if let Err(error) = listen(&channel, &stop, &name, &sid, first) {
                    eprintln!("Atd for Chrome listener stopped: {error}");
                    channel.listener_failed();
                }
                stop.store(true, Ordering::Release);
            })?;
        Ok(Self(shutdown))
    }

    pub fn stop(&self) {
        self.0.store(true, Ordering::Release);
    }

    pub fn running(&self) -> bool {
        !self.0.load(Ordering::Acquire)
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop();
    }
}

fn listen(
    channel: &Arc<Channel>,
    stop: &Arc<AtomicBool>,
    name: &str,
    sid: &str,
    mut server: File,
) -> io::Result<()> {
    let count = Arc::new(AtomicUsize::new(0));
    while !stop.load(Ordering::Acquire) {
        if count.load(Ordering::Acquire) >= (pipe::MAX_PIPE_INSTANCES - 1) as usize
            || !pipe::accept(&server)?
        {
            thread::sleep(IDLE_POLL);
            continue;
        }
        let next = pipe::listen(name, sid, false)?;
        let file = std::mem::replace(&mut server, next);
        let guard = Connection::new(count.clone());
        let channel = channel.clone();
        let stop = stop.clone();
        let sid = sid.to_owned();
        thread::Builder::new()
            .name("atd-chrome-link".into())
            .spawn(move || {
                let _guard = guard;
                let _ = serve(&channel, stop, &sid, file);
            })?;
    }
    Ok(())
}

struct Connection(Arc<AtomicUsize>);

impl Connection {
    fn new(count: Arc<AtomicUsize>) -> Self {
        count.fetch_add(1, Ordering::AcqRel);
        Self(count)
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn serve(channel: &Arc<Channel>, stop: Arc<AtomicBool>, sid: &str, file: File) -> io::Result<()> {
    let mut pipe = Pipe::new(file, stop);
    let host = HeldProcess::open(pipe.peer_pid(false)?, sid)?;
    let (path, _pinned_host) = pinned_sibling(hello::EXE).map_err(io::Error::other)?;
    identity::verify_atd(&host, &path)?;
    let browser = Arc::new(host.parent(sid)?);
    let publisher = browser.verified_browser()?;
    if let Err(error) = channel.verify_publisher(&publisher) {
        if error.to_string() == super::session::renewal::REVERIFY {
            pipe.set_deadline(Some(IO_TIMEOUT));
            framing::send(
                &mut pipe,
                &json!({"v":1,"t":"host.refused","reason":"publisherChanged"}),
                "refused",
            )?;
        }
        return Err(error);
    }
    // Verify both live kernel objects before admitting host.hello.
    host.ensure_live()?;
    browser.ensure_live()?;
    pipe.set_deadline(Some(IO_TIMEOUT));
    framing::send(&mut pipe, &json!({"v":1,"t":"host.ready"}), "ready")?;
    let body = framing::read(&mut pipe, 16_384)?.ok_or_else(identity::denied)?;
    let greeting: HostHello = serde_json::from_slice(&body)?;
    if !greeting.matches(host.pid, browser.pid)
        || !identity::same_name(browser.path.as_os_str(), greeting.browser_path.as_ref())
    {
        return Err(identity::denied());
    }
    let first = framing::read(&mut pipe, 16_384)?.ok_or_else(identity::denied)?;
    let (tx, rx) = mpsc::sync_channel(32);
    let link = channel.connect(
        framing::decode_inbound(&first)?,
        publisher,
        browser.clone(),
        tx,
    )?;
    let result = communicate(channel, &mut pipe, &link, rx, &host, &browser);
    channel.closed(&link);
    result
}

fn communicate(
    channel: &Arc<Channel>,
    pipe: &mut Pipe,
    link: &Link,
    rx: mpsc::Receiver<K2OutboundFrame>,
    host: &HeldProcess,
    browser: &HeldProcess,
) -> io::Result<()> {
    let mut seq = 0u64;
    loop {
        host.ensure_live()?;
        browser.ensure_live()?;
        for frame in rx.try_iter().take(16) {
            if !channel.link_current(link)
                && !matches!(
                    frame,
                    K2OutboundFrame::CdpClose { .. } | K2OutboundFrame::Unpaired
                )
            {
                continue;
            }
            pipe.set_deadline(Some(IO_TIMEOUT));
            seq = seq.wrapping_add(1);
            framing::send_outbound(pipe, &frame, &format!("{}.{}", link.id, seq))?;
        }
        if !channel.link_current(link) && !channel.awaits_receipt(link) {
            return Err(identity::denied());
        }
        pipe.set_deadline(None);
        if !pipe.bytes_available()? {
            thread::sleep(IDLE_POLL);
            continue;
        }
        pipe.set_deadline(Some(IO_TIMEOUT));
        let Some(body) = framing::read(pipe, framing::FROM_CHROME)? else {
            return Ok(());
        };
        channel.receive(link, framing::decode_inbound(&body)?)?;
    }
}
