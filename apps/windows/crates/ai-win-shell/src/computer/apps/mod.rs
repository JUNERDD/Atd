mod catalog;
mod picker_watch;
mod registry;
pub(crate) mod target;
mod window_marker;
use super::utils::error;
use crate::{
    app::module_windows::Caller,
    capabilities::{
        client::{Service, decode},
        shell_modules::{Context, Extension, RendererCall},
    },
};
use ai_win_core::capabilities::arbiter::{DeviceArbiter, DeviceResource};
use catalog::Application;
use catalog::catalog;
use serde_json::{Value, json};
use windows::{
    Win32::{Foundation::HWND, System::Com::*, UI::Shell::*},
    core::{HSTRING, Interface},
};

#[derive(Clone)]
struct Apps {
    closed: std::sync::Arc<std::sync::atomic::AtomicBool>,
    service: Service,
    devices: DeviceArbiter,
}

pub(crate) fn register(ctx: &Context) -> Result<Option<Box<dyn Extension>>, String> {
    Ok(Service::new(ctx.relay.clone()).ok().map(|service| {
        Box::new(Apps {
            closed: Default::default(),
            service,
            devices: ctx.devices.clone(),
        }) as Box<dyn Extension>
    }))
}

fn summary(app: &Application) -> Value {
    json!({"name":app.name,"bundleId":app.id})
}

pub(super) fn content(app: &Application, label: &str) -> Option<Value> {
    let path = app
        .path
        .clone()
        .or_else(|| target::windows(app).into_iter().next().map(|w| w.path))?;
    Some(json!({"kind":"native","label":label,"appName":app.name,"bundleId":app.id,"appPath":path}))
}

pub(super) fn resolve(name: &str) -> Result<Application, Value> {
    let mut entries = catalog()
        .into_iter()
        .filter(|a| a.id.eq_ignore_ascii_case(name) || a.name.eq_ignore_ascii_case(name));
    let app = entries
        .next()
        .ok_or_else(|| error("targetUnavailable", "The application is not installed."))?;
    if entries.next().is_some() {
        return Err(error("ambiguous", "Choose the application in Settings."));
    }
    Ok(app)
}

fn pick(owner: HWND, stop: std::rc::Rc<dyn Fn() -> bool>) -> windows::core::Result<Vec<Value>> {
    // SAFETY: Shell's native picker is displayed on the requesting STA with its actual owner.
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        let folder: IShellItem =
            SHCreateItemFromParsingName(windows::core::w!("shell:AppsFolder"), None)?;
        dialog.SetFolder(&folder)?;
        dialog.SetOptions(
            FOS_ALLNONSTORAGEITEMS
                | FOS_ALLOWMULTISELECT
                | FOS_NOCHANGEDIR
                | FOS_NODEREFERENCELINKS,
        )?;
        let watch = picker_watch::Watch::new(&dialog, stop.clone())?;
        if stop() {
            return Ok(vec![]);
        }
        let shown = dialog.Show(Some(owner));
        drop(watch);
        if stop() {
            return Ok(vec![]);
        }
        if let Err(e) = shown {
            if e.code() == windows::Win32::Foundation::ERROR_CANCELLED.to_hresult() {
                return Ok(Vec::new());
            }
            return Err(e);
        }
        let list = catalog();
        let items = dialog.GetResults()?;
        let count = items.GetCount()?;
        if count > 20 {
            return Err(windows::Win32::Foundation::E_INVALIDARG.into());
        }
        let mut chosen = Vec::new();
        for i in 0..count {
            let item = items.GetItemAt(i)?;
            let parsing = item
                .GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING)
                .ok()
                .and_then(catalog::string);
            let path = item
                .GetDisplayName(SIGDN_FILESYSPATH)
                .ok()
                .and_then(catalog::string)
                .and_then(|p| catalog::executable(std::path::Path::new(&p)));
            // AppsFolder may return the AUMID or its fully qualified namespace name.
            let id = item
                .GetDisplayName(SIGDN_PARENTRELATIVEPARSING)
                .ok()
                .and_then(catalog::string);
            let props: IShellItem2 = item.cast()?;
            let key = windows::Win32::Foundation::PROPERTYKEY {
                fmtid: windows::core::GUID::from_u128(0xb9b4b3fc_2b51_4a42_b5d8_324146afcf25),
                pid: 2,
            };
            let path = path.or_else(|| {
                props
                    .GetString(&key)
                    .ok()
                    .and_then(catalog::string)
                    .and_then(|p| catalog::executable(std::path::Path::new(&p)))
            });
            let app = list
                .iter()
                .find(|a| {
                    id.as_ref() == Some(&a.id)
                        || parsing.as_ref() == Some(&a.shell_name)
                        || (path.is_some() && path == a.path)
                })
                .ok_or(windows::Win32::Foundation::E_INVALIDARG)?;
            chosen.push(summary(app));
        }
        Ok(chosen)
    }
}

