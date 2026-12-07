#[cfg(feature = "win11-widgets-board")]
#[path = "board_provider/recovery.rs"]
mod board_recovery;
#[path = "presentation/format.rs"]
mod format;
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
