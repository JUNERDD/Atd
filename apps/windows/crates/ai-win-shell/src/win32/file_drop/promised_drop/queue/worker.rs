use super::super::super::{
    DropContent, Formats, hdrop_count, offer_counts, offered_format, read_data,
};
use super::budget::Budget;
use std::{
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, SyncSender},
    },
    thread,
};
use windows::{
    Win32::{
        Foundation::{E_ABORT, E_FAIL, S_OK},
        System::{
            Com::{
                COINIT_MULTITHREADED, CoCancelCall, CoDisableCallCancellation,
                CoEnableCallCancellation, CoInitializeEx, CoUninitialize, IDataObject,
            },
            DataExchange::GetClipboardSequenceNumber,
            Ole::{
                CF_HDROP, DROPEFFECT_COPY, DROPEFFECT_NONE, OleGetClipboard, OleInitialize,
                OleUninitialize,
            },
            Threading::GetCurrentThreadId,
            WinRT::{AGILEREFERENCE_DELAYEDMARSHAL, IAgileReference, RoGetAgileReference},
        },
        UI::Shell::IDataObjectAsyncCapability,
    },
    core::Interface,
};

static WORKERS: LazyLock<Budget> = LazyLock::new(Budget::default);

#[derive(Default)]
pub(super) struct Cancel {
    stopped: AtomicBool,
    thread: Mutex<Option<u32>>,
}

impl Cancel {
    pub(super) fn active(&self) -> bool {
        !self.stopped.load(Ordering::Acquire)
    }

    pub(super) fn stop(&self) {
        if !self.stopped.swap(true, Ordering::AcqRel)
            && let Ok(binding) = self.thread.lock()
            && let Some(thread) = *binding
        {
            // SAFETY: This worker owns its thread ID until its marker is released. Zero is a
            // nonwaiting COM cancellation request. Some proxies can still ignore cancellation.
            let _ = unsafe { CoCancelCall(thread, 0) };
        }
    }
}

pub(super) enum Signal {
    Offer {
        files: u32,
        attachable: u32,
        virtual_file: bool,
    },
    Complete(DropContent),
}

pub(super) enum Source {
    Drag(DeferredData),
    Paste(usize),
}

impl Source {
    pub(super) fn drag(data: &IDataObject) -> windows::core::Result<Self> {
        // SAFETY: The data object belongs to this originating apartment. Delaying marshaling
        // leaves resolution and the provider's format and content calls to the bounded worker.
        let reference =
            unsafe { RoGetAgileReference(AGILEREFERENCE_DELAYEDMARSHAL, &IDataObject::IID, data) }?;
        Ok(Self::Drag(DeferredData(reference)))
    }
}

pub(super) struct DeferredData(IAgileReference);

// SAFETY: RoGetAgileReference returns a system-owned apartment-agile reference. The resolved
// IDataObject itself remains on the COM-initialized worker that requested it.
unsafe impl Send for DeferredData {}

pub(super) fn start(
    source: Source,
    formats: Formats,
    png: u16,
    cancel: Arc<Cancel>,
    commands: Receiver<Option<SyncSender<()>>>,
    output: SyncSender<Signal>,
) -> bool {
    let Some(permit) = WORKERS.claim() else {
        return false;
    };
    thread::Builder::new()
        .name("windows-file-drop".into())
        .spawn(move || {
            let _permit = permit;
            let paste = matches!(source, Source::Paste(_));
            let Some(_apartment) = Apartment::enter(paste) else {
                return;
            };
            let Ok(mut binding) = cancel.thread.lock() else {
                return;
            };
            // SAFETY: The worker holds the binding lock while publishing its own live thread ID.
            *binding = Some(unsafe { GetCurrentThreadId() });
            drop(binding);
            let _marker = ThreadMarker(&cancel);
            let content = match source {
                Source::Drag(reference) => {
                    copy_drag(reference, formats, png, &cancel, commands, &output)
                }
                Source::Paste(sequence) => copy_paste(sequence, png, &cancel),
            };
            if let Some(content) = content.filter(|_| cancel.active()) {
                let _ = output.send(Signal::Complete(content));
            }
        })
        .is_ok()
}

