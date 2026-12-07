use super::{Overlay, media};
use std::rc::{Rc, Weak};
use webview2_com::{
    CoTaskMemPWSTR, DownloadStartingEventHandler, LaunchingExternalUriSchemeEventHandler,
    Microsoft::Web::WebView2::Win32::*, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler,
    WebMessageReceivedEventHandler, WebResourceRequestedEventHandler,
};
use windows::{
    Win32::UI::Shell::SHCreateMemStream,
    core::{HSTRING, Interface, PWSTR, Result, w},
};

const ENTRY: &str = "https://atd-overlay.invalid/card";
const SCRIPT: &str = "https://atd-overlay.invalid/surface.js";
const STYLE: &str = "https://atd-overlay.invalid/surface.css";
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; img-src 'self'; media-src 'self'; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
const HTML: &[u8] = include_bytes!("../../../../../../../desktop/windows-overlay.html");
const CSS: &[u8] = include_bytes!("../../../../../../../desktop/src/windows-surfaces/surface.css");

fn string(get: impl FnOnce(*mut PWSTR) -> Result<()>) -> Result<String> {
    let mut output = PWSTR::null();
    let result = get(&mut output);
    let text = CoTaskMemPWSTR::from(output);
    result?;
    Ok(text.to_string())
}

pub(super) fn attach(
    env: &ICoreWebView2Environment,
    web: &ICoreWebView2,
    surface: Option<&'static [u8]>,
    markdown: Option<&'static [u8]>,
    owner: Weak<Overlay>,
    message: Rc<dyn Fn(String)>,
    failed: impl Fn() + 'static,
) -> Result<()> {
    let env = env.clone();
    // SAFETY: All interfaces, callbacks and allocations are used on the controller's owning STA.
    unsafe {
        let settings = web.Settings()?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsBuiltInErrorPageEnabled(false)?;
        settings.SetIsWebMessageEnabled(true)?;
        settings
            .cast::<ICoreWebView2Settings4>()?
            .SetIsGeneralAutofillEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings4>()?
            .SetIsPasswordAutosaveEnabled(false)?;
        let mut token = 0;
        web.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, _| {
                failed();
                Ok(())
            })),
            &mut token,
        )?;
        let first = std::cell::Cell::new(true);
        web.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let allow = string(|out| args.Uri(out)).is_ok_and(|s| s == ENTRY)
                        && first.replace(false);
                    args.SetCancel(!allow)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        web.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        let denied = env.CreateWebResourceResponse(
            None,
            403,
            w!("Forbidden"),
            w!("Cache-Control: no-store"),
        )?;
        let resource = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            args.SetResponse(&denied)?;
            let Some(view) = owner.upgrade().filter(|view| view.current()) else {
                return Ok(());
            };
            let request = args.Request()?;
            let method = string(|out| request.Method(out))?;
            let url = string(|out| request.Uri(out))?;
            if url == media::URL && matches!(method.as_str(), "GET" | "HEAD") {
                if view.visible.get()
                    && let Some(media) = view.media.borrow().as_ref()
                {
                    let headers = request.Headers()?;
                    let range = string(|out| headers.GetHeader(w!("Range"), out))
                        .ok()
                        .filter(|v| !v.is_empty());
                    args.SetResponse(&media.response(&env, &method, range.as_deref())?)?;
                }
                return Ok(());
            }
            if method != "GET" {
                return Ok(());
            }
            let (bytes, mime) = match url.as_str() {
                ENTRY => (HTML, "text/html; charset=utf-8"),
                SCRIPT => {
                    let Some(bytes) = surface else { return Ok(()) };
                    (bytes, "application/javascript; charset=utf-8")
                }
                STYLE => (CSS, "text/css; charset=utf-8"),
                "https://atd-overlay.invalid/markdown.js" => {
                    let Some(bytes) = markdown else { return Ok(()) };
                    (bytes, "application/javascript; charset=utf-8")
                }
                _ => return Ok(()),
            };
            let body = SHCreateMemStream(Some(bytes));
            let headers = HSTRING::from(format!(
                "Content-Type: {mime}\r\nContent-Security-Policy: {CSP}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer"
            ));
            args.SetResponse(&env.CreateWebResourceResponse(
                body.as_ref(),
                200,
                w!("OK"),
                &headers,
            )?)
        }));
        web.add_WebResourceRequested(&resource, &mut token)?;
        web.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                if let (Some(sender), Some(args)) = (sender, args)
                    && string(|p| sender.Source(p))? == ENTRY
                    && string(|p| args.Source(p))? == ENTRY
                {
                    let json = string(|p| args.WebMessageAsJson(p))?;
                    if json.len() <= 32 * 1024 {
                        message(json);
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.Navigate(&HSTRING::from(ENTRY))
    }
}
