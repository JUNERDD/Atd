use super::Uia;
use crate::guard::{Operation, Revocation};
use ai_win_driver_kit::{DriverFailure, DriverRefusalCode as Code};
use windows::{
    Win32::{
        System::{Com::SAFEARRAY, Variant::VARIANT},
        UI::Accessibility::{
            IUIAutomation2, IUIAutomationElement, IUIAutomationPropertyChangedEventHandler,
            IUIAutomationPropertyChangedEventHandler_Impl,
            IUIAutomationStructureChangedEventHandler,
            IUIAutomationStructureChangedEventHandler_Impl, StructureChangeType, TreeScope_Subtree,
            UIA_BoundingRectanglePropertyId, UIA_HasKeyboardFocusPropertyId,
            UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId,
            UIA_NativeWindowHandlePropertyId, UIA_PROPERTY_ID,
        },
    },
    core::{Ref, Result, implement},
};

const PROPERTIES: [UIA_PROPERTY_ID; 6] = [
    UIA_IsPasswordPropertyId,
    UIA_NativeWindowHandlePropertyId,
    UIA_HasKeyboardFocusPropertyId,
    UIA_BoundingRectanglePropertyId,
    UIA_IsEnabledPropertyId,
    UIA_IsOffscreenPropertyId,
];

#[implement(
    IUIAutomationPropertyChangedEventHandler,
    IUIAutomationStructureChangedEventHandler
)]
struct Changes(Revocation);

impl IUIAutomationPropertyChangedEventHandler_Impl for Changes_Impl {
    fn HandlePropertyChangedEvent(
        &self,
        _: Ref<IUIAutomationElement>,
        property: UIA_PROPERTY_ID,
        _: &VARIANT,
    ) -> Result<()> {
        if PROPERTIES.contains(&property) {
            self.0.input_changed();
        }
        Ok(())
    }
}

impl IUIAutomationStructureChangedEventHandler_Impl for Changes_Impl {
    fn HandleStructureChangedEvent(
        &self,
        _: Ref<IUIAutomationElement>,
        _: StructureChangeType,
        _: *const SAFEARRAY,
    ) -> Result<()> {
        self.0.input_changed();
        Ok(())
    }
}

pub(crate) struct InputWatch<'a> {
    automation: &'a IUIAutomation2,
    root: IUIAutomationElement,
    properties: IUIAutomationPropertyChangedEventHandler,
    structure: IUIAutomationStructureChangedEventHandler,
}

impl Uia {
    pub(crate) fn watch_input(
        &self,
        operation: &Operation<'_>,
    ) -> std::result::Result<InputWatch<'_>, DriverFailure> {
        let unavailable = |_| {
            DriverFailure::new(
                Code::CapabilityUnavailable,
                "UI Automation protection changes could not be monitored",
            )
        };
        // SAFETY: Subscribe only under the already authorized target. Callbacks ignore provider
        // data and invalidate the input epoch, and all interfaces are dropped on this apartment.
        unsafe {
            let automation = &self.automation;
            let root = automation
                .ElementFromHandle(operation.target.hwnd)
                .map_err(unavailable)?;
            let properties = Changes(operation.cancellation.clone()).into();
            let structure = Changes(operation.cancellation.clone()).into();
            automation
                .AddPropertyChangedEventHandlerNativeArray(
                    &root,
                    TreeScope_Subtree,
                    None,
                    &properties,
                    &PROPERTIES,
                )
                .map_err(unavailable)?;
            if let Err(error) = automation.AddStructureChangedEventHandler(
                &root,
                TreeScope_Subtree,
                None,
                &structure,
            ) {
                let _ = automation.RemovePropertyChangedEventHandler(&root, &properties);
                return Err(unavailable(error));
            }
            Ok(InputWatch {
                automation,
                root,
                properties,
                structure,
            })
        }
    }
}

impl Drop for InputWatch<'_> {
    fn drop(&mut self) {
        // SAFETY: This drops registrations from the same owning apartment.
        unsafe {
            let _ = self
                .automation
                .RemoveStructureChangedEventHandler(&self.root, &self.structure);
            let _ = self
                .automation
                .RemovePropertyChangedEventHandler(&self.root, &self.properties);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::Accessibility::{
        StructureChangeType_ChildrenInvalidated, UIA_NamePropertyId,
    };

    #[test]
    fn ui_only_protection_and_reparent_notifications_invalidate_the_input_generation() {
        let state = Revocation::default();
        let properties: IUIAutomationPropertyChangedEventHandler = Changes(state.clone()).into();
        let structure: IUIAutomationStructureChangedEventHandler = Changes(state.clone()).into();
        let initial = state.input_generation();
        // SAFETY: Exercise the owned callback interfaces with synthetic metadata. Callback
        // sender, values, and runtime IDs are deliberately not inspected.
        unsafe {
            properties
                .HandlePropertyChangedEvent(None, UIA_NamePropertyId, &VARIANT::default())
                .unwrap();
            state.require_input_generation(initial).unwrap();
            properties
                .HandlePropertyChangedEvent(None, UIA_IsPasswordPropertyId, &VARIANT::from(true))
                .unwrap();
            let failure = state.require_input_generation(initial).unwrap_err();
            assert_eq!(failure.code, Code::StaleElement);
            assert!(!failure.may_have_dispatched);
            state.require_input_generation(initial + 1).unwrap();
            structure
                .HandleStructureChangedEvent(
                    None,
                    StructureChangeType_ChildrenInvalidated,
                    std::ptr::null(),
                )
                .unwrap();
            assert!(state.require_input_generation(initial + 1).is_err());
            state.require_input_generation(initial + 2).unwrap();
        }
        assert!(state.check().is_ok());
        assert!(state.can_restore());
    }
}
