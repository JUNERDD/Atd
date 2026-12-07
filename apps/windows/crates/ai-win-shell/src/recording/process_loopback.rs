use super::activation_wait::{Pending, WaitError, wait_for_completion};
use std::{
    mem::ManuallyDrop,
    sync::{
        Mutex,
        atomic::AtomicUsize,
        mpsc::{SyncSender, TrySendError, sync_channel},
    },
    time::{Duration, Instant},
};
use wasapi::{AudioClient, Direction, WasapiError};
use windows::{
    Win32::{
        Foundation::{
            E_ABORT, E_ACCESSDENIED, E_FAIL, E_INVALIDARG, E_NOINTERFACE, E_NOTIMPL, ERROR_BUSY,
            ERROR_FILE_NOT_FOUND, ERROR_NOT_FOUND, ERROR_NOT_SUPPORTED, ERROR_TIMEOUT,
            REGDB_E_CLASSNOTREG,
        },
        Media::Audio::{
            AUDCLNT_E_UNSUPPORTED_FORMAT, AUDIOCLIENT_ACTIVATION_PARAMS,
            AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, ActivateAudioInterfaceAsync,
            IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler,
            IActivateAudioInterfaceCompletionHandler_Impl, IAudioClient,
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        },
        System::{
            Com::{
                BLOB,
                StructuredStorage::{
                    PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
                },
            },
            Variant::VT_BLOB,
        },
    },
    core::{Error, HRESULT, Interface, Ref, implement},
};

const ACTIVATION_LIMIT: Duration = Duration::from_millis(1_250);
static PENDING: AtomicUsize = AtomicUsize::new(0);

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Completion {
    signal: SyncSender<()>,
    pending: Mutex<Option<Pending<'static>>>,
    // Keep the blob alive even if the recorder abandons the operation while Windows is using it.
    _params: Box<AUDIOCLIENT_ACTIVATION_PARAMS>,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for Completion_Impl {
    fn ActivateCompleted(
        &self,
        operation: Ref<IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        if let Err(TrySendError::Disconnected(())) = self.signal.try_send(())
            && let Some(operation) = operation.as_ref()
        {
            // A timed-out/cancelled recorder cannot receive this interface. Release it on the
            // callback MTA without initializing or starting the stream.
            drop(activation_result(operation));
        }
        self.pending.lock().expect("Audio activation slot").take();
        Ok(())
    }
}

pub(super) fn exclude_atd(allowed: &impl Fn() -> bool) -> Result<AudioClient, WasapiError> {
    if !allowed() {
        return Err(Error::from(E_ABORT).into());
    }
    let pending =
        Pending::enter(&PENDING).ok_or_else(|| Error::from(HRESULT::from_win32(ERROR_BUSY.0)))?;
    let mut params = Box::new(AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: std::process::id(),
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            },
        },
    });
    let property = ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    blob: BLOB {
                        cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                        pBlobData: std::ptr::from_mut(params.as_mut()).cast(),
                    },
                },
            }),
        },
    });
    let (signal, completed) = sync_channel(1);
    let handler: IActivateAudioInterfaceCompletionHandler = Completion {
        signal,
        pending: Mutex::new(Some(pending)),
        _params: params,
    }
    .into();
    // SAFETY: This MTA passes fixed Windows activation parameters. The agile completion object
    // owns the blob through callback delivery and never owns an audio lease or recording state.
    let operation = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*property),
            &handler,
        )
    }?;
    let wait = wait_for_completion(&completed, Instant::now() + ACTIVATION_LIMIT, allowed);
    drop(completed);
    wait.map_err(|error| match error {
        WaitError::Cancelled => Error::from(E_ABORT),
        WaitError::Timeout => Error::from(HRESULT::from_win32(ERROR_TIMEOUT.0)),
        WaitError::Disconnected => Error::from(E_FAIL),
    })?;
    let client = activation_result(&operation)?;
    if !allowed() {
        return Err(Error::from(E_ABORT).into());
    }
    Ok(AudioClient::from_iaudioclient(client, Direction::Render))
}

fn activation_result(
    operation: &IActivateAudioInterfaceAsyncOperation,
) -> windows::core::Result<IAudioClient> {
    let mut error = HRESULT::default();
    let mut interface = None;
    // SAFETY: The completion has signaled on the MTA and both result pointers are writable.
    unsafe { operation.GetActivateResult(&mut error, &mut interface) }?;
    error.ok()?;
    interface.ok_or_else(|| Error::from(E_NOINTERFACE))?.cast()
}

pub(super) fn unsupported(error: &WasapiError) -> bool {
    match error {
        WasapiError::UnsupportedFormat => true,
        WasapiError::Windows(error) => {
            let code = error.code();
            code == E_INVALIDARG
                || code == E_NOTIMPL
                || code == E_NOINTERFACE
                || code == REGDB_E_CLASSNOTREG
                || code == AUDCLNT_E_UNSUPPORTED_FORMAT
                || code == HRESULT::from_win32(ERROR_FILE_NOT_FOUND.0)
                || code == HRESULT::from_win32(ERROR_NOT_SUPPORTED.0)
                || code == HRESULT::from_win32(ERROR_NOT_FOUND.0)
        }
        _ => false,
    }
}

pub(super) fn permission_denied(error: &WasapiError) -> bool {
    matches!(error, WasapiError::Windows(error) if error.code() == E_ACCESSDENIED)
}
