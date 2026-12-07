// Synthetic window handles and MessageBox responses; the fixture compiles the production
// callbacks and shared modal helper directly. No OS window or user configuration is accessed.
extern crate self as ai_win_core;
pub mod capabilities {
    pub mod arbiter {
        include!(env!("ATD_FIXTURE_ARBITER_RS"));
    }
}
use capabilities::arbiter::{DeviceArbiter, DeviceResource, Lease};
use std::cell::{Cell, RefCell};

mod dialog {
    include!(env!("ATD_FIXTURE_TRAY_DIALOG_RS"));
}
type HSTRING = String;
enum Surface {
    Panel,
}
const PANEL: Surface = Surface::Panel;
#[derive(Clone, Copy)]
pub enum Locale {
    English,
    SimplifiedChinese,
}
pub mod localization {
    pub use super::Locale;
}
impl Locale {
    fn text(&self, _: &str) -> Option<&str> {
        None
    }
}
const IDOK: usize = 1;
const IDYES: usize = 6;
const MB_DEFBUTTON2: usize = 256;
const MB_ICONQUESTION: usize = 32;
const MB_OKCANCEL: usize = 1;
const MB_YESNO: usize = 4;
type Hwnd = usize;
struct Panel {
    hwnd: Cell<Hwnd>,
}
impl Panel {
    fn lower_for_system_panel(&self) {
        assert_modal();
    }
}
struct Owner {
    hwnd: Hwnd,
}
struct Windows(Panel);
impl Windows {
    fn get(&self, _: &Surface) -> Option<&Panel> {
        Some(&self.0)
    }
}
struct Host(DeviceArbiter);
impl Host {
    fn claim(&self, device: DeviceResource) -> Result<Lease, String> {
        self.0.claim(&[device]).map_err(str::to_owned)
    }
}
struct ModuleWindows {
    host: Host,
    windows: Windows,
    language: Cell<Locale>,
    quitting: Cell<bool>,
}
impl ModuleWindows {
    fn surfaces_app(&self) -> Result<&Self, String> {
        Ok(self)
    }
    fn owner(&self, _: Surface) -> Result<Owner, String> {
        Ok(Owner { hwnd: 1 })
    }
    fn locale(&self) -> Locale {
        self.language.get()
    }
    fn exit(&self) {
        self.quitting.set(true);
    }
    // QUIT_METHOD
}
struct Tray {
    windows: ModuleWindows,
}
struct Candidate {
    plugin: String,
    command: String,
}
struct Binding {
    plugin_name: String,
    command_name: String,
}
impl Tray {
    // PLUGIN_METHOD
}
mod actions {
    use super::*;
    impl Tray {
        // ERROR_METHOD
    }
}
thread_local! {
    static ARBITER: DeviceArbiter = DeviceArbiter::default();
    static RESPONSE: Cell<usize>=const {Cell::new(0)};
    static SHOWN: RefCell<Vec<&'static str>>=const {RefCell::new(Vec::new())};
}
fn assert_modal() {
    ARBITER.with(|devices| {
        assert!(devices.claim(&[DeviceResource::ScreenCapture]).is_err());
        assert!(devices.claim(&[DeviceResource::Dialog]).is_err());
    });
}
unsafe fn message_box(_: Option<Hwnd>, _: &str, _: &str, style: usize) -> usize {
    assert_modal();
    let name = if style & MB_YESNO != 0 {
        "quit"
    } else {
        "plugin"
    };
    SHOWN.with_borrow_mut(|calls| calls.push(name));
    RESPONSE.get()
}
use message_box as MessageBoxW;
mod app {
    pub mod platform {
        pub fn show_error(_: Option<usize>, _: &str) {
            crate::assert_modal();
            crate::SHOWN.with_borrow_mut(|calls| calls.push("error"));
        }
    }
}
fn fixture() -> (Tray, Candidate, Binding) {
    let windows = ModuleWindows {
        host: Host(ARBITER.with(Clone::clone)),
        windows: Windows(Panel { hwnd: 1.into() }),
        language: Cell::new(Locale::English),
        quitting: Cell::new(false),
    };
    (
        Tray { windows },
        Candidate {
            plugin: "test".into(),
            command: "hello".into(),
        },
        Binding {
            plugin_name: "Fixture".into(),
            command_name: "Hello".into(),
        },
    )
}
#[test]
fn capture_and_an_existing_dialog_block_every_tray_modal_without_replay() {
    let (tray, command, binding) = fixture();
    for resource in [DeviceResource::ScreenCapture, DeviceResource::Dialog] {
        let held = ARBITER.with(|a| a.claim(&[resource]).unwrap());
        RESPONSE.set(IDYES);
        assert_eq!(tray.windows.request_quit(), Err("Device is busy".into()));
        assert!(!tray.windows.quitting.get());
        tray.report_error();
        RESPONSE.set(IDOK);
        assert!(!tray.confirm_command(&command, &binding));
        drop(held);
        assert!(SHOWN.with_borrow(Vec::is_empty));
    }
}
#[test]
fn declined_and_confirmed_dialogs_release_the_resource_and_preserve_the_result() {
    let (tray, command, binding) = fixture();
    RESPONSE.set(0);
    tray.windows.request_quit().unwrap();
    assert!(!tray.windows.quitting.get());
    assert!(!tray.confirm_command(&command, &binding));
    tray.windows.language.set(Locale::SimplifiedChinese);
    tray.report_error();
    RESPONSE.set(IDOK);
    assert!(tray.confirm_command(&command, &binding));
    RESPONSE.set(IDYES);
    tray.windows.request_quit().unwrap();
    assert!(tray.windows.quitting.get());
    assert_eq!(
        SHOWN.take(),
        vec!["quit", "plugin", "error", "plugin", "quit"]
    );
    assert!(ARBITER.with(|a| a.claim(&[DeviceResource::ScreenCapture]).is_ok()));
}
