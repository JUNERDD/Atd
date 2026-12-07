use crate::capabilities::shell_modules::RendererCall;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use webview2_com::{CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::*};
use windows::Win32::System::Com::{
    IStream, STREAM_SEEK_SET, StructuredStorage::CreateStreamOnHGlobal,
};

const MAX_PNG: usize = 2 * 1024 * 1024;

pub fn snapshot(
    web: &ICoreWebView2,
    reply: RendererCall,
    done: std::rc::Rc<std::cell::Cell<bool>>,
) {
    if !reply.is_active() {
        done.set(true);
        return;
    }
    let reply = std::rc::Rc::new(std::cell::RefCell::new(Some(reply)));
    // SAFETY: The stream is an owned HGLOBAL-backed COM object. WebView retains it until
    // completion, and this callback holds its own reference to read the resulting bytes.
    let result = unsafe {
        CreateStreamOnHGlobal(Default::default(), true).and_then(|stream| {
            let read = stream.clone();
            let finished = reply.clone();
            let completed = done.clone();
            let complete = CapturePreviewCompletedHandler::create(Box::new(move |status| {
                if let Some(finished) = finished.borrow_mut().take() {
                    finished.complete(
                        status
                            .map_err(|error| error.to_string())
                            .and_then(|()| read_png(&read)),
                    );
                }
                completed.set(true);
                Ok(())
            }));
            web.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &complete,
            )
        })
    };
    if let Err(error) = result
        && let Some(reply) = reply.borrow_mut().take()
    {
        reply.complete(Err(error.to_string()));
        done.set(true);
    }
}

fn read_png(stream: &IStream) -> Result<serde_json::Value, String> {
    // SAFETY: The completion callback owns the stream and reads into bounded writable slices.
    unsafe { stream.Seek(0, STREAM_SEEK_SET, None) }.map_err(|error| error.to_string())?;
    let mut data = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        let mut copied = 0;
        // SAFETY: The buffer covers the supplied byte length.
        unsafe {
            stream.Read(
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                Some(&mut copied),
            )
        }
        .ok()
        .map_err(|error| error.to_string())?;
        if copied as usize > buffer.len() || data.len() + copied as usize > MAX_PNG {
            return Err("Widget preview exceeded its PNG size limit.".into());
        }
        if copied == 0 {
            break;
        }
        data.extend_from_slice(&buffer[..copied as usize]);
    }
    if data.len() < 33 || !data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("WebView2 did not return a widget PNG.".into());
    }
    Ok(json!({ "pngBase64": STANDARD.encode(data) }))
}