impl Extension for Apps {
    fn calls(&self) -> &[&'static str] {
        &[
            "apps.pick",
            "computer.applicationIcon",
            "computer.listApplications",
            "computer.prepareApplication",
        ]
    }
    fn start_call(&self, caller: &Caller, name: &str, args: &Value, reply: RendererCall) {
        let apps = self.clone();
        let args = args.clone();
        let name = name.to_owned();
        let hwnd = caller.owner.0 as usize;
        let _ = std::thread::Builder::new()
            .name("computer-apps".into())
            .spawn(move || {
                // SAFETY: all shell namespace and file dialog COM interfaces stay in this worker's STA.
                if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_err() {
                    reply.complete(Err("Windows shell services are unavailable.".into()));
                    return;
                }
                let reply = std::rc::Rc::new(reply);
                let watch = reply.clone();
                let closed = apps.closed.clone();
                let stop = std::rc::Rc::new(move || {
                    !watch.is_active() || closed.load(std::sync::atomic::Ordering::Acquire)
                });
                let result = apps.execute(HWND(hwnd as *mut _), &name, &args, stop);
                // SAFETY: no worker COM objects live across uninitialization.
                unsafe { CoUninitialize() };
                if let Ok(reply) = std::rc::Rc::try_unwrap(reply) {
                    reply.complete(result);
                }
            });
    }
    fn shutdown(&self) {
        self.closed
            .store(true, std::sync::atomic::Ordering::Release);
    }
}
impl Apps {
    fn execute(
        &self,
        owner: HWND,
        name: &str,
        args: &Value,
        stop: std::rc::Rc<dyn Fn() -> bool>,
    ) -> Result<Value, String> {
        if stop() {
            return Err("The requesting window closed.".into());
        }
        match name {
            "apps.pick" => {
                let _claim = self.devices.claim(&[DeviceResource::Dialog])?;
                Ok(json!({"apps":pick(owner,stop).map_err(|e|e.to_string())?}))
            }
            "computer.listApplications" => {
                Ok(json!({"applications":catalog().iter().map(summary).collect::<Vec<_>>()}))
            }
            "computer.applicationIcon" => {
                let icon = resolve(args["bundleId"].as_str().unwrap_or(""))
                    .ok()
                    .and_then(|app| super::imaging::icon(&HSTRING::from(app.shell_name)).ok());
                Ok(json!({"pngBase64":icon}))
            }
            "computer.prepareApplication" => {
                let Some(app) = resolve(args["bundleId"].as_str().unwrap_or("")).ok() else {
                    return Ok(json!({"ok":false,"reason":"notInstalled"}));
                };
                let Some(content) = content(&app, args["label"].as_str().ok_or("Missing label")?)
                else {
                    return Ok(json!({"ok":false,"reason":"unsupported"}));
                };
                if stop() {
                    return Err("The requesting window closed.".into());
                }
                let result = decode(self.service.request(
                    &self.service.endpoint()?,
                    reqwest::Method::POST,
                    "/v1/computer/bindings",
                    Some(&json!({"content":content})),
                )?)?;
                Ok(
                    json!({"ok":true,"bindingId":result["binding"]["bindingId"],"revision":result["binding"]["revision"]}),
                )
            }
            _ => Err("Unknown application call".into()),
        }
    }
}
