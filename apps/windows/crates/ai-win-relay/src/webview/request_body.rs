use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest;
use windows::{
    Win32::{
        Foundation::E_POINTER,
        System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize, IStream},
    },
    core::AgileReference,
};

use crate::RelayState;

pub(crate) struct RequestBody(Option<AgileReference<IStream>>);

impl RequestBody {
    pub fn capture(request: &ICoreWebView2WebResourceRequest) -> Result<Self, u16> {
        // SAFETY: Capture on the STA. AgileReference marshals the stream to the worker.
        let stream = match unsafe { request.Content() } {
            Ok(stream) => Some(AgileReference::new(&stream).map_err(|_| 400u16)?),
            Err(error) if error.code() == E_POINTER => None,
            Err(_) => return Err(400),
        };
        Ok(Self(stream))
    }

    pub async fn read(self, relay: &RelayState, limit: usize) -> Result<Vec<u8>, u16> {
        let Some(reference) = self.0 else {
            return Ok(Vec::new());
        };
        relay
            .runtime
            .spawn_blocking(move || read_stream(reference, limit))
            .await
            .map_err(|_| 400u16)?
    }
}

struct Apartment;

impl Apartment {
    fn enter() -> Result<Self, u16> {
        // SAFETY: This worker holds the COM initialization until all local interfaces are dropped.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }.map_err(|_| 400u16)?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: Paired with successful CoInitializeEx on this thread.
        unsafe { CoUninitialize() };
    }
}

fn read_stream(reference: AgileReference<IStream>, limit: usize) -> Result<Vec<u8>, u16> {
    let _apartment = Apartment::enter()?;
    let stream = reference.resolve().map_err(|_| 400u16)?;
    let mut bytes = Vec::new();
    let mut buffer = vec![0u8; 64 * 1024];

    loop {
        let mut count = 0;
        let size = buffer.len();
        // SAFETY: Read has exclusive access to the allocated buffer and output count.
        unsafe {
            stream
                .Read(buffer.as_mut_ptr().cast(), size as u32, Some(&mut count))
                .ok()
        }
        .map_err(|_| 400u16)?;
        let count = count as usize;
        if count == 0 {
            return Ok(bytes);
        }
        if count > size {
            return Err(400);
        }
        if bytes.len().saturating_add(count) > limit {
            return Err(413);
        }
        bytes.extend_from_slice(&buffer[..count]);
    }
}
