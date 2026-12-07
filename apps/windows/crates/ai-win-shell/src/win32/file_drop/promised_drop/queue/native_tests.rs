use super::super::super::{DropContent, ImageFormat};
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{
    mem::ManuallyDrop,
    sync::{
        Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};
use windows::{
    Win32::{
        Foundation::{DV_E_FORMATETC, E_NOTIMPL, S_OK},
        System::{
            Com::{
                FORMATETC, IAdviseSink, IAgileObject, IAgileObject_Impl, IDataObject_Impl,
                IEnumFORMATETC, IEnumSTATDATA, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
            },
            DataExchange::RegisterClipboardFormatW,
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
            Ole::{OleInitialize, OleUninitialize},
        },
    },
    core::{BOOL, HRESULT, Ref, Result as ComResult, implement},
};

type Block = Arc<(Mutex<bool>, Condvar)>;

struct Release(Block);
impl Drop for Release {
    fn drop(&mut self) {
        *self.0.0.lock().unwrap() = true;
        self.0.1.notify_all();
    }
}

#[implement(IDataObject, IAgileObject)]
struct ImageProvider {
    format: u16,
    data: Vec<u8>,
    read_started: Arc<AtomicBool>,
    read_completed: Arc<AtomicBool>,
    stall: Option<Block>,
}

impl IAgileObject_Impl for ImageProvider_Impl {}

impl IDataObject_Impl for ImageProvider_Impl {
    fn QueryGetData(&self, format: *const FORMATETC) -> HRESULT {
        // SAFETY: The fixture receives an initialized format through the real IDataObject ABI.
        if unsafe { format.as_ref() }.is_some_and(|format| format.cfFormat == self.format) {
            S_OK
        } else {
            DV_E_FORMATETC
        }
    }

    fn GetData(&self, format: *const FORMATETC) -> ComResult<STGMEDIUM> {
        if self.QueryGetData(format) != S_OK {
            return Err(DV_E_FORMATETC.into());
        }
        self.read_started.store(true, Ordering::Release);
        if let Some(stall) = &self.stall {
            let owned = stall.0.lock().unwrap();
            let _release = stall.1.wait_while(owned, |finished| !*finished).unwrap();
        }
        // SAFETY: This fixture owns the movable allocation until returning it in STGMEDIUM.
        unsafe {
            let handle = GlobalAlloc(GMEM_MOVEABLE, self.data.len())?;
            let bytes = GlobalLock(handle).cast::<u8>();
            assert!(!bytes.is_null());
            bytes.copy_from_nonoverlapping(self.data.as_ptr(), self.data.len());
            let _ = GlobalUnlock(handle);
            self.read_completed.store(true, Ordering::Release);
            Ok(STGMEDIUM {
                tymed: TYMED_HGLOBAL.0 as u32,
                u: STGMEDIUM_0 { hGlobal: handle },
                pUnkForRelease: ManuallyDrop::new(None),
            })
        }
    }

    fn GetDataHere(&self, _: *const FORMATETC, _: *mut STGMEDIUM) -> ComResult<()> {
        Err(E_NOTIMPL.into())
    }
    fn GetCanonicalFormatEtc(&self, _: *const FORMATETC, _: *mut FORMATETC) -> HRESULT {
        E_NOTIMPL
    }
    fn SetData(&self, _: *const FORMATETC, _: *const STGMEDIUM, _: BOOL) -> ComResult<()> {
        Err(E_NOTIMPL.into())
    }
    fn EnumFormatEtc(&self, _: u32) -> ComResult<IEnumFORMATETC> {
        Err(E_NOTIMPL.into())
    }
    fn DAdvise(&self, _: *const FORMATETC, _: u32, _: Ref<IAdviseSink>) -> ComResult<u32> {
        Err(E_NOTIMPL.into())
    }
    fn DUnadvise(&self, _: u32) -> ComResult<()> {
        Err(E_NOTIMPL.into())
    }
    fn EnumDAdvise(&self) -> ComResult<IEnumSTATDATA> {
        Err(E_NOTIMPL.into())
    }
}

fn wait(mut condition: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(3);
    while !condition() {
        assert!(
            Instant::now() < until,
            "The synthetic OLE provider missed its test deadline"
        );
        thread::sleep(Duration::from_millis(3));
    }
}

#[test]
#[ignore = "requires native Windows OLE and a desktop window station"]
fn blocked_get_data_retires_and_a_new_document_delivers_its_own_image() {
    // SAFETY: Only this test thread initializes the STA and releases it after its queue drops.
    unsafe { OleInitialize(None) }.unwrap();
    struct Sta;
    impl Drop for Sta {
        fn drop(&mut self) {
            // SAFETY: Balance the fixture's successful OLE initialization on the same thread.
            unsafe { OleUninitialize() };
        }
    }
    let _sta = Sta;
    let document = Rc::new(Cell::new(4));
    let admitted = document.clone();
    let events = Rc::new(RefCell::new(Vec::new()));
    let delivery = events.clone();
    let queue = Queue::open(
        Rc::new(move |event| delivery.borrow_mut().push(event)),
        Rc::new(move |admission| {
            let document = match admission {
                DropAdmission::Offer { document, .. }
                | DropAdmission::Continue { document, .. } => document,
            };
            document == admitted.get()
        }),
    )
    .unwrap();
    // SAFETY: A fixed NUL-terminated format name is valid for registration.
    let format = unsafe { RegisterClipboardFormatW(w!("PNG")) } as u16;
    let data = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRlsAAAAASUVORK5CYII=").unwrap();
    let make = |read_started, read_completed, stall| -> IDataObject {
        ImageProvider {
            format,
            data: data.clone(),
            read_started,
            read_completed,
            stall,
        }
        .into()
    };
    let first_read = Arc::new(AtomicBool::new(false));
    let first_returned = Arc::new(AtomicBool::new(false));
    let blocked = Arc::new((Mutex::new(false), Condvar::new()));
    // The fixture deliberately leaves the provider stuck until after the second drop.
    let release = Release(blocked.clone());
    let first = make(first_read.clone(), first_returned.clone(), Some(blocked));
    let original = queue.admit(4).unwrap();
    let formats = Formats::register();
    assert!(queue.probe(original, &first, formats, format));
    wait(|| queue.ready(original));
    assert!(!first_read.load(Ordering::Acquire));
    assert!(queue.drop_offer(original));
    wait(|| first_read.load(Ordering::Acquire));
    queue.pending.borrow_mut().as_mut().unwrap().deadline = Instant::now();
    queue.tick();
    assert!(queue.pending.borrow().is_none());

    document.set(5);
    let second = make(
        Arc::new(AtomicBool::new(false)),
        Arc::new(AtomicBool::new(false)),
        None,
    );
    let latest = queue.admit(5).unwrap();
    assert!(queue.probe(latest, &second, formats, format));
    wait(|| queue.ready(latest));
    assert!(queue.drop_offer(latest));
    wait(|| {
        queue.tick();
        events.borrow().iter().any(|event| matches!(event,
            DropEvent::Drop { document: 5, drag, content: DropContent::Image { bytes, format: ImageFormat::Png } }
                if *drag == latest.drag && bytes == &data
        ))
    });
    assert!(!first_returned.load(Ordering::Acquire));
    drop(release);
    wait(|| first_returned.load(Ordering::Acquire));
    queue.tick();
    assert!(
        !events
            .borrow()
            .iter()
            .any(|event| matches!(event, DropEvent::Drop { document: 4, .. }))
    );
}
