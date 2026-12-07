use super::{
    abi::{ActionArgs, ContextArgs, WidgetContext},
    provider_abi::{IWidgetProvider, IWidgetProvider_Impl},
    recovery::Sighting,
    state::{Published, read_state},
};
use ai_win_core::bridge::generated::widgets::WidgetFamily;
use std::{
    collections::VecDeque,
    ffi::c_void,
    sync::{Arc, Mutex},
    time::Instant,
};
use windows::{
    Win32::{
        Foundation::{CLASS_E_NOAGGREGATION, E_INVALIDARG, E_POINTER, ERROR_BUSY},
        System::Com::{
            CLSCTX_LOCAL_SERVER, CoRegisterClassObject, CoRevokeClassObject, IClassFactory,
            IClassFactory_Impl, REGCLS_MULTIPLEUSE,
        },
    },
    core::{BOOL, GUID, HSTRING, IUnknown, Interface, Ref, Result, implement},
};

pub const CLASS: GUID = if cfg!(debug_assertions) {
    GUID::from_u128(0xa317db19_31bf_43d5_937d_9c155912e151)
} else {
    GUID::from_u128(0x2956ceea_1326_4800_8df0_34e03b918f44)
};

type Queue = Arc<Mutex<VecDeque<Event>>>;
type Wake = Arc<dyn Fn() + Send + Sync>;

pub struct Registration(u32);
impl Registration {
    pub fn open(queue: Queue, wake: Wake) -> Result<Self> {
        let factory: IClassFactory = Factory { queue, wake }.into();
        // SAFETY: Register an apartment-owned factory for the package's COM local server CLSID.
        unsafe { CoRegisterClassObject(&CLASS, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE) }
            .map(Self)
    }
}
impl Drop for Registration {
    fn drop(&mut self) {
        // SAFETY: This cookie belongs to the current apartment.
        let _ = unsafe { CoRevokeClassObject(self.0) };
    }
}

#[derive(Debug)]
pub struct Installed {
    pub id: String,
    pub active: bool,
    pub family: WidgetFamily,
}
impl Installed {
    pub fn read(widget: &WidgetContext) -> Result<Self> {
        if widget.definition()? != "AtdWidget" {
            return Err(E_INVALIDARG.into());
        }
        let family = match widget.size()? {
            0 => WidgetFamily::SystemSmall,
            1 => WidgetFamily::SystemMedium,
            2 => WidgetFamily::SystemLarge,
            _ => return Err(E_INVALIDARG.into()),
        };
        Ok(Self {
            id: id(&widget.id()?)?,
            active: widget.active()?,
            family,
        })
    }
}

#[derive(Debug)]
pub enum Event {
    Seen(Installed, Sighting<Published>),
    Deleted(String),
    Inactive(String),
    Open {
        id: String,
        state: String,
        expires: Instant,
    },
}

#[implement(IClassFactory)]
struct Factory {
    queue: Queue,
    wake: Wake,
}
impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<IUnknown>,
        iid: *const GUID,
        output: *mut *mut c_void,
    ) -> Result<()> {
        if output.is_null() {
            return Err(E_POINTER.into());
        }
        // SAFETY: COM supplies an output slot for the interface pointer.
        unsafe { output.write(std::ptr::null_mut()) };
        if outer.as_ref().is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        if iid.is_null() {
            return Err(E_POINTER.into());
        }
        let instance: IWidgetProvider = Provider {
            queue: self.queue.clone(),
            wake: self.wake.clone(),
        }
        .into();
        // SAFETY: The COM IID and output pointer remain live for this call.
        unsafe { instance.query(iid, output).ok() }
    }

    fn LockServer(&self, _: BOOL) -> Result<()> {
        Ok(())
    }
}

#[implement(IWidgetProvider)]
struct Provider {
    queue: Queue,
    wake: Wake,
}

impl Provider {
    fn push(&self, event: Event) -> Result<()> {
        let mut queue = self
            .queue
            .lock()
            .map_err(|_| windows::core::Error::from(E_INVALIDARG))?;
        if queue.len() >= 256 {
            return Err(ERROR_BUSY.to_hresult().into());
        }
        queue.push_back(event);
        (self.wake)();
        Ok(())
    }
}

impl IWidgetProvider_Impl for Provider_Impl {
    fn create_widget(&self, widget: Ref<WidgetContext>) -> Result<()> {
        self.push(Event::Seen(
            Installed::read(widget.as_ref().ok_or(E_POINTER)?)?,
            Sighting::Created,
        ))
    }

    fn delete_widget(&self, widget_id: &HSTRING, _: &HSTRING) -> Result<()> {
        self.push(Event::Deleted(id(widget_id)?))
    }

    fn on_action_invoked(&self, action: Ref<ActionArgs>) -> Result<()> {
        let action = action.as_ref().ok_or(E_POINTER)?;
        if action.verb()? != "atd.open" {
            return Err(E_INVALIDARG.into());
        }
        let context = action.context()?;
        if context.definition()? != "AtdWidget" {
            return Err(E_INVALIDARG.into());
        }
        let state = action.state()?.to_string_lossy();
        if read_state(&state).is_none() {
            return Err(E_INVALIDARG.into());
        }
        self.push(Event::Open {
            id: id(&context.id()?)?,
            state,
            expires: Instant::now() + super::recovery::OPEN_TIMEOUT,
        })
    }

    fn on_widget_context_changed(&self, args: Ref<ContextArgs>) -> Result<()> {
        self.push(Event::Seen(
            Installed::read(&args.as_ref().ok_or(E_POINTER)?.context()?)?,
            Sighting::Existing,
        ))
    }

    fn activate(&self, widget: Ref<WidgetContext>) -> Result<()> {
        let mut active = Installed::read(widget.as_ref().ok_or(E_POINTER)?)?;
        active.active = true;
        self.push(Event::Seen(active, Sighting::Existing))
    }

    fn deactivate(&self, widget_id: &HSTRING) -> Result<()> {
        self.push(Event::Inactive(id(widget_id)?))
    }
}

fn id(value: &HSTRING) -> Result<String> {
    let text = value.to_string_lossy();
    if text.is_empty() || text.len() > 128 || text.chars().any(char::is_control) {
        Err(E_INVALIDARG.into())
    } else {
        Ok(text)
    }
}
