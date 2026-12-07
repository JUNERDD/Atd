// IWidgetProvider IID, vtable and implementation thunks projected from the Widgets 2.0.5 WinMD.
use super::abi::{ActionArgs, ContextArgs, WidgetContext};

windows_core::imp::define_interface!(
    IWidgetProvider,
    WidgetProviderVtable,
    0x5c5774cc_72a0_452d_b9ed_075c0dd25eed
);
impl windows_core::RuntimeType for IWidgetProvider {
    const SIGNATURE: windows_core::imp::ConstBuffer =
        windows_core::imp::ConstBuffer::for_interface::<Self>();
}
windows_core::imp::interface_hierarchy!(
    IWidgetProvider,
    windows_core::IUnknown,
    windows_core::IInspectable
);
impl windows_core::RuntimeName for IWidgetProvider {
    const NAME: &'static str = "Microsoft.Windows.Widgets.Providers.IWidgetProvider";
}
pub trait WidgetProviderImplementation: windows_core::IUnknownImpl {
    fn create_widget(
        &self,
        widget_context: windows_core::Ref<WidgetContext>,
    ) -> windows_core::Result<()>;
    fn delete_widget(
        &self,
        widget_id: &windows_core::HSTRING,
        custom_state: &windows_core::HSTRING,
    ) -> windows_core::Result<()>;
    fn on_action_invoked(
        &self,
        action_invoked_args: windows_core::Ref<ActionArgs>,
    ) -> windows_core::Result<()>;
    fn on_widget_context_changed(
        &self,
        context_changed_args: windows_core::Ref<ContextArgs>,
    ) -> windows_core::Result<()>;
    fn activate(
        &self,
        widget_context: windows_core::Ref<WidgetContext>,
    ) -> windows_core::Result<()>;
    fn deactivate(&self, widget_id: &windows_core::HSTRING) -> windows_core::Result<()>;
}
pub use WidgetProviderImplementation as IWidgetProvider_Impl;

impl WidgetProviderVtable {
    pub const fn new<Identity: IWidgetProvider_Impl, const OFFSET: isize>() -> Self {
        unsafe extern "system" fn create_widget<
            Identity: IWidgetProvider_Impl,
            const OFFSET: isize,
        >(
            this: *mut core::ffi::c_void,
            widgetcontext: *mut core::ffi::c_void,
        ) -> windows_core::HRESULT {
            // SAFETY: COM supplies this object's interface pointer and lends the arguments
            // for the duration of the callback.
            unsafe {
                let this: &Identity =
                    &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                IWidgetProvider_Impl::create_widget(this, core::mem::transmute_copy(&widgetcontext))
                    .into()
            }
        }
        unsafe extern "system" fn delete_widget<
            Identity: IWidgetProvider_Impl,
            const OFFSET: isize,
        >(
            this: *mut core::ffi::c_void,
            widgetid: *mut core::ffi::c_void,
            customstate: *mut core::ffi::c_void,
        ) -> windows_core::HRESULT {
            // SAFETY: COM supplies this object's interface pointer and lends the arguments
            // for the duration of the callback.
            unsafe {
                let this: &Identity =
                    &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                IWidgetProvider_Impl::delete_widget(
                    this,
                    core::mem::transmute::<&*mut core::ffi::c_void, &windows_core::HSTRING>(
                        &widgetid,
                    ),
                    core::mem::transmute::<&*mut core::ffi::c_void, &windows_core::HSTRING>(
                        &customstate,
                    ),
                )
                .into()
            }
        }
        unsafe extern "system" fn on_action_invoked<
            Identity: IWidgetProvider_Impl,
            const OFFSET: isize,
        >(
            this: *mut core::ffi::c_void,
            actioninvokedargs: *mut core::ffi::c_void,
        ) -> windows_core::HRESULT {
            // SAFETY: COM supplies this object's interface pointer and lends the arguments
            // for the duration of the callback.
            unsafe {
                let this: &Identity =
                    &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                IWidgetProvider_Impl::on_action_invoked(
                    this,
                    core::mem::transmute_copy(&actioninvokedargs),
                )
                .into()
            }
        }
        unsafe extern "system" fn on_widget_context_changed<
            Identity: IWidgetProvider_Impl,
            const OFFSET: isize,
        >(
            this: *mut core::ffi::c_void,
            contextchangedargs: *mut core::ffi::c_void,
        ) -> windows_core::HRESULT {
            // SAFETY: COM supplies this object's interface pointer and lends the arguments
            // for the duration of the callback.
            unsafe {
                let this: &Identity =
                    &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                IWidgetProvider_Impl::on_widget_context_changed(
                    this,
                    core::mem::transmute_copy(&contextchangedargs),
                )
                .into()
            }
        }
        unsafe extern "system" fn activate<Identity: IWidgetProvider_Impl, const OFFSET: isize>(
            this: *mut core::ffi::c_void,
            widgetcontext: *mut core::ffi::c_void,
        ) -> windows_core::HRESULT {
            // SAFETY: COM supplies this object's interface pointer and lends the arguments
            // for the duration of the callback.
            unsafe {
                let this: &Identity =
                    &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                IWidgetProvider_Impl::activate(this, core::mem::transmute_copy(&widgetcontext))
                    .into()
            }
        }
        unsafe extern "system" fn deactivate<
            Identity: IWidgetProvider_Impl,
            const OFFSET: isize,
        >(
            this: *mut core::ffi::c_void,
            widgetid: *mut core::ffi::c_void,
        ) -> windows_core::HRESULT {
            // SAFETY: COM supplies this object's interface pointer and lends the arguments
            // for the duration of the callback.
            unsafe {
                let this: &Identity =
                    &*((this as *const *const ()).offset(OFFSET) as *const Identity);
                IWidgetProvider_Impl::deactivate(
                    this,
                    core::mem::transmute::<&*mut core::ffi::c_void, &windows_core::HSTRING>(
                        &widgetid,
                    ),
                )
                .into()
            }
        }
        Self {
            base__: windows_core::IInspectable_Vtbl::new::<Identity, IWidgetProvider, OFFSET>(),
            create_widget: create_widget::<Identity, OFFSET>,
            delete_widget: delete_widget::<Identity, OFFSET>,
            on_action_invoked: on_action_invoked::<Identity, OFFSET>,
            on_widget_context_changed: on_widget_context_changed::<Identity, OFFSET>,
            activate: activate::<Identity, OFFSET>,
            deactivate: deactivate::<Identity, OFFSET>,
        }
    }
    pub fn matches(iid: &windows_core::GUID) -> bool {
        iid == &<IWidgetProvider as windows_core::Interface>::IID
    }
}
#[repr(C)]
#[doc(hidden)]
pub struct WidgetProviderVtable {
    pub base__: windows_core::IInspectable_Vtbl,
    pub create_widget: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
    ) -> windows_core::HRESULT,
    pub delete_widget: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
    ) -> windows_core::HRESULT,
    pub on_action_invoked: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
    ) -> windows_core::HRESULT,
    pub on_widget_context_changed: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
    ) -> windows_core::HRESULT,
    pub activate: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
    ) -> windows_core::HRESULT,
    pub deactivate: unsafe extern "system" fn(
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
    ) -> windows_core::HRESULT,
}

impl std::fmt::Debug for WidgetProviderVtable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WidgetProviderVtable")
            .finish_non_exhaustive()
    }
}
