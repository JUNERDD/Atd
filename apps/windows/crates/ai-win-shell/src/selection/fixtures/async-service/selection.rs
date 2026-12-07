use crate::{DIALOG, RelayState, Win32::Foundation::HWND};
use ai_win_core::{
    capabilities::{
        arbiter::DeviceArbiter,
        surfaces::{DocumentToken, RendererSurface, SurfaceLifecycle, SurfaceRole},
    },
    localization::Locale,
};
use std::{
    cell::{Cell, RefCell},
    sync::Arc,
};

mod failure;
use failure::Failure;
mod service;
mod worker;
const SERVICE_TEXT_LIMIT: usize = 1_000_000;

struct State {
    windows: ModuleWindows,
    devices: DeviceArbiter,
    worker: worker::Worker,
    service: RefCell<Option<service::Read>>,
}
mod panel_read;
#[derive(Default)]
struct Shared {
    panel_read: panel_read::PanelRead,
}
struct ModuleWindows {
    shared: RefCell<Shared>,
    role: SurfaceRole,
    life: RefCell<SurfaceLifecycle>,
    visible: Cell<bool>,
}
struct Owner {
    hwnd: HWND,
    visible: bool,
}

impl ModuleWindows {
    fn owner(&self, _: RendererSurface) -> Result<Owner, Failure> {
        Ok(Owner {
            hwnd: HWND(1 as *mut _),
            visible: self.visible.get(),
        })
    }
    fn document(&self, surface: RendererSurface) -> Option<DocumentToken> {
        self.life.borrow().document(surface)
    }
    fn locale(&self) -> Locale {
        Locale::English
    }
}
mod target {
    use super::{Failure, HWND};
    #[derive(Copy, Clone)]
    pub struct Identity;
    #[derive(Copy, Clone)]
    pub struct Target {
        pub identity: Identity,
    }
    impl Identity {
        pub fn restore(self, _: HWND) -> Result<Target, Failure> {
            Target::capture(foreground())
        }
        pub fn app_name(self) -> Option<String> {
            Some("Synthetic editor".into())
        }
    }
    impl Target {
        pub fn capture(_: usize) -> Result<Self, Failure> {
            Ok(Self { identity: Identity })
        }
        pub fn current(self) -> Result<(), Failure> {
            Ok(())
        }
        pub fn verify(self, _: bool) -> Result<(), Failure> {
            self.current()
        }
    }
    pub fn foreground() -> usize {
        2
    }
    pub fn desktop_ready() -> bool {
        true
    }
}
mod native_consent {
    use super::*;
    pub fn confirm(_: HWND, _: &str, _: &str, gate: worker::Gate) -> bool {
        let dialog = DIALOG.lock().unwrap().as_ref().unwrap().clone();
        let answer = dialog();
        answer && gate()
    }
}
mod monitor {
    pub struct Gesture;
}
mod write_target {
    pub struct Check;
    pub struct Mode;
    pub struct Offer;
    pub struct Progress;
    pub struct PressField;
}
mod uia_reader {
    pub struct Mta;
    impl Mta {
        pub fn enter() -> Result<Self, ()> {
            Ok(Self)
        }
    }
}
mod uia_engine {
    use super::{
        Arc, DeviceArbiter, Failure, RelayState,
        monitor::Gesture,
        worker::{Answer, Gate, Request},
        write_target::{Check, Mode, Progress},
    };
    pub struct Engine {
        relay: Arc<RelayState>,
        reservation: Option<Gate>,
    }
    impl Engine {
        pub fn open(relay: Arc<RelayState>, _: DeviceArbiter) -> Result<Self, Failure> {
            Ok(Self {
                relay,
                reservation: None,
            })
        }
        pub fn reap(&mut self) {
            if self.reservation.as_ref().is_some_and(|gate| !gate()) {
                self.reservation = None;
            }
        }
        pub fn probe(&mut self, _: &Request, permission: Gate) -> Result<u64, Failure> {
            self.relay.block("probe");
            // Keep the same strong permission reference as the real UIA reservation.
            self.reservation = Some(permission);
            Ok(9)
        }
        pub fn read(
            &mut self,
            request: &Request,
            reservation: Option<u64>,
            _: usize,
        ) -> Result<String, Failure> {
            assert!(reservation.is_none_or(|id| id == 9));
            let cached = self.reservation.take();
            if reservation.is_some() {
                assert!(cached.is_some_and(|gate| gate()));
            }
            self.relay.block("read");
            request.live()?;
            self.relay
                .reads
                .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
            Ok("chosen fixture text".into())
        }
        pub fn summon(&self, _: &Request, _: bool) -> Result<Answer, Failure> {
            unreachable!()
        }
        pub fn probe_toolbar(&self, _: &Request, _: Gesture) -> Result<Answer, Failure> {
            unreachable!()
        }
        pub fn capture_toolbar(&self, _: &Request, _: u64) -> Result<Answer, Failure> {
            unreachable!()
        }
        pub fn prepare_focused_write(
            &self,
            _: &Request,
            _: Mode,
            _: Arc<super::write_target::PressField>,
        ) -> Result<String, Failure> {
            unreachable!()
        }
        pub fn prepare_write(&self, _: &Request, _: &str, _: Mode, _: bool) -> Result<(), Failure> {
            unreachable!()
        }
        pub fn revalidate_write(
            &self,
            _: &Request,
            _: &str,
            _: Check,
        ) -> Result<Progress, Failure> {
            unreachable!()
        }
    }
}

#[cfg(test)]
#[path = "selection/service/pending/tests.rs"]
mod tests;
