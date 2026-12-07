use std::{ffi::c_void, sync::Mutex};

use tokio::{io::AsyncReadExt, sync::mpsc, task::AbortHandle};
use windows::{
    Win32::{
        Foundation::{
            E_POINTER, S_FALSE, S_OK, STG_E_ACCESSDENIED, STG_E_INVALIDFUNCTION, STG_E_READFAULT,
        },
        System::Com::{
            IAgileObject, IAgileObject_Impl, ISequentialStream_Impl, IStream, IStream_Impl,
            LOCKTYPE, STATFLAG, STATSTG, STGC, STGM_READ, STGTY_STREAM, STREAM_SEEK,
            STREAM_SEEK_CUR, STREAM_SEEK_SET,
        },
    },
    core::{Error, HRESULT, Ref, Result},
};
use windows_core::implement;

use crate::{Endpoint, RelayState, response::Body};

const CHUNK_BYTES: usize = 64 * 1024;
const BUFFERED_CHUNKS: usize = 4;
type Chunk = std::result::Result<Vec<u8>, ()>;

pub(crate) fn create(
    relay: &RelayState,
    body: Body,
    length: Option<u64>,
    endpoint: Option<Endpoint>,
) -> Option<IStream> {
    if matches!(body, Body::Empty) {
        return None;
    }

    let (send, receive) = mpsc::channel(BUFFERED_CHUNKS);
    let mut endpoints = relay.endpoints();
    let task = relay.runtime.spawn(async move {
        if let Some(endpoint) = endpoint {
            if endpoints.borrow_and_update().endpoint.as_ref() != Some(&endpoint) {
                let _ = send.send(Err(())).await;
                return;
            }
            tokio::select! {
                _ = endpoints.changed() => { let _ = send.send(Err(())).await; }
                _ = produce(body, &send) => {}
            }
        } else {
            produce(body, &send).await;
        }
    });

    Some(
        StreamBody {
            stream: Mutex::new(Reader {
                receive,
                bytes: Vec::new(),
                position: 0,
                total: 0,
            }),
            length,
            producer: task.abort_handle(),
        }
        .into(),
    )
}

async fn produce(body: Body, send: &mpsc::Sender<Chunk>) {
    match body {
        Body::Empty => {}
        Body::Bytes(bytes) => {
            let _ = send.send(Ok(bytes)).await;
        }
        Body::File(mut file) => loop {
            let mut buffer = vec![0; CHUNK_BYTES];
            match file.read(&mut buffer).await {
                Ok(0) => break,
                Ok(count) => {
                    buffer.truncate(count);
                    if send.send(Ok(buffer)).await.is_err() {
                        break;
                    }
                }
                Err(_) => {
                    let _ = send.send(Err(())).await;
                    break;
                }
            }
        },
        Body::Upstream(mut response) => {
            loop {
                // Dropping the stream closes the receiver and aborts this producer, including
                // while reqwest waits for an idle event stream's next chunk.
                match response.chunk().await {
                    Ok(Some(bytes)) => {
                        for chunk in bytes.chunks(CHUNK_BYTES) {
                            if send.send(Ok(chunk.to_vec())).await.is_err() {
                                return;
                            }
                        }
                    }
                    Ok(None) => break,
                    Err(_) => {
                        let _ = send.send(Err(())).await;
                        break;
                    }
                }
            }
        }
    }
}

struct Reader {
    receive: mpsc::Receiver<Chunk>,
    bytes: Vec<u8>,
    position: usize,
    total: u64,
}

/// WebView2 consumes the IStream on a background thread. Only the reader and producer are
/// shared between apartments, and Read serializes access around the bounded handoff.
#[implement(IStream, IAgileObject)]
struct StreamBody {
    stream: Mutex<Reader>,
    length: Option<u64>,
    producer: AbortHandle,
}

impl Drop for StreamBody {
    fn drop(&mut self) {
        self.producer.abort();
    }
}

impl IAgileObject_Impl for StreamBody_Impl {}

impl ISequentialStream_Impl for StreamBody_Impl {
    fn Read(&self, destination: *mut c_void, size: u32, read: *mut u32) -> HRESULT {
        // SAFETY: COM passes an optional valid out pointer, and a writable destination of size
        // bytes. No pointer escapes this call.
        unsafe {
            if !read.is_null() {
                read.write(0);
            }
        }
        if size == 0 {
            return S_OK;
        }
        if destination.is_null() {
            return E_POINTER;
        }
        let Ok(mut reader) = self.stream.lock() else {
            return STG_E_READFAULT;
        };
        while reader.position == reader.bytes.len() {
            match reader.receive.blocking_recv() {
                Some(Ok(bytes)) => {
                    reader.bytes = bytes;
                    reader.position = 0;
                }
                Some(Err(())) => return STG_E_READFAULT,
                None => return S_FALSE,
            }
        }
        let count = (size as usize).min(reader.bytes.len() - reader.position);
        let bytes = &reader.bytes[reader.position..reader.position + count];
        // SAFETY: count <= destination size; each source is a separate Rust allocation.
        unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), destination.cast(), count);
            if !read.is_null() {
                read.write(count as u32);
            }
        }
        reader.position += count;
        reader.total += count as u64;
        // WebView2 reads again on S_OK. Returning a partial chunk immediately delivers SSE
        // records without waiting for another upstream event to fill its buffer.
        S_OK
    }

    fn Write(&self, _: *const c_void, _: u32, _: *mut u32) -> HRESULT {
        STG_E_ACCESSDENIED
    }
}

impl IStream_Impl for StreamBody_Impl {
    fn Seek(&self, offset: i64, origin: STREAM_SEEK, position: *mut u64) -> Result<()> {
        let total = self
            .stream
            .lock()
            .map_err(|_| Error::from(STG_E_READFAULT))?
            .total;
        if offset != 0 || (origin != STREAM_SEEK_CUR && !(origin == STREAM_SEEK_SET && total == 0))
        {
            return Err(Error::from(STG_E_INVALIDFUNCTION));
        }
        // SAFETY: COM callers may supply a valid out pointer to receive the current position.
        unsafe {
            if !position.is_null() {
                position.write(total);
            }
        }
        Ok(())
    }

    fn SetSize(&self, _: u64) -> Result<()> {
        Err(Error::from(STG_E_ACCESSDENIED))
    }
    fn CopyTo(&self, _: Ref<'_, IStream>, _: u64, _: *mut u64, _: *mut u64) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }
    fn Commit(&self, _: &STGC) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }
    fn Revert(&self) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }
    fn LockRegion(&self, _: u64, _: u64, _: &LOCKTYPE) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }
    fn UnlockRegion(&self, _: u64, _: u64, _: u32) -> Result<()> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }

    fn Stat(&self, stat: *mut STATSTG, _: &STATFLAG) -> Result<()> {
        if stat.is_null() {
            return Err(Error::from(E_POINTER));
        }
        let result = STATSTG {
            r#type: STGTY_STREAM.0 as u32,
            cbSize: self.length.unwrap_or(0),
            grfMode: STGM_READ,
            ..STATSTG::default()
        };
        // SAFETY: COM passes an out pointer for the populated stream metadata.
        unsafe { stat.write(result) };
        Ok(())
    }

    fn Clone(&self) -> Result<IStream> {
        Err(Error::from(STG_E_INVALIDFUNCTION))
    }
}
