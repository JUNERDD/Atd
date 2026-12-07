//! Windows watches each admitted root with an overlapped directory notification request.

use std::io;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{self, Sender, SyncSender, TrySendError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::Threading::{
    SetEvent, WaitForMultipleObjects, WaitForSingleObject,
};

use crate::Error;
use crate::watch::{RawEvent, flags};
use crate::watch_windows_parse::{self, Format};
use crate::watch_windows_request::{DirectoryId, Request, event, open_directory};

const ROOT_CHECK: Duration = Duration::from_secs(1);
const RETRY: Duration = Duration::from_secs(1);
const POLL_UNSUPPORTED: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub(crate) struct EventStream {
    stop: Arc<OwnedHandle>,
    threads: Vec<JoinHandle<()>>,
    // Keep the follower waiting until close when scope excluded all roots.
    _empty: Option<SyncSender<Vec<RawEvent>>>,
}

impl EventStream {
    pub fn start(paths: &[PathBuf], sender: SyncSender<Vec<RawEvent>>) -> Result<Self, Error> {
        let mut stream = Self {
            stop: Arc::new(event()?),
            threads: Vec::with_capacity(paths.len()),
            _empty: paths.is_empty().then(|| sender.clone()),
        };
        let mut ready = Vec::with_capacity(paths.len());
        for path in paths {
            let path = path.clone();
            let sender = sender.clone();
            let stop = Arc::clone(&stream.stop);
            let (when_ready, receive) = mpsc::channel();
            stream.threads.push(
                thread::Builder::new()
                    .name("file-index-events".into())
                    .spawn(move || watch(&path, &stop, &sender, when_ready))?,
            );
            ready.push(receive);
        }
        for receive in ready {
            receive
                .recv()
                .map_err(|_| Error::Watch("Windows watcher stopped before startup".into()))?;
        }
        Ok(stream)
    }
}

impl Drop for EventStream {
    fn drop(&mut self) {
        // SAFETY: the owned, unnamed stop event remains live until all waiters leave.
        unsafe { SetEvent(self.stop.as_raw_handle()) };
        for thread in self.threads.drain(..) {
            let _ = thread.join();
        }
    }
}

struct Connection<'a> {
    root: &'a Path,
    sender: &'a SyncSender<Vec<RawEvent>>,
    ready: Option<Sender<()>>,
    disconnected: bool,
    needs_rescan: bool,
}

impl Connection<'_> {
    fn signal_ready(&mut self) -> bool {
        self.ready.take().is_some_and(|ready| {
            let _ = ready.send(());
            true
        })
    }

    fn deliver(&mut self, batch: Option<Vec<RawEvent>>) -> bool {
        let events = match batch {
            Some(events) if !self.needs_rescan => events,
            _ => vec![RawEvent {
                path: self.root.to_path_buf(),
                flags: flags::MUST_SCAN_SUB_DIRS | flags::ITEM_IS_DIR,
                id: 0,
            }],
        };
        self.needs_rescan = match self.sender.try_send(events) {
            Ok(()) => false,
            Err(TrySendError::Full(_)) => true,
            Err(TrySendError::Disconnected(_)) => return false,
        };
        true
    }

    fn flush_rescan(&mut self) -> bool {
        !self.needs_rescan || self.deliver(None)
    }
}

fn watch(root: &Path, stop: &OwnedHandle, sender: &SyncSender<Vec<RawEvent>>, ready: Sender<()>) {
    let mut connection = Connection {
        root,
        sender,
        ready: Some(ready),
        disconnected: false,
        needs_rescan: false,
    };
    loop {
        if wait_for_stop(stop, Duration::ZERO) || !connection.flush_rescan() {
            return;
        }
        let mut result = watch_directory(stop, &mut connection, Format::Extended);
        if matches!(&result, Err(error) if unsupported(error)) {
            // The extended format is NTFS-only. The basic records from other file systems
            // omit entry types, so the planner reconciles those changes by path.
            connection.disconnected |= connection.ready.is_none();
            result = watch_directory(stop, &mut connection, Format::Basic);
        }
        let Err(error) = result else { return };
        let first_failure = connection.signal_ready();
        let poll = unsupported(&error);
        if (!connection.disconnected || poll) && !first_failure && !connection.deliver(None) {
            return;
        }
        connection.disconnected = true;
        if wait_for_stop(stop, if poll { POLL_UNSUPPORTED } else { RETRY }) {
            return;
        }
    }
}

