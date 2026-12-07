use super::*;
use std::{
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};

fn submitted_picks() -> Vec<Value> {
    let fixture = Fixture::new();
    let (link, rx) = fixture.connect(&fixture.secret);
    let button = json!({"selector":"body > main > button:nth-of-type(2)","label":"button Save draft","text":"Save draft"});
    let paragraph =
        json!({"selector":"body > main > p","label":"paragraph","text":"Fixture notes"});
    for (request, task, run, picks) in [
        ("first-pick", None, FIRST, json!([button, paragraph])),
        ("reply-pick", Some(TASK), SECOND, json!([paragraph])),
    ] {
        let mut frame = ask(request, task, "https://example.invalid/fixture");
        frame["elements"] = picks.clone();
        fixture.channel.receive(&link, frame).unwrap();
        assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], run);
        let bodies = fixture.backend.submitted();
        let body = bodies.last().unwrap();
        assert_eq!(body["page"]["elements"], picks);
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
    let valid = json!({"selector":"p","label":"paragraph","text":"Fixture"});
    for (url, picks) in [
        ("", json!([valid])),
        (
            "https://example.invalid/",
            json!([{"selector":"input[value=x]","label":"entry","text":""}]),
        ),
        (
            "https://example.invalid/",
            json!([{"selector":"button","label":"Save","text":"","value":"fixture"}]),
        ),
        ("https://example.invalid/", json!(vec![valid.clone(); 6])),
        (
            "https://example.invalid/",
            json!([{"selector":"p","label":"x".repeat(301),"text":""}]),
        ),
    ] {
        let mut frame = ask("invalid-pick", None, url);
        frame["elements"] = picks;
        fixture.channel.receive(&link, frame).unwrap();
        take(&rx, |v| {
            v["t"] == "ask.failed" && v["requestId"] == "invalid-pick"
        });
    }
    assert!(fixture.backend.submitted().is_empty());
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
        let mut frame = ask("over-limit", None, "");
        frame["text"] = json!(format!("{boundary}x"));
        fixture.channel.receive(&link, frame).unwrap();
        assert_eq!(take(&rx, |v| v["t"] == "ask.failed")["reason"], "tooLong");
        assert!(fixture.backend.submitted().is_empty());

        let mut frame = ask("at-limit", None, "");
        frame["text"] = json!(boundary);
        fixture.channel.receive(&link, frame).unwrap();
        assert_eq!(take(&rx, |v| v["t"] == "ask.accepted")["runId"], FIRST);
        assert_eq!(fixture.backend.submitted()[0]["input"]["text"], boundary);
    }
}
