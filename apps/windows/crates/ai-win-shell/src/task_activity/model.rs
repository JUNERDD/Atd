use ai_win_core::bridge::generated::task_activity::{
    TaskActivityGrantWire as Grant, TaskActivityRequestWire as Request, TaskActivityRunWire as Run,
    TaskActivityRunWireStatus as Status, TaskActivitySnapshotWire as Snapshot,
};
use serde_json::{Value, json};

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(super) struct RunKey {
    pub task: String,
    pub run: String,
}

impl RunKey {
    pub(super) fn of(run: &Run) -> Self {
        Self {
            task: run.task_id.0.clone(),
            run: run.run_id.0.clone(),
        }
    }

    pub(super) fn matches(&self, run: &Run) -> bool {
        self.task == run.task_id.0 && self.run == run.run_id.0
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(super) struct Proof {
    pub run: RunKey,
    pub id: String,
    pub revision: i64,
}

impl Proof {
    pub(super) fn of(run: &Run, request: &Request) -> Self {
        let (id, revision) = identity(request);
        Self {
            run: RunKey::of(run),
            id: id.to_owned(),
            revision,
        }
    }

    pub(super) fn find<'a>(&self, snapshot: &'a Snapshot) -> Option<&'a Request> {
        let run = snapshot
            .runs
            .iter()
            .find(|run| self.run.matches(run) && can_stop(run.status))?;
        run.requests
            .0
            .iter()
            .find(|request| identity(request) == (self.id.as_str(), self.revision))
    }

    pub(super) fn body(
        &self,
        snapshot: &Snapshot,
        decision: &Decision,
        input: Option<&str>,
    ) -> Option<Value> {
        let answer = match (self.find(snapshot)?, decision) {
            (Request::Input(request), Decision::Option(index)) if can_answer(request) => {
                json!({"answer": request.options.0.get(*index)?.0})
            }
            (Request::Input(request), Decision::Reply) if can_answer(request) => {
                let text = input?.trim();
                if text.is_empty() || text.encode_utf16().count() > 4096 {
                    return None;
                }
                json!({"answer": text})
            }
            (Request::Input(request), Decision::Skip) if can_answer(request) => {
                json!({"skipped": true})
            }
            (Request::Confirmation(request), Decision::AllowOnce) if full_approval(request) => {
                json!({"decision": "once"})
            }
            (Request::Confirmation(_), Decision::Decline) => json!({"decision": "declined"}),
            _ => return None,
        };
        Some(json!({"requestId": self.id, "revision": self.revision, "answer": answer}))
    }
}

fn identity(request: &Request) -> (&str, i64) {
    match request {
        Request::Input(request) => (request.request_id.0.as_str(), request.revision.0.0),
        Request::Confirmation(request) => (request.request_id.0.as_str(), request.revision.0.0),
    }
}

pub(super) fn can_answer(
    request: &ai_win_core::bridge::generated::task_activity::TaskActivityRequestWireInput,
) -> bool {
    request.view_call_id.is_none() && request.title.0.chars().count() <= 1500
}

