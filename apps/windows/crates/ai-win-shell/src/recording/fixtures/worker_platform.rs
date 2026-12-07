use std::{
    cell::RefCell,
    ops::Deref,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::AtomicU8,
        mpsc::{Receiver, Sender},
    },
};

pub enum Event {
    Video {
        source: u8,
        pts: i64,
        duration: i64,
    },
    Audio {
        pts: i64,
        duration: i64,
        markers: [bool; 2],
    },
}

pub struct Media {
    pub events: Sender<Event>,
    pub first_gate: Mutex<Option<Receiver<()>>>,
    pub sources: AtomicU8,
}

thread_local! {
    static MEDIA: RefCell<Option<Arc<Media>>> = const { RefCell::new(None) };
}

pub fn attach_media(media: Arc<Media>) {
    MEDIA.replace(Some(media));
}

pub fn media() -> Arc<Media> {
    MEDIA.with_borrow(|current| current.as_ref().unwrap().clone())
}

pub mod graphics {
    pub mod capture {
        pub struct GraphicsCaptureItem(pub std::sync::Arc<super::super::Media>);
    }
    pub use capture as Capture;
}
pub use graphics as Graphics;

pub mod win32 {
    pub mod system {
        pub mod com {
            pub const COINIT_MULTITHREADED: u32 = 0;
            pub struct HResult;
            impl HResult {
                pub fn ok(self) -> Result<(), ()> {
                    Ok(())
                }
            }
            pub unsafe fn initialize(_: Option<*const ()>, _: u32) -> HResult {
                HResult
            }
            pub unsafe fn uninitialize() {}
            pub use initialize as CoInitializeEx;
            pub use uninitialize as CoUninitialize;
        }
        pub mod winrt {
            pub const RO_INIT_MULTITHREADED: u32 = 0;
            pub unsafe fn initialize(_: u32) -> Result<(), ()> {
                Ok(())
            }
            pub unsafe fn uninitialize() {}
            pub use initialize as RoInitialize;
            pub use uninitialize as RoUninitialize;
        }
        pub use com as Com;
        pub use winrt as WinRT;
    }
    pub use system as System;
}
pub use win32 as Win32;

pub mod core {
    pub type Result<T> = std::result::Result<T, ()>;
}

pub struct Device;
impl Device {
    pub fn new() -> Result<Self, ()> {
        Ok(Self)
    }
}

pub struct Builder;
impl Builder {
    pub fn new() -> Self {
        Self
    }
    pub fn prefix(&mut self, _: &str) -> &mut Self {
        self
    }
    pub fn suffix(&mut self, _: &str) -> &mut Self {
        self
    }
    pub fn tempfile(&self) -> Result<Named, ()> {
        Ok(Named)
    }
}

pub struct Named;
impl Named {
    pub fn into_temp_path(self) -> TempPath {
        TempPath
    }
}

pub struct TempPath;
impl Deref for TempPath {
    type Target = Path;

    fn deref(&self) -> &Path {
        Path::new("synthetic-recording.mp4")
    }
}