fn copy_drag(
    source: DeferredData,
    formats: Formats,
    png: u16,
    cancel: &Cancel,
    commands: Receiver<Option<SyncSender<()>>>,
    send: &SyncSender<Signal>,
) -> Option<DropContent> {
    // SAFETY: Resolve creates a proxy for the worker's current initialized COM apartment.
    let data: IDataObject = unsafe { source.0.Resolve() }.ok()?;
    if let Some(format) = offered_format(&data, png, || cancel.active()) {
        let raw_count = if format == CF_HDROP.0 {
            hdrop_count(&data, || cancel.active())
        } else {
            1
        };
        if !cancel.active() {
            return None;
        }
        let (files, attachable) = offer_counts(raw_count);
        send.send(Signal::Offer {
            files,
            attachable,
            virtual_file: false,
        })
        .ok()?;
        let command = commands.recv().ok()?;
        if !cancel.active() || command.is_some() {
            return None;
        }
        return read_data(&data, format, png, || cancel.active());
    }
    if !cancel.active() || !formats.offered(&data) || !cancel.active() {
        return None;
    }
    let operation = data.cast::<IDataObjectAsyncCapability>().ok()?;
    // SAFETY: This provider proxy is owned and used only on the initialized worker MTA.
    if !unsafe { operation.GetAsyncMode() }.is_ok_and(|mode| mode.as_bool()) || !cancel.active() {
        return None;
    }
    let (files, attachable) = offer_counts(formats.offer_count(&data));
    if !cancel.active() {
        return None;
    }
    send.send(Signal::Offer {
        files,
        attachable,
        virtual_file: true,
    })
    .ok()?;
    let ack = commands.recv().ok()??;
    if !cancel.active() {
        return None;
    }
    // SAFETY: The virtual provider explicitly negotiated async operation on this MTA.
    unsafe { operation.StartOperation(None) }.ok()?;
    let result = (cancel.active() && ack.send(()).is_ok())
        .then(|| formats.receive(&data, || cancel.active()));
    let (status, effect) = match (&result, cancel.active()) {
        (_, false) => (E_ABORT, DROPEFFECT_NONE),
        (Some(batch), true) if !batch.paths.is_empty() => (S_OK, DROPEFFECT_COPY),
        _ => (E_FAIL, DROPEFFECT_NONE),
    };
    // SAFETY: Always balance a successful start, including cancellation and abandoned admission.
    let _ = unsafe { operation.EndOperation(status, None, effect.0) };
    result.map(DropContent::Paths)
}

fn copy_paste(sequence: usize, png: u16, cancel: &Cancel) -> Option<DropContent> {
    let current = || {
        // SAFETY: This is an OS sequence comparison, with no clipboard mutation.
        let clipboard = unsafe { GetClipboardSequenceNumber() } as usize;
        cancel.active() && sequence != 0 && clipboard == sequence
    };
    if !current() {
        return None;
    }
    // SAFETY: The worker owns a private OLE STA and has verified the expected clipboard sequence.
    let data = unsafe { OleGetClipboard() }.ok()?;
    current().then_some(())?;
    let format = offered_format(&data, png, current)?;
    let result = read_data(&data, format, png, current)?;
    current().then_some(result)
}

struct ThreadMarker<'a>(&'a Cancel);

impl Drop for ThreadMarker<'_> {
    fn drop(&mut self) {
        if let Ok(mut binding) = self.0.thread.lock() {
            binding.take();
        }
    }
}

struct Apartment {
    ole: bool,
    cancel: bool,
}

impl Apartment {
    fn enter(ole: bool) -> Option<Self> {
        // SAFETY: Only the dedicated worker initializes its MTA (drag) or private OLE STA (paste).
        unsafe {
            if ole {
                OleInitialize(None).ok()?;
            } else {
                CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
            }
            Some(Self {
                ole,
                cancel: CoEnableCallCancellation(None).is_ok(),
            })
        }
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: All worker-owned proxies have dropped on the same thread.
        unsafe {
            if self.cancel {
                let _ = CoDisableCallCancellation(None);
            }
            if self.ole {
                OleUninitialize();
            } else {
                CoUninitialize();
            }
        }
    }
}
