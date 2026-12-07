use super::*;
use crate::app::platform::Apartment;
use std::{
    cell::{Cell, RefCell},
    io::Write,
    mem::ManuallyDrop,
    rc::Rc,
};
use windows::{
    Win32::{
        Foundation::{
            DV_E_FORMATETC, DV_E_LINDEX, DV_E_TYMED, E_ACCESSDENIED, E_NOTIMPL, HGLOBAL, POINTL,
            S_OK,
        },
        System::{
            Com::{
                FORMATETC, IAdviseSink, IDataObject_Impl, IEnumFORMATETC, IEnumSTATDATA, STGMEDIUM,
                STGMEDIUM_0, StructuredStorage::CreateStreamOnHGlobal, TYMED, TYMED_HGLOBAL,
                TYMED_ISTREAM,
            },
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
            Ole::{DROPEFFECT_COPY, DROPEFFECT_NONE, IDropTarget},
            SystemServices::MODIFIERKEYS_FLAGS,
        },
    },
    core::{BOOL, HRESULT, Ref, Result as ComResult, implement},
};

#[test]
fn descriptors_reject_traversal_devices_ads_and_truncation() {
    let descriptors = encode_descriptors(&[
        descriptor("资料.txt", Some(3)),
        descriptor("..\\outside.txt", None),
        descriptor("notes.txt:payload.exe", None),
        descriptor("COM¹.txt", None),
        descriptor("payload.exe\u{202e}.txt", None),
        FILEDESCRIPTORW {
            dwFlags: FD_ATTRIBUTES.0 as u32,
            dwFileAttributes: FILE_ATTRIBUTE_DIRECTORY.0,
            ..descriptor("folder", None)
        },
        FILEDESCRIPTORW {
            cFileName: [65; 260],
            ..Default::default()
        },
    ]);
    assert!(parse_descriptors(&descriptors[..descriptors.len() - 1]).is_none());
    assert!(parse_descriptors(&u32::MAX.to_le_bytes()).is_none());
    let files = parse_descriptors(&descriptors).unwrap();
    assert_eq!(files[0].name.as_deref(), Some("资料.txt"));
    assert_eq!(files[0].size, Some(3));
    assert!(files[1..5].iter().all(|file| file.name.is_none()));
    assert!(files[5].special);
    assert!(files[6].name.is_none());
}

