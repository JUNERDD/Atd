use std::{os::windows::ffi::OsStrExt, path::Path};

use webview2_com::{
    CoreWebView2CustomSchemeRegistration, CoreWebView2EnvironmentOptions,
    CreateCoreWebView2CompositionControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, Microsoft::Web::WebView2::Win32::*,
};
use windows::{
    Win32::Foundation::{E_FAIL, E_INVALIDARG, HWND},
    core::{Error, HSTRING, Interface, PCWSTR, Result},
};

use crate::request_gate::{app_origin, valid_runtime_id};

pub fn create_renderer_environment(
    data_path: &Path,
    complete: impl FnOnce(Result<ICoreWebView2Environment>) + 'static,
) -> Result<()> {
    let origin = ai_win_core::relay::path::RENDERER_ORIGIN;
    let registrations = vec![
        registration("ai-app", &[origin])?,
        registration("ai-view", &[origin])?,
    ];
    create_environment(
        &data_path.join("webview2").join("renderer"),
        registrations,
        complete,
    )
}

pub fn create_user_app_environment(
    data_path: &Path,
    app_id: &str,
    complete: impl FnOnce(Result<ICoreWebView2Environment>) + 'static,
) -> Result<()> {
    if !valid_runtime_id(app_id) {
        return Err(Error::from(E_INVALIDARG));
    }
    let origin = app_origin(app_id);
    let scheme = registration("ai-userapp", &[&origin])?;
    // AllowedOrigins is environment-wide. A store per app avoids granting every profile the
    // authority of another app when both browser processes run at once.
    let directory = data_path.join("webview2").join("user-apps").join(app_id);
    create_environment(&directory, vec![scheme], complete)
}

fn registration(name: &str, origins: &[&str]) -> Result<ICoreWebView2CustomSchemeRegistration> {
    let scheme: ICoreWebView2CustomSchemeRegistration =
        CoreWebView2CustomSchemeRegistration::new(name.to_owned()).into();
    let origins = origins
        .iter()
        .copied()
        .map(HSTRING::from)
        .collect::<Vec<_>>();
    let pointers = origins
        .iter()
        .map(|origin| PCWSTR(origin.as_ptr()))
        .collect::<Vec<_>>();
    // SAFETY: The backing strings stay valid through SetAllowedOrigins, which copies them.
    unsafe {
        scheme.SetTreatAsSecure(true)?;
        scheme.SetHasAuthorityComponent(true)?;
        scheme.SetAllowedOrigins(pointers.len() as u32, pointers.as_ptr())?;
    }
    Ok(scheme)
}

fn create_environment(
    folder: &Path,
    registrations: Vec<ICoreWebView2CustomSchemeRegistration>,
    complete: impl FnOnce(Result<ICoreWebView2Environment>) + 'static,
) -> Result<()> {
    let folder = folder
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let options = CoreWebView2EnvironmentOptions::default();
    // SAFETY: The options object is exclusively owned before exposure to WebView2. The crate's
    // fixed EnvironmentOptions4 adapter supplies the correct COM registration-array ABI.
    unsafe { options.set_scheme_registrations(registrations.into_iter().map(Some).collect()) };
    let options: ICoreWebView2EnvironmentOptions = options.into();
    let handler =
        CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
            complete(status.and_then(|_| env.ok_or_else(|| Error::from(E_FAIL))));
            Ok(())
        }));
    // SAFETY: Called on the WebView2 STA. The folder string and interfaces live through the call.
    unsafe {
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            PCWSTR(folder.as_ptr()),
            &options,
            &handler,
        )
    }
}

pub type CompositionController = (ICoreWebView2CompositionController, ICoreWebView2Controller);

pub fn create_renderer_controller(
    environment: &ICoreWebView2Environment,
    hwnd: HWND,
    complete: impl FnOnce(Result<CompositionController>) + 'static,
) -> Result<()> {
    let env: ICoreWebView2Environment3 = environment.cast()?;
    let handler = controller_callback(complete);
    // SAFETY: The owner creates and pumps hwnd on this WebView2 STA.
    unsafe { env.CreateCoreWebView2CompositionController(hwnd, &handler) }
}

pub fn create_user_app_controller(
    environment: &ICoreWebView2Environment,
    hwnd: HWND,
    profile_name: &str,
    complete: impl FnOnce(Result<CompositionController>) + 'static,
) -> Result<()> {
    if !valid_runtime_id(profile_name) {
        return Err(Error::from(E_INVALIDARG));
    }
    let env: ICoreWebView2Environment10 = environment.cast()?;
    let handler = controller_callback(complete);
    // SAFETY: The owner creates and pumps hwnd on this WebView2 STA. WebView2 copies the name.
    unsafe {
        let options = env.CreateCoreWebView2ControllerOptions()?;
        options.SetProfileName(&HSTRING::from(profile_name))?;
        env.CreateCoreWebView2CompositionControllerWithOptions(hwnd, &options, &handler)
    }
}

fn controller_callback(
    complete: impl FnOnce(Result<CompositionController>) + 'static,
) -> ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler {
    CreateCoreWebView2CompositionControllerCompletedHandler::create(Box::new(
        move |status, comp| {
            let result = status.and_then(|_| {
                let comp = comp.ok_or_else(|| Error::from(E_FAIL))?;
                let control = comp.cast()?;
                Ok((comp, control))
            });
            complete(result);
            Ok(())
        },
    ))
}

pub fn delete_user_app_profile(profile: &ICoreWebView2Profile) -> Result<()> {
    let profile: ICoreWebView2Profile8 = profile.cast()?;
    // SAFETY: This profile belongs to a User App controller on the calling STA.
    unsafe { profile.Delete() }
}
