mod board_provider {
    mod recovery;
    mod state;

    #[test]
    fn malformed_persisted_board_state_degrades_slot_to_none_and_heals_without_blocking_reporting()
    {
        use ai_win_core::bridge::generated::widgets::{WidgetCatalogAppAppId, WidgetDeclId};
        use recovery::{Action, OPEN_TIMEOUT, Publication, Sighting, action, can_report, snapshot};
        use state::{Published, Selection, read_state, surveyed_state};
        use std::time::Instant;

        let healthy = Published {
            selection: Some(Selection {
                app: WidgetCatalogAppAppId::try_from("app-0123456789".to_owned()).unwrap(),
                widget: WidgetDeclId::try_from("recent-notes".to_owned()).unwrap(),
            }),
            route: "/notes/1".into(),
        };
        let valid_json = serde_json::to_string(&healthy).unwrap();

        for malformed in [
            "{corrupt-json",
            r#"{"selection":{"app":"app-0123456789","widget":"recent-notes"},"route":"//evil.invalid"}"#,
            r#"{"selection":{"app":"com.legacy.invalid","widget":"recent-notes"},"route":"/"}"#,
            r#"{"selection":{"app":"","widget":"recent-notes"},"route":"/"}"#,
            &"x".repeat(2049),
        ] {
            assert_eq!(read_state(malformed), None);
            assert_eq!(surveyed_state(malformed), None);

            let observed = snapshot(
                [
                    Ok::<_, &'static str>(("slot-healthy", surveyed_state(&valid_json))),
                    Ok(("slot-malformed", surveyed_state(malformed))),
                    Ok(("slot-empty", surveyed_state(""))),
                ],
                || "duplicate or excess widget slots",
            )
            .expect("malformed CustomState must not abort Board survey");

            assert_eq!(observed.get("slot-healthy"), Some(&Some(healthy.clone())));
            assert_eq!(observed.get("slot-malformed"), Some(&None));
            assert_eq!(observed.get("slot-empty"), Some(&None));

            let confirmed = true;
            assert!(can_report(Some(true), confirmed));

            let mut degraded = Publication::default();
            degraded.observe(Sighting::Surveyed(observed["slot-malformed"].clone()));
            assert!(!degraded.needs_survey());
            assert_eq!(degraded.current(), None);
            assert!(degraded.may_update(true, confirmed));

            let now = Instant::now();
            assert_eq!(
                action(
                    confirmed,
                    false,
                    degraded.current(),
                    &healthy,
                    now,
                    now + OPEN_TIMEOUT,
                ),
                Action::Reject
            );

            degraded = Publication::Verified(Some(healthy.clone()));
            assert_eq!(degraded.current(), Some(&healthy));
            assert_eq!(
                action(
                    confirmed,
                    false,
                    degraded.current(),
                    &healthy,
                    now,
                    now + OPEN_TIMEOUT,
                ),
                Action::Open
            );
        }
    }
}
#[path = "presentation/format.rs"]
mod format;
mod presentation {
    pub use super::format::route;
}
#[cfg(feature = "win11-widgets-board")]
#[path = "board_provider/projection.rs"]
mod projection;
#[path = "report_retry.rs"]
mod report_retry;
#[path = "presentation/symbols.rs"]
mod symbols;
#[path = "presentation/tree.rs"]
mod tree;
#[path = "widget_files.rs"]
mod widget_files;

use format::{escape, link};
use serde_json::json;

#[test]
fn layered_widgets_preserve_all_nine_alignment_positions() {
    for (name, axes) in [
        ("topLeading", ("start", "start")),
        ("top", ("start", "center")),
        ("topTrailing", ("start", "end")),
        ("leading", ("center", "start")),
        ("center", ("center", "center")),
        ("trailing", ("center", "end")),
        ("bottomLeading", ("end", "start")),
        ("bottom", ("end", "center")),
        ("bottomTrailing", ("end", "end")),
    ] {
        assert_eq!(tree::alignment(Some(name)), axes);
        let mut doc = String::new();
        tree::render(
            &mut doc,
            &json!({"type":"zstack","alignment":name,"children":[]}),
            &mut |_| None,
            0,
        );
        assert!(doc.contains(&format!("--vertical:{};--horizontal:{}", axes.0, axes.1)));
    }
}

#[test]
fn gauges_assets_symbols_and_routes_obey_the_validated_tree() {
    let mut doc = String::new();
    let view = json!({"type":"vstack","children":[
        {"type":"gauge","value":5,"max":10,"style":"circular","color":"warning","label":"Gauge"},
        {"type":"gauge","value":3,"max":4,"style":"linear","color":"destructive"},
        {"type":"image","src":"art/synthetic.png","width":36,"height":21,"contentMode":"fill"},
        {"type":"symbol","name":"cloud.sun.rain.fill","size":18},
        {"type":"link","route":"/item/1?tab=notes","child":{"type":"text","text":"<bad>"}},
        {"type":"link","route":"//fixture.invalid/","child":{"type":"text","text":"exit"}}
    ]});
    tree::render(
        &mut doc,
        &view,
        &mut |path| {
            assert_eq!(path, "art/synthetic.png");
            Some("data:image/png;base64,QQ==".into())
        },
        0,
    );
    assert!(doc.contains("stroke-dasharray='50 100'"));
    assert!(doc.contains("<progress aria-label='' value='75'"));
    assert!(doc.contains("color:var(--warning)"));
    assert!(doc.contains("color:var(--destructive)"));
    assert!(doc.contains("class='fixed-image'"));
    assert!(doc.contains("width='36' height='21' style='object-fit:cover'"));
    assert!(doc.contains("M12 2v2"));
    assert!(doc.contains("route=%2Fitem%2F1%3Ftab%3Dnotes"));
    assert!(doc.contains("&lt;bad&gt;"));
    assert!(!doc.contains("fixture.invalid"));
}
