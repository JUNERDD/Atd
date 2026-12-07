// WinRT IIDs and vtable slots from Microsoft.Windows.Widgets.winmd,
// Microsoft.WindowsAppSDK.Widgets 2.0.5.
use std::ffi::c_void;
use windows::{
    Win32::System::WinRT::RoGetActivationFactory,
    core::{
        Array, HRESULT, HSTRING, IInspectable_Vtbl, Interface, Result, Type, imp::define_interface,
    },
};

pub type Raw = *mut c_void;
type Get = unsafe extern "system" fn(Raw, *mut Raw) -> HRESULT;
type Set = unsafe extern "system" fn(Raw, Raw) -> HRESULT;
type Make = unsafe extern "system" fn(Raw, Raw, *mut Raw) -> HRESULT;

define_interface!(
    WidgetContext,
    ContextVtable,
    0x903c518b_40bc_5bc6_88f7_af9d81c0cdc1
);
#[repr(C)]
pub struct ContextVtable {
    base: IInspectable_Vtbl,
    id: Get,
    definition: Get,
    size: unsafe extern "system" fn(Raw, *mut i32) -> HRESULT,
    active: unsafe extern "system" fn(Raw, *mut bool) -> HRESULT,
}
impl WidgetContext {
    pub fn id(&self) -> Result<HSTRING> {
        string(self, self.vtable().id)
    }
    pub fn definition(&self) -> Result<HSTRING> {
        string(self, self.vtable().definition)
    }

    pub fn size(&self) -> Result<i32> {
        let mut size = 0;
        // SAFETY: The exact WidgetContext slot writes a WidgetSize's i32 representation.
        unsafe { (self.vtable().size)(self.as_raw(), &mut size) }.map(|| size)
    }

    pub fn active(&self) -> Result<bool> {
        let mut active = false;
        // SAFETY: The WinRT boolean output is written by the live WidgetContext interface.
        unsafe { (self.vtable().active)(self.as_raw(), &mut active) }.map(|| active)
    }
}

define_interface!(
    ActionArgs,
    ActionVtable,
    0xc593cc57_04b9_52ca_88ad_46fea21ea340
);
#[repr(C)]
pub struct ActionVtable {
    base: IInspectable_Vtbl,
    context: Get,
    verb: Get,
    data: Get,
    state: Get,
}
impl ActionArgs {
    pub fn context(&self) -> Result<WidgetContext> {
        property(self, self.vtable().context)
    }
    pub fn verb(&self) -> Result<HSTRING> {
        string(self, self.vtable().verb)
    }
    pub fn state(&self) -> Result<HSTRING> {
        string(self, self.vtable().state)
    }
}

define_interface!(
    ContextArgs,
    ContextChangedVtable,
    0x2c226d54_2252_576b_a197_370b28d25c2f
);
#[repr(C)]
pub struct ContextChangedVtable {
    base: IInspectable_Vtbl,
    context: Get,
}
impl ContextArgs {
    pub fn context(&self) -> Result<WidgetContext> {
        property(self, self.vtable().context)
    }
}

define_interface!(
    WidgetInfo,
    InfoVtable,
    0xcea11f42_a020_5db5_89e2_b7dece4ae5cb
);
#[repr(C)]
pub struct InfoVtable {
    base: IInspectable_Vtbl,
    context: Get,
    template: Get,
    data: Get,
    state: Get,
    last_update: unsafe extern "system" fn(Raw, *mut windows::Foundation::DateTime) -> HRESULT,
}
impl WidgetInfo {
    pub fn context(&self) -> Result<WidgetContext> {
        property(self, self.vtable().context)
    }
    pub fn state(&self) -> Result<HSTRING> {
        string(self, self.vtable().state)
    }
}

define_interface!(
    Manager,
    ManagerVtable,
    0x71cb10c0_671e_48e3_b995_207940397123
);
#[repr(C)]
pub struct ManagerVtable {
    base: IInspectable_Vtbl,
    update: Set,
    ids: unsafe extern "system" fn(Raw, *mut u32, *mut *mut Raw) -> HRESULT,
    info: Make,
    infos: unsafe extern "system" fn(Raw, *mut u32, *mut *mut Raw) -> HRESULT,
    delete: Set,
}
define_interface!(
    ManagerStatics,
    ManagerStaticsVtable,
    0x7f233b06_28e5_5e2b_8c04_a4fa747c28c7
);
#[repr(C)]
pub struct ManagerStaticsVtable {
    base: IInspectable_Vtbl,
    default: Get,
}
impl Manager {
    pub fn activate() -> Result<Self> {
        // SAFETY: The shell has a WinRT apartment and probes the real runtime class factory.
        let factory: ManagerStatics = unsafe {
            RoGetActivationFactory(&HSTRING::from(
                "Microsoft.Windows.Widgets.Providers.WidgetManager",
            ))?
        };
        property(&factory, factory.vtable().default)
    }

