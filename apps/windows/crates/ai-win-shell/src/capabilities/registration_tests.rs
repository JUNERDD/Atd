use super::shell_modules::{ComputerModule, Context, Domain, Extension, Register, ShellModules};
use crate::app::module_windows::ModuleWindows;
use ai_win_core::capabilities::{
    arbiter::{DeviceArbiter, DeviceResource, Lease},
    surfaces::RendererSurface,
};
use ai_win_relay::{RelayState, control_inbox::ComputerEvent};
use serde_json::Value;
use std::{
    cell::RefCell,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

mod surfaces_provider {
    use super::*;

    struct Recorder(RefCell<Option<Lease>>);
    impl Extension for Recorder {
        fn shutdown(&self) {
            self.0.borrow_mut().take();
        }
    }

    pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
        assert!(context.windows.allows(RendererSurface::Onboarding));
        let lease = context.devices.claim(&[DeviceResource::ScreenCapture])?;
        (context.wake)();
        Ok(Some(Box::new(Recorder(RefCell::new(Some(lease))))))
    }
}

mod computer_provider {
    use super::*;

    struct Computer;
    impl ComputerModule for Computer {
        fn hello(&self) -> Option<Value> {
            None
        }
        fn receive(&self, _: ComputerEvent) {}
    }
    impl Extension for Computer {
        fn computer(&self) -> Option<&dyn ComputerModule> {
            Some(self)
        }
    }

    pub(super) fn register(context: &Context) -> Result<Option<Box<dyn Extension>>, String> {
        assert!(!context.windows.allows(RendererSurface::Onboarding));
        assert!(
            context
                .devices
                .claim(&[DeviceResource::ScreenCapture])
                .is_err()
        );
        (context.wake)();
        Ok(Some(Box::new(Computer)))
    }
}

#[test]
fn domains_share_live_ownership_but_only_one_receives_computer_work() {
    let wakes = Arc::new(AtomicUsize::default());
    let count = wakes.clone();
    let context = Context {
        relay: RelayState::new().unwrap(),
        devices: DeviceArbiter::default(),
        windows: ModuleWindows::default(),
        wake: Arc::new(move || {
            count.fetch_add(1, Ordering::Relaxed);
        }),
    };
    let surfaces: &[Register] = &[surfaces_provider::register];
    let computer: &[Register] = &[computer_provider::register];
    let modules = ShellModules::register(
        &context,
        &[(Domain::Surfaces, surfaces), (Domain::Computer, computer)],
    )
    .unwrap();
    assert!(modules.has_computer());
    assert_eq!(wakes.load(Ordering::Relaxed), 2);
    assert_eq!(context.devices.held(), vec![DeviceResource::ScreenCapture]);
    modules.shutdown();
    assert!(context.devices.held().is_empty());
    let duplicate: &[Register] = &[computer_provider::register, computer_provider::register];
    let result = ShellModules::register(
        &context,
        &[(Domain::Surfaces, surfaces), (Domain::Computer, duplicate)],
    );
    assert!(matches!(result, Err(message) if message.contains("Conflicting computer")));
    assert!(context.devices.held().is_empty());
}