#[test]
fn refuses_synchronous_providers_and_validates_worker_side_contents() {
    use super::super::{DropEvent, DropTarget};
    let _apartment = Apartment::open().unwrap();
    let formats = Formats::register();
    let requests = Rc::new(RefCell::new(Vec::new()));
    let data: IDataObject = Fixture {
        formats,
        descriptors: encode_descriptors(&[
            descriptor("same.txt", Some(3)),
            descriptor("same.txt", Some(3)),
            descriptor("provider-error.txt", Some(2)),
            descriptor("short.txt", Some(6)),
        ]),
        requests: requests.clone(),
    }
    .into();
    let events = Rc::new(RefCell::new(Vec::new()));
    let observe = events.clone();
    let document = Rc::new(Cell::new(Some(1)));
    let live_document = {
        let document = document.clone();
        Rc::new(move || document.get())
    };
    let target: IDropTarget = DropTarget {
        notify: Rc::new(move |event| observe.borrow_mut().push(event)),
        document: live_document.clone(),
        allowed: Cell::new(None),
        serial: Cell::new(0),
        png: 0,
        virtual_drop: queue::Queue::open(Rc::new(|_| {}), live_document),
        promised: formats,
    }
    .into();
    assert_ne!(formats.descriptors, 0);
    assert_ne!(formats.contents, 0);
    // SAFETY: The fixture COM interfaces and HWND live on this test STA; arguments are writable.
    unsafe {
        let mut effect = DROPEFFECT_COPY;
        target
            .DragEnter(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_COPY);
        assert!(requests.borrow().is_empty());
        target.DragLeave().unwrap();
        target
            .Drop(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_NONE);
        assert!(requests.borrow().is_empty());
        effect = DROPEFFECT_COPY;
        target
            .DragEnter(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
            .unwrap();
        target
            .Drop(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_NONE);
    }
    // SAFETY: Reuse the initialized synthetic OLE target and its owned provider for a drag
    // that loses its original document before Drop.
    unsafe {
        let mut effect = DROPEFFECT_COPY;
        target
            .DragEnter(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_COPY);
        let drag = match events.borrow().last().unwrap() {
            DropEvent::Over {
                document: 1,
                drag,
                files: 0,
                attachable: 0,
            } => *drag,
            observed => panic!("Unexpected virtual drag event {observed:?}"),
        };
        document.set(Some(2));
        target
            .Drop(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_NONE);
        assert!(
            matches!(events.borrow().last(), Some(DropEvent::Leave { document: 1, drag: old }) if *old == drag)
        );
    }
    // This synchronous-only fixture must be declined by the production target. Exercise the
    // worker-side descriptor and stream handling separately on this fixture's own COM apartment.
    assert!(requests.borrow().is_empty());
    assert!(matches!(
        events.borrow().last(),
        Some(DropEvent::Leave { .. })
    ));
    let batch = formats.receive(&data, || true);
    let staging = batch._staging.as_ref().unwrap().path().to_owned();
    assert_eq!(batch.paths.len(), 2);
    assert_ne!(batch.paths[0], batch.paths[1]);
    assert!(
        batch
            .paths
            .iter()
            .all(|path| path.file_name().unwrap() == "same.txt")
    );
    assert_eq!(fs::read(&batch.paths[0]).unwrap(), b"one");
    assert_eq!(fs::read(&batch.paths[1]).unwrap(), b"two");
    assert_eq!(
        (batch.failures[0].name.as_str(), batch.failures[0].reason),
        ("provider-error.txt", "denied")
    );
    assert_eq!(
        (batch.failures[1].name.as_str(), batch.failures[1].reason),
        ("short.txt", "unreadable")
    );
    assert!(!staging.join("3/short.txt").exists());
    assert_eq!(
        *requests.borrow(),
        [
            (0, TYMED_ISTREAM),
            (1, TYMED_ISTREAM),
            (1, TYMED_HGLOBAL),
            (2, TYMED_ISTREAM),
            (3, TYMED_ISTREAM)
        ]
    );
    drop(batch);
    assert!(!staging.exists());
}

#[test]
fn cancellation_removes_completed_items_without_reading_the_next_source() {
    let live = Cell::new(true);
    let descriptors = parse_descriptors(&encode_descriptors(&[
        descriptor("finished.txt", Some(1)),
        descriptor("remaining.txt", None),
    ]))
    .unwrap();
    let batch = stage(descriptors, &|| live.get(), |index, file, _, _| {
        assert_eq!(index, 0);
        file.write_all(b"a").unwrap();
        live.set(false);
        Ok(1)
    });
    assert!(batch.paths.is_empty());
    assert!(batch._staging.is_none());
    assert_eq!(batch.failures.len(), 2);
}

fn descriptor(name: &str, size: Option<u32>) -> FILEDESCRIPTORW {
    let mut units = [0; 260];
    for (slot, unit) in units.iter_mut().zip(name.encode_utf16()) {
        *slot = unit;
    }
    FILEDESCRIPTORW {
        dwFlags: if size.is_some() {
            FD_FILESIZE.0 as u32
        } else {
            0
        },
        nFileSizeLow: size.unwrap_or_default(),
        cFileName: units,
        ..Default::default()
    }
}

fn encode_descriptors(items: &[FILEDESCRIPTORW]) -> Vec<u8> {
    let mut bytes = (items.len() as u32).to_le_bytes().to_vec();
    // SAFETY: The packed array contains no padding or uninitialized memory.
    bytes.extend_from_slice(unsafe {
        std::slice::from_raw_parts(items.as_ptr().cast::<u8>(), std::mem::size_of_val(items))
    });
    bytes
}

#[implement(IDataObject)]
struct Fixture {
    formats: Formats,
    descriptors: Vec<u8>,
    requests: Rc<RefCell<Vec<(i32, TYMED)>>>,
}

impl IDataObject_Impl for Fixture_Impl {
    fn GetData(&self, format: *const FORMATETC) -> ComResult<STGMEDIUM> {
        // SAFETY: The test's consumer supplies an initialized FORMATETC for the call.
        let format = unsafe { format.as_ref() }.ok_or(DV_E_FORMATETC)?;
        if format.cfFormat == self.formats.descriptors && format.lindex == -1 {
            return global(&self.descriptors);
        }
        if format.cfFormat != self.formats.contents {
            return Err(DV_E_FORMATETC.into());
        }
        let kind = TYMED(format.tymed as i32);
        self.requests.borrow_mut().push((format.lindex, kind));
        match (format.lindex, kind) {
            (0, TYMED_ISTREAM) => stream(b"one"),
            (1, TYMED_HGLOBAL) => global(b"two"),
            (1, _) => Err(DV_E_TYMED.into()),
            (2, _) => Err(E_ACCESSDENIED.into()),
            (3, TYMED_ISTREAM) => stream(b"short"),
            _ => Err(DV_E_LINDEX.into()),
        }
    }

    fn QueryGetData(&self, format: *const FORMATETC) -> HRESULT {
        // SAFETY: The test's consumer supplies an initialized FORMATETC for the call.
        if unsafe { format.as_ref() }.is_some_and(|f| f.cfFormat == self.formats.descriptors) {
            S_OK
        } else {
            DV_E_FORMATETC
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

fn global(bytes: &[u8]) -> ComResult<STGMEDIUM> {
    // SAFETY: Allocating and locking the fixture's HGLOBAL provides writable storage. The
    // consumer receives ownership through the returned storage medium.
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len())?;
        let pointer = GlobalLock(handle).cast::<u8>();
        assert!(!pointer.is_null());
        pointer.copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
        let _ = GlobalUnlock(handle);
        Ok(STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: handle },
            pUnkForRelease: ManuallyDrop::new(None),
        })
    }
}

fn stream(bytes: &[u8]) -> ComResult<STGMEDIUM> {
    // SAFETY: COM owns the new HGLOBAL stream and the source pointer is readable for Write.
    // Writing leaves the cursor at the end to exercise the receiver's rewind.
    unsafe {
        let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
        stream
            .Write(bytes.as_ptr().cast(), bytes.len() as u32, None)
            .ok()?;
        Ok(STGMEDIUM {
            tymed: TYMED_ISTREAM.0 as u32,
            u: STGMEDIUM_0 {
                pstm: ManuallyDrop::new(Some(stream)),
            },
            pUnkForRelease: ManuallyDrop::new(None),
        })
    }
}