fn watch_directory(
    stop: &OwnedHandle,
    connection: &mut Connection<'_>,
    format: Format,
) -> io::Result<()> {
    let (directory, id) = open_directory(connection.root)?;
    let mut request = Request::new(directory, format)?;
    request.submit()?;
    connection.signal_ready();
    // A walk after rearming covers all changes while the root was unreachable.
    if std::mem::take(&mut connection.disconnected) && !connection.deliver(None) {
        return Ok(());
    }

    let mut check_at = Instant::now() + ROOT_CHECK;
    loop {
        if Instant::now() >= check_at {
            if !connection.flush_rescan() {
                return Ok(());
            }
            check_root(connection.root, &id)?;
            check_at = Instant::now() + ROOT_CHECK;
        }
        let handles = [stop.as_raw_handle(), request.completion.as_raw_handle()];
        let remaining = check_at.saturating_duration_since(Instant::now());
        // SAFETY: the array contains two live, owned event handles for the duration of the wait.
        let waited = unsafe {
            WaitForMultipleObjects(
                handles.len() as u32,
                handles.as_ptr(),
                0,
                milliseconds(remaining),
            )
        };
        if waited == WAIT_OBJECT_0 {
            return Ok(());
        }
        if waited == WAIT_TIMEOUT {
            continue;
        }
        if waited != WAIT_OBJECT_0 + 1 {
            return Err(io::Error::last_os_error());
        }
        let batch = watch_windows_parse::parse(format, connection.root, request.received()?);
        // Finish parsing before reusing the buffer. The kernel keeps recording between requests.
        request.submit()?;
        if !connection.deliver(batch) {
            return Ok(());
        }
    }
}

fn check_root(root: &Path, watched: &DirectoryId) -> io::Result<()> {
    // A directory read watches its handle, so a move/replacement of the root itself need
    // not complete the request. Compare the directory now at the configured path.
    if &open_directory(root)?.1 != watched {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "watched root was replaced",
        ));
    }
    Ok(())
}

fn unsupported(error: &io::Error) -> bool {
    error
        .raw_os_error()
        .is_some_and(|code| matches!(code as u32, ERROR_INVALID_FUNCTION | ERROR_NOT_SUPPORTED))
}

fn wait_for_stop(stop: &OwnedHandle, timeout: Duration) -> bool {
    // SAFETY: the owned stop event is live for the duration of the wait.
    let waited = unsafe { WaitForSingleObject(stop.as_raw_handle(), milliseconds(timeout)) };
    waited != WAIT_TIMEOUT
}

fn milliseconds(timeout: Duration) -> u32 {
    // Round up so a sub-millisecond remainder cannot busy-spin.
    timeout.as_nanos().div_ceil(1_000_000) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_channel_keeps_the_root_rescan_until_the_follower_catches_up() {
        let root = Path::new(r"C:\Home");
        let (sender, receiver) = mpsc::sync_channel(1);
        let mut connection = Connection {
            root,
            sender: &sender,
            ready: None,
            disconnected: false,
            needs_rescan: false,
        };
        let event = RawEvent {
            path: root.join("cached.md"),
            flags: flags::ITEM_REMOVED,
            id: 0,
        };
        assert!(connection.deliver(Some(vec![event.clone()])));
        assert!(connection.deliver(Some(vec![event.clone()])));
        assert!(connection.flush_rescan());
        assert_eq!(receiver.try_recv().unwrap(), [event]);
        assert!(connection.flush_rescan());
        let rescan = receiver.try_recv().unwrap();
        assert_eq!(rescan.len(), 1);
        assert_eq!(rescan[0].path, root);
        assert_ne!(rescan[0].flags & flags::MUST_SCAN_SUB_DIRS, 0);
    }
}
