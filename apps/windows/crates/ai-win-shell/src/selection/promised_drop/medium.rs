use windows::{
    Win32::{
        Foundation::{DV_E_FORMATETC, HGLOBAL},
        System::{
            Com::{
                DVASPECT_CONTENT, FORMATETC, IDataObject, IStream, STGMEDIUM, TYMED, TYMED_HGLOBAL,
                TYMED_ISTREAM,
            },
            Memory::{GlobalLock, GlobalSize, GlobalUnlock},
            Ole::ReleaseStgMedium,
        },
    },
    core::Result,
};

pub(super) struct Medium(STGMEDIUM);

impl Medium {
    pub(super) fn get(data: &IDataObject, format: u16) -> Option<Self> {
        Self::get_indexed(data, format, -1, TYMED_HGLOBAL).ok()
    }

    pub(super) fn get_indexed(
        data: &IDataObject,
        format: u16,
        index: i32,
        kind: TYMED,
    ) -> Result<Self> {
        if format == 0 {
            return Err(DV_E_FORMATETC.into());
        }
        // SAFETY: OLE reads the initialized format and transfers a releasable medium on success.
        unsafe { data.GetData(&format_etc(format, index, kind)) }.map(Self)
    }

    pub(super) fn global(&self) -> Option<HGLOBAL> {
        if self.0.tymed != TYMED_HGLOBAL.0 as u32 {
            return None;
        }
        // SAFETY: The union member matches the checked discriminant.
        let global = unsafe { self.0.u.hGlobal };
        (!global.is_invalid()).then_some(global)
    }

    pub(super) fn stream(&self) -> Option<&IStream> {
        if self.0.tymed != TYMED_ISTREAM.0 as u32 {
            return None;
        }
        // SAFETY: The discriminant selects pstm. ReleaseStgMedium owns the reference;
        // this borrow cannot outlive the owning Medium.
        unsafe { self.0.u.pstm.as_ref() }
    }

    pub(super) fn global_size(&self) -> Option<usize> {
        let global = self.global()?;
        // SAFETY: The HGLOBAL stays owned by the medium through this query.
        Some(unsafe { GlobalSize(global) })
    }

    pub(super) fn with_global<T>(&self, limit: usize, read: impl FnOnce(&[u8]) -> T) -> Option<T> {
        let global = self.global()?;
        let size = self.global_size()?;
        if size == 0 || size > limit {
            return None;
        }
        // SAFETY: Lock leases this medium's HGLOBAL; size bounds every read of this buffer.
        let memory = unsafe { GlobalLock(global) };
        if memory.is_null() {
            return None;
        }
        let _lock = GlobalLease(global);
        // SAFETY: The slice is valid for the callback and cannot escape it.
        Some(read(unsafe {
            std::slice::from_raw_parts(memory.cast::<u8>(), size)
        }))
    }
}

struct GlobalLease(HGLOBAL);

impl Drop for GlobalLease {
    fn drop(&mut self) {
        // SAFETY: This guard exists only after GlobalLock successfully acquired the handle.
        let _ = unsafe { GlobalUnlock(self.0) };
    }
}

impl Drop for Medium {
    fn drop(&mut self) {
        // SAFETY: This value owns the storage medium returned by OLE and releases it exactly once.
        unsafe { ReleaseStgMedium(&mut self.0) };
    }
}

pub(super) fn format_etc(format: u16, index: i32, kind: TYMED) -> FORMATETC {
    FORMATETC {
        cfFormat: format,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: index,
        tymed: kind.0 as u32,
    }
}
