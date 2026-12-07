use super::presentation::{ACTION, route};
use std::rc::Rc;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::*, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, NewWindowRequestedEventHandler,
};
use windows::core::{HSTRING, PWSTR, Result};

pub(super) type Loaded = Rc<dyn Fn(&ICoreWebView2, bool)>;

pub fn configure(
    controller: &ICoreWebView2Controller,
    open: Option<Rc<dyn Fn(String)>>,
    loaded: Loaded,
) -> Result<ICoreWebView2> {
    // SAFETY: All controls and event cookies belong to this new card's own controller and STA.
    unsafe {
        let web = controller.CoreWebView2()?;
        let settings = web.Settings()?;
        settings.SetIsScriptEnabled(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        let block = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let address = uri.to_string();
            windows::Win32::System::Com::CoTaskMemFree(Some(uri.as_ptr().cast()));
            let address = address.unwrap_or_default();
            if address == "about:blank" {
                return Ok(());
            }
            args.SetCancel(true)?;
            let mut gesture = windows_core::BOOL(0);
            args.IsUserInitiated(&mut gesture)?;
            if !gesture.as_bool() {
                return Ok(());
            }
            if let Some(open) = open.as_ref()
                && let Some(destination) = action(&address)
            {
                open(destination);
            }
            Ok(())
        }));
        let popups = NewWindowRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                args.SetHandled(true)?;
            }
            Ok(())
        }));
        let complete = NavigationCompletedEventHandler::create(Box::new(move |web, args| {
            if let Some(web) = web {
                let mut success = windows_core::BOOL(0);
                if let Some(args) = args {
                    args.IsSuccess(&mut success)?;
                }
                loaded(&web, success.as_bool());
            }
            Ok(())
        }));
        web.add_NavigationStarting(&block, &mut 0)?;
        web.add_NewWindowRequested(&popups, &mut 0)?;
        web.add_NavigationCompleted(&complete, &mut 0)?;
        Ok(web)
    }
}

fn action(address: &str) -> Option<String> {
    let raw = address.strip_prefix(ACTION)?.strip_prefix('?')?;
    let mut parts = url::form_urlencoded::parse(raw.as_bytes());
    let (key, value) = parts.next()?;
    (key == "route" && parts.next().is_none() && route(&value)).then(|| value.into_owned())
}

pub fn navigate(view: &ICoreWebView2, document: &str) -> Result<()> {
    // SAFETY: WebView2 copies the owned HTML while it is used on its STA.
    unsafe { view.NavigateToString(&HSTRING::from(document)) }
}
