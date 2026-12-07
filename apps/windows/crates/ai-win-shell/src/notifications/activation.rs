use super::invocation::{Activated, parse};
use std::{
    ffi::c_void,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc::SyncSender,
    },
};
use windows::{
    Win32::{
        Foundation::{CLASS_E_NOAGGREGATION, E_INVALIDARG, E_POINTER},
        System::Com::{
            CLSCTX_LOCAL_SERVER, CoRegisterClassObject, CoRevokeClassObject, IClassFactory,
            IClassFactory_Impl, REGCLS_MULTIPLEUSE,
        },
        UI::Notifications::{
            INotificationActivationCallback, INotificationActivationCallback_Impl,
            NOTIFICATION_USER_INPUT_DATA,
        },
    },
    core::{BOOL, GUID, Interface, PCWSTR, Ref, Result, implement},
};

const MAX_REPLY_UNITS: usize = 4096;

pub(super) struct Delivery {
    pub event: Activated,
    pub generation: u64,
}

#[derive(Clone)]
struct Mailbox {
    aumid: String,
    sender: SyncSender<Delivery>,
    wake: Arc<dyn Fn() + Send + Sync>,
    generation: Arc<AtomicU64>,
}

pub(super) struct Registration(u32);

impl Registration {
    pub(super) fn start(
        class: &GUID,
        aumid: &str,
        sender: SyncSender<Delivery>,
        wake: Arc<dyn Fn() + Send + Sync>,
        generation: Arc<AtomicU64>,
    ) -> Result<Self> {
        let factory: IClassFactory = Factory(Mailbox {
            aumid: aumid.to_owned(),
            sender,
            wake,
            generation,
        })
        .into();
        // SAFETY: The STA is initialized, and COM retains the factory until its cookie is revoked.
        let cookie = unsafe {
            CoRegisterClassObject(class, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE)?
        };
        Ok(Self(cookie))
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        // SAFETY: The cookie is live for this registration and is revoked on the registering STA.
        let _ = unsafe { CoRevokeClassObject(self.0) };
    }
}

#[implement(IClassFactory)]
struct Factory(Mailbox);

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<'_, windows::core::IUnknown>,
        iid: *const GUID,
        output: *mut *mut c_void,
    ) -> Result<()> {
        if output.is_null() || iid.is_null() {
            return Err(E_POINTER.into());
        }
        // SAFETY: The COM ABI passes one writable output pointer.
        unsafe { *output = std::ptr::null_mut() };
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let callback: INotificationActivationCallback = Callback(self.0.clone()).into();
        // SAFETY: QueryInterface validates the IID and creates a separate reference for the caller.
        unsafe { callback.query(iid, output).ok() }
    }

    fn LockServer(&self, _: BOOL) -> Result<()> {
        Ok(())
    }
}

#[implement(INotificationActivationCallback)]
struct Callback(Mailbox);

impl INotificationActivationCallback_Impl for Callback_Impl {
    fn Activate(
        &self,
        aumid: &PCWSTR,
        args: &PCWSTR,
        data: *const NOTIFICATION_USER_INPUT_DATA,
        count: u32,
    ) -> Result<()> {
        let generation = self.0.generation.load(Ordering::Acquire);
        // SAFETY: COM owns the incoming strings and the optional array for this call only.
        let parsed = unsafe {
            let aumid = bounded(*aumid, 128);
            let args = bounded(*args, 48);
            let reply = match count {
                0 => None,
                1 if !data.is_null() && bounded((*data).Key, 5).as_deref() == Some("reply") => {
                    bounded((*data).Value, MAX_REPLY_UNITS)
                }
                _ => return Err(E_INVALIDARG.into()),
            };
            aumid
                .filter(|value| value == &self.0.aumid)
                .and(args)
                .and_then(|args| parse(&args, reply))
        };
        if let Some(event) = parsed {
            self.0
                .sender
                .try_send(Delivery { event, generation })
                .map_err(|_| E_INVALIDARG)?;
            (self.0.wake)();
        }
        Ok(())
    }
}

/// Read only a bounded number of code units and require valid UTF-16.
unsafe fn bounded(text: PCWSTR, limit: usize) -> Option<String> {
    if text.is_null() {
        return None;
    }
    for index in 0..=limit {
        // SAFETY: The RPC marshaler owns a NUL-terminated UTF-16 buffer.
        if unsafe { *text.0.add(index) } == 0 {
            // SAFETY: The preceding loop found a terminator within the checked limit.
            return String::from_utf16(unsafe { std::slice::from_raw_parts(text.0, index) }).ok();
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::sync_channel;
    use windows::core::w;

    #[test]
    fn com_callback_routes_only_matching_aumid_and_one_bounded_reply() {
        let (sender, incoming) = sync_channel(2);
        let event = Callback(Mailbox {
            aumid: "Fixture.Atd".into(),
            sender,
            wake: Arc::new(|| {}),
            generation: Arc::new(AtomicU64::new(17)),
        });
        let callback: INotificationActivationCallback = event.into();
        let fixture_id = "1".repeat(32);
        let arguments = windows::core::HSTRING::from(format!("{fixture_id}:reply"));
        let token = PCWSTR(arguments.as_ptr());
        let data = NOTIFICATION_USER_INPUT_DATA {
            Key: w!("reply"),
            Value: w!("yes"),
        };
        // SAFETY: Invoke the test's own COM interface through its ABI, with stack-owned input.
        unsafe {
            callback.Activate(w!("Other.App"), token, &[data]).unwrap();
            assert!(incoming.try_recv().is_err());
            assert!(
                callback
                    .Activate(w!("Fixture.Atd"), token, &[data, data])
                    .is_err()
            );
            callback
                .Activate(w!("Fixture.Atd"), token, &[data])
                .unwrap();
        }
        let item = incoming.try_recv().unwrap();
        assert_eq!(item.generation, 17);
        assert_eq!(item.event.token, fixture_id);
        assert_eq!(
            item.event.action,
            super::super::invocation::Action::Reply("yes".into())
        );
    }
}
