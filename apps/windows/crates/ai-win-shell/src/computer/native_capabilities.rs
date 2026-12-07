use ai_win_driver_kit::DriverRoute;
use serde_json::{Value, json};

pub(super) fn native_profile() -> Value {
    json!({"engine":"atd","engineVersion":"2","os":"Windows","arch":if cfg!(target_arch="aarch64"){"arm64"}else{"x86_64"},
        "targetKinds":["native"],"actions":["setValue","clear","press","scroll","click","type","key","wait"],"effects":["read","input","click","invoke","submit"],
        "delivery":["background","foreground"],"affectsSystemInput":true,"qualification":"unqualified","evidence":"Attended, user-selected Windows UI Automation window."})
}

pub(super) fn capabilities(routes: &[DriverRoute], allow_foreground: bool) -> Value {
    let mut items = [
        ("press", DriverRoute::AxAction),
        ("setValue", DriverRoute::AxText),
        ("clear", DriverRoute::AxText),
        ("scroll", DriverRoute::AxScroll),
        ("click", DriverRoute::Pointer),
        ("key", DriverRoute::Keys),
        ("type", DriverRoute::Text),
    ]
    .into_iter()
    .filter_map(|(action, route)| {
        if !routes.contains(&route) {
            return None;
        }
        let foreground = matches!(
            route,
            DriverRoute::Pointer | DriverRoute::Text | DriverRoute::Keys
        );
        if foreground && !allow_foreground {
            return None;
        }
        Some(json!({"action":action,"locate":["element","semantic"],
                "delivery":[if foreground{"foreground"}else{"background"}],
                "routes":[if foreground{"events"}else{"accessibility"}],"verified":false}))
    })
    .collect::<Vec<_>>();
    // Reaching this point required a verified driver with working UIA. A final
    // wait reads a new snapshot and never claims foreground input.
    items.push(
        json!({"action":"wait","locate":["element","semantic"],"delivery":["background"],
        "routes":["accessibility"],"verified":false}),
    );
    json!(items)
}