pub(super) fn full_approval(
    request: &ai_win_core::bridge::generated::task_activity::TaskActivityRequestWireConfirmation,
) -> bool {
    // The compact card can describe ordinary tool and file approvals in full. Computer access,
    // plugin permissions, clipped details, and flagged requests retain the conversation's
    // complete review surface. They can still be declined from here.
    !request.detail_clipped
        && !request.detail.0.trim().is_empty()
        && request.detail.0.chars().count() <= 1400
        && request.review.is_none()
        && request.forced_by.is_none()
        && matches!(request.scope, Grant::File(_) | Grant::Tool(_))
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum Decision {
    Option(usize),
    Reply,
    Skip,
    AllowOnce,
    Decline,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(super) enum Page {
    #[default]
    Overview,
    Next(usize),
    Run(RunKey),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Close,
    Browse(Page),
    Open(RunKey),
    Stop(RunKey),
    Respond(Proof, Decision),
}

pub(super) fn can_stop(status: Status) -> bool {
    matches!(
        status,
        Status::Queued | Status::Running | Status::AwaitingInput | Status::AwaitingConfirmation
    )
}

pub(super) fn terminal(status: Status) -> bool {
    !can_stop(status) && status != Status::Stopping
}

pub(super) fn summary_key(status: Status, waiting: bool) -> &'static str {
    match status {
        Status::Stopping => "taskActivity.stopping",
        Status::Completed => "taskActivity.completed",
        Status::Stopped | Status::Cancelled => "taskActivity.stopped",
        Status::Failed | Status::Interrupted | Status::Unknown => "taskActivity.failed",
        _ if waiting => "taskActivity.waiting",
        Status::Queued => "taskActivity.detail.starting",
        _ => "taskActivity.running",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(revision: u64) -> Snapshot {
        serde_json::from_value(json!({
            "serviceId":"fixture-service","epoch":1,"revision":revision,"hostState":"ready",
            "runs":[{"taskId":"fixture-task","runId":"fixture-run","title":"Example","source":"conversation",
                "provider":"fixture","status":"awaiting_input","startedAt":"1","updatedAt":"2","requests":[
                    {"kind":"input","requestId":"q","revision":revision,"createdAt":"1",
                     "title":"Pick","options":[" full suggestion "]}
                ]}]
        })).unwrap()
    }

    #[test]
    fn answers_only_the_exact_current_run_and_request_revision() {
        let first = snapshot(1);
        let proof = Proof::of(&first.runs[0], &first.runs[0].requests.0[0]);
        assert_eq!(
            proof.body(&first, &Decision::Option(0), None).unwrap()["answer"]["answer"],
            " full suggestion ",
        );
        assert!(
            proof
                .body(&snapshot(2), &Decision::Reply, Some("answer"))
                .is_none()
        );
        assert!(proof.body(&first, &Decision::Decline, None).is_none());
        assert!(proof.body(&first, &Decision::Option(3), None).is_none());
        assert!(proof.body(&first, &Decision::Reply, Some("   ")).is_none());
        assert!(
            proof
                .body(&first, &Decision::Reply, Some(&"🌎".repeat(2049)))
                .is_none()
        );
    }

    #[test]
    fn stopped_and_superseded_runs_cannot_be_stopped_or_answered() {
        let mut snapshot = snapshot(1);
        let old = Proof::of(&snapshot.runs[0], &snapshot.runs[0].requests.0[0]);
        assert!(can_stop(Status::AwaitingInput));
        assert!(!can_stop(Status::Stopping));
        assert!(terminal(Status::Stopped));
        snapshot.runs[0].run_id.0 = "new-run".into();
        assert!(
            old.body(&snapshot, &Decision::Reply, Some("answer"))
                .is_none()
        );
    }
    #[test]
    fn clipped_or_view_bound_requests_stay_in_the_full_task() {
        let mut fixture = snapshot(1);
        let Request::Input(question) = &mut fixture.runs[0].requests.0[0] else {
            panic!("expected input");
        };
        question.title.0 = "a".repeat(1501);
        let proof = Proof::of(&fixture.runs[0], &fixture.runs[0].requests.0[0]);
        assert!(proof.body(&fixture, &Decision::Skip, None).is_none());
        assert!(
            proof
                .body(&fixture, &Decision::Reply, Some("text"))
                .is_none()
        );
        fixture.runs[0].requests.0[0] = serde_json::from_value(json!({
            "kind":"input","requestId":"q","revision":1,"createdAt":"1","title":"Use view",
            "options":["option"],"viewCallId":"fixture-view",
        }))
        .unwrap();
        assert!(proof.body(&fixture, &Decision::Option(0), None).is_none());
    }

    #[test]
    fn only_complete_ordinary_approvals_can_grant_access_from_the_card() {
        let mut fixture = snapshot(1);
        fixture.runs[0].requests.0[0] = serde_json::from_value(json!({
            "kind":"confirmation","requestId":"p","revision":1,"createdAt":"1",
            "title":"Read file","detail":"Read sample.txt","detailClipped":false,
            "scope":{"kind":"file","tool":"read","location":"inside"},"askAlways":false,
        }))
        .unwrap();
        let proof = Proof::of(&fixture.runs[0], &fixture.runs[0].requests.0[0]);
        assert_eq!(
            proof.body(&fixture, &Decision::AllowOnce, None).unwrap()["answer"]["decision"],
            "once"
        );
        let Request::Confirmation(request) = &mut fixture.runs[0].requests.0[0] else {
            panic!("expected confirmation");
        };
        request.detail_clipped = true;
        assert!(proof.body(&fixture, &Decision::AllowOnce, None).is_none());
        assert_eq!(
            proof.body(&fixture, &Decision::Decline, None).unwrap()["answer"]["decision"],
            "declined"
        );
    }
}
