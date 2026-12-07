use super::*;
use ai_win_chrome_host::k2::PickedElement;
use std::{
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};

fn pick(selector: &str, label: &str, text: &str) -> PickedElement {
    PickedElement {
        selector: selector.into(),
        label: label.into(),
        text: text.into(),
    }
}

fn submitted_picks() -> Vec<Value> {
    let fixture = Fixture::new();
    let (link, rx) = fixture.connect(&fixture.secret);
    let button = pick(
        "body > main > button:nth-of-type(2)",
        "button Save draft",
        "Save draft",
    );
    let paragraph = pick("body > main > p", "paragraph", "Fixture notes");
    for (request, task, run, picks) in [
        ("first-pick", None, FIRST, vec![button, paragraph.clone()]),
        ("reply-pick", Some(TASK), SECOND, vec![paragraph]),
    ] {
        let mut payload = ask_payload(request, task, "https://example.invalid/fixture");
        payload.elements = Some(picks.clone());
        fixture
            .channel
            .receive(&link, K2InboundFrame::Ask(Box::new(payload)))
            .unwrap();
        assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], run);
        let bodies = fixture.backend.submitted();
        let body = bodies.last().unwrap();
        assert_eq!(
            body["page"]["elements"],
            serde_json::to_value(&picks).unwrap()
        );
        assert_eq!(body["input"]["text"], "A selected question");
        assert_eq!(body["taskId"].as_str(), task);
        fixture.activity(1, bodies.len() as u64, run, "completed");
        view(&rx, run, "done");
    }
    fixture.backend.submitted()
}

#[test]
fn picked_descriptions_reach_both_the_new_task_and_the_reply_in_order() {
    assert_eq!(submitted_picks().len(), 2);
}

#[test]
fn malformed_or_unattached_descriptions_do_not_reach_http() {
    let fixture = Fixture::new();
    let (link, rx) = fixture.connect(&fixture.secret);
    let valid = pick("p", "paragraph", "Fixture");
    for (url, picks) in [
        ("", vec![valid.clone()]),
        ("https://example.invalid/", Vec::new()),
        (
            "https://example.invalid/",
            vec![pick("input[value=x]", "entry", "")],
        ),
        ("https://example.invalid/", vec![valid; 6]),
        (
            "https://example.invalid/",
            vec![pick("p", &"x".repeat(301), "")],
        ),
    ] {
        let mut payload = ask_payload("invalid-pick", None, url);
        payload.elements = Some(picks);
        fixture
            .channel
            .receive(&link, K2InboundFrame::Ask(Box::new(payload)))
            .unwrap();
        take(&rx, |v| {
            v["t"] == "ask.failed" && v["requestId"] == "invalid-pick"
        });
    }
    assert!(fixture.backend.submitted().is_empty());
    // Extra wire fields such as form values are dropped at deserialization and never reach HTTP.
    let decoded: PickedElement = serde_json::from_value(
        json!({"selector":"button","label":"Save","text":"","value":"fixture"}),
    )
    .unwrap();
    assert!(
        serde_json::to_value(&decoded)
            .unwrap()
            .get("value")
            .is_none()
    );
}

#[test]
#[ignore = "requires the workspace Node version and installed service dependencies"]
fn real_service_reads_picked_descriptions_only_as_this_runs_page_material() {
    let cwd = std::env::current_dir().unwrap();
    let node_fixture =
        "apps/windows/crates/ai-win-shell/src/computer/chrome/fixtures/asked-page-service.mjs";
    let root = cwd
        .ancestors()
        .find(|path| path.join(node_fixture).is_file())
        .map(PathBuf::from)
        .unwrap();
    let mut child = Command::new("node")
        .current_dir(root)
        .args([
            "--experimental-transform-types",
            "--import",
            "./packages/agent-contracts/test/register-source.mjs",
            node_fixture,
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin
        .write_all(&serde_json::to_vec(&submitted_picks()).unwrap())
        .unwrap();
    drop(stdin);
    assert!(child.wait().unwrap().success());
}

#[test]
fn prompts_use_the_service_utf16_limit_and_report_too_long_to_the_asking_surface() {
    for scalar in ["a", "中", "🟢"] {
        let fixture = Fixture::new();
        let (link, rx) = fixture.connect(&fixture.secret);
        let boundary = scalar.repeat(100_000 / scalar.encode_utf16().count());
        let mut over = ask_payload("over-limit", None, "");
        over.text = format!("{boundary}x");
        fixture
            .channel
            .receive(&link, K2InboundFrame::Ask(Box::new(over)))
            .unwrap();
        assert_eq!(take(&rx, |v| v["t"] == "ask.failed")["reason"], "tooLong");
        assert!(fixture.backend.submitted().is_empty());

        let mut at_limit = ask_payload("at-limit", None, "");
        at_limit.text = boundary.clone();
        fixture
            .channel
            .receive(&link, K2InboundFrame::Ask(Box::new(at_limit)))
            .unwrap();
        assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], FIRST);
        assert_eq!(fixture.backend.submitted()[0]["input"]["text"], boundary);
    }
}