    pub fn infos(&self) -> Result<Array<WidgetInfo>> {
        let mut count = 0;
        let mut data: *mut Raw = std::ptr::null_mut();
        // SAFETY: These are the two ABI out-parameters for a CoTaskMem-allocated WinRT array.
        // WidgetInfo uses pointer-sized optional interfaces for its owned element representation.
        unsafe {
            (self.vtable().infos)(self.as_raw(), &mut count, &mut data).ok()?;
            if count == 0 {
                windows::Win32::System::Com::CoTaskMemFree(Some(data.cast()));
                return Ok(Array::new());
            }
            if data.is_null() {
                return Err(windows::Win32::Foundation::E_POINTER.into());
            }
            Ok(Array::from_raw_parts(data.cast(), count))
        }
    }

    pub fn update(&self, id: &str, template: &str, data: &str, state: &str) -> Result<()> {
        let options = UpdateOptions::create(&HSTRING::from(id))?;
        let table = options.vtable();
        // SAFETY: Each HSTRING is borrowed through the synchronous call, and the UpdateOptions
        // runtime object remains on this apartment through the update.
        unsafe {
            (table.set_template)(options.as_raw(), borrowed_string(&HSTRING::from(template)))
                .ok()?;
            (table.set_data)(options.as_raw(), borrowed_string(&HSTRING::from(data))).ok()?;
            (table.set_state)(options.as_raw(), borrowed_string(&HSTRING::from(state))).ok()?;
            (self.vtable().update)(self.as_raw(), options.as_raw()).ok()
        }
    }
}

define_interface!(
    UpdateOptions,
    UpdateOptionsVtable,
    0xb09ca8f7_7424_5687_baaf_7dd6fa639672
);
#[repr(C)]
pub struct UpdateOptionsVtable {
    base: IInspectable_Vtbl,
    id: Get,
    template: Get,
    set_template: Set,
    data: Get,
    set_data: Set,
    state: Get,
    set_state: Set,
}
define_interface!(
    OptionsFactory,
    OptionsFactoryVtable,
    0xe0e00af8_1d10_57a8_9419_3f568e854daa
);
#[repr(C)]
pub struct OptionsFactoryVtable {
    base: IInspectable_Vtbl,
    create: Make,
}
impl UpdateOptions {
    fn create(id: &HSTRING) -> Result<Self> {
        // SAFETY: This type matches the SDK activation interface and takes ownership of the
        // WinRT reference in its success result.
        unsafe {
            let factory: OptionsFactory = RoGetActivationFactory(&HSTRING::from(
                "Microsoft.Windows.Widgets.Providers.WidgetUpdateRequestOptions",
            ))?;
            let mut result = std::ptr::null_mut();
            (factory.vtable().create)(factory.as_raw(), borrowed_string(id), &mut result)
                .and_then(|| Type::from_abi(result))
        }
    }
}

fn borrowed_string(value: &HSTRING) -> Raw {
    // SAFETY: HSTRING is a transparent WinRT handle and the original value remains live.
    unsafe { std::mem::transmute_copy(value) }
}

fn property<T: Type<T, Abi = Raw>>(interface: &impl Interface, getter: Get) -> Result<T> {
    let mut result = std::ptr::null_mut();
    // SAFETY: Callers use a getter on the live interface matching the output type. Success
    // transfers an owned API handle or reference through the out parameter.
    unsafe { getter(interface.as_raw(), &mut result).and_then(|| T::from_abi(result)) }
}

fn string(interface: &impl Interface, getter: Get) -> Result<HSTRING> {
    let mut result = std::ptr::null_mut();
    // SAFETY: These getters return an owned WinRT HSTRING handle on success.
    unsafe {
        getter(interface.as_raw(), &mut result).map(|| std::mem::transmute::<Raw, HSTRING>(result))
    }
}

impl std::fmt::Debug for ContextVtable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ContextVtable").finish_non_exhaustive()
    }
}

impl std::fmt::Debug for ActionVtable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ActionVtable").finish_non_exhaustive()
    }
}

impl std::fmt::Debug for ContextChangedVtable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ContextChangedVtable")
            .finish_non_exhaustive()
    }
}
