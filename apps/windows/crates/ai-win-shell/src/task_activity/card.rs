use crate::app::module_windows::overlays::{ActivityGroup, ActivityRow, Button, Card, Input};
use ai_win_core::{
    bridge::generated::task_activity::{
        TaskActivityGrantWire as Grant, TaskActivityGrantWireFileLocation as Location,
        TaskActivityGrantWireFileTool as FileTool, TaskActivityGrantWireToolTool as Tool,
        TaskActivityRequestWire as Request, TaskActivityRunWire as Run,
        TaskActivityRunWireStep as Step, TaskActivitySnapshotWire as Snapshot,
    },
    localization::Locale,
};
use std::collections::HashSet;

use super::model::{
    Action, Decision, Page, Proof, RunKey, can_answer, can_stop, full_approval, summary_key,
    terminal,
};

const PAGE_SIZE: usize = 4;

pub(super) struct Presentation {
    pub card: Card,
    pub input: Option<Input>,
    pub actions: Vec<Action>,
    pub groups: Vec<ActivityGroup>,
    pub height: i32,
}

pub(super) struct Content<'a> {
    pub snapshot: Option<&'a Snapshot>,
    pub page: &'a Page,
    pub locale: Locale,
    pub online: bool,
    pub busy: bool,
    pub note: Option<&'static str>,
    pub read: &'a HashSet<RunKey>,
    pub answered: &'a HashSet<Proof>,
    pub stopping: &'a HashSet<RunKey>,
}

pub(super) fn present(content: Content<'_>) -> Presentation {
    let close = Action::Close;
    let mut view = Presentation::new(text(content.locale, "taskActivity.title"), 240);
    if let Some(note) = content.note {
        view.line(text(content.locale, note));
        view.line("");
    }
    if !content.online {
        view.line(text(content.locale, "taskActivity.disconnectedNote"));
        view.button(content.locale, "taskActivity.close", close, false);
    } else if !details(&mut view, &content) {
        overview(&mut view, &content);
        view.button(content.locale, "taskActivity.close", close, false);
    }
    view
}

fn overview(view: &mut Presentation, content: &Content<'_>) {
    let locale = content.locale;
    let mut runs: Vec<_> = content
        .snapshot
        .into_iter()
        .flat_map(|snapshot| &snapshot.runs)
        .filter(|run| !content.read.contains(&RunKey::of(run)))
        .collect();
    runs.sort_by_key(|run| (terminal(run.status), run.requests.0.is_empty()));
    let index = match content.page {
        Page::Next(index) => *index,
        _ => 0,
    };
    let index = index.min(runs.len().saturating_sub(1) / PAGE_SIZE);
    let start = index * PAGE_SIZE;
    let mut category = None;
    for run in runs.iter().skip(start).take(PAGE_SIZE) {
        let group = if terminal(run.status) {
            "taskActivity.group.ended"
        } else if run.requests.0.is_empty() {
            "taskActivity.group.live"
        } else {
            "taskActivity.group.attention"
        };
        if category != Some(group) {
            view.groups.push(ActivityGroup {
                title: text(locale, group).into(),
                rows: Vec::new(),
            });
            category = Some(group);
        }
        let key = RunKey::of(run);
        let name = run_name(locale, run);
        let status = if content.stopping.contains(&key) {
            "taskActivity.stopping"
        } else {
            summary_key(run.status, !run.requests.0.is_empty())
        };
        let request = run
            .requests
            .0
            .iter()
            .find(|r| !content.answered.contains(&Proof::of(run, r)));
        let detail = match request {
            Some(Request::Input(r)) => truncate(&r.title.0, 180),
            Some(Request::Confirmation(r)) => truncate(&r.title.0, 180),
            None => run
                .reply
                .as_ref()
                .map(|r| truncate(&r.text.0, 120))
                .unwrap_or_default(),
        };
        let index = view.actions.len();
        if let Some(group) = view.groups.last_mut() {
            group.rows.push(ActivityRow {
                title: truncate(&name, 58),
                status: text(locale, status).into(),
                detail,
                index,
            });
        }
        view.add(truncate(&name, 58), Action::Browse(Page::Run(key)), false);
    }
    if runs.is_empty() {
        view.line(text(locale, "taskActivity.empty"));
    }
    if index > 0 {
        view.button(
            locale,
            "taskActivity.back",
            Action::Browse(Page::Next(index - 1)),
            false,
        );
    }
    if start + PAGE_SIZE < runs.len() {
        view.button(
            locale,
            "taskActivity.showAll",
            Action::Browse(Page::Next(index + 1)),
            false,
        );
    }
    view.height = if runs.len() <= 1 { 200 } else { 360 };
}

fn details(view: &mut Presentation, content: &Content<'_>) -> bool {
    let Page::Run(key) = content.page else {
        return false;
    };
    let Some(run) = content
        .snapshot
        .and_then(|snapshot| snapshot.runs.iter().find(|run| key.matches(run)))
    else {
        return false;
    };
    let locale = content.locale;
    view.height = 360;
    view.card.title = run_name(locale, run);
    if content.stopping.contains(key) {
        view.line(text(locale, "taskActivity.stoppingNote"));
    } else {
        view.line(text(
            locale,
            summary_key(run.status, !run.requests.0.is_empty()),
        ));
    }
    if let Some(request) = run
        .requests
        .0
        .iter()
        .find(|request| !content.answered.contains(&Proof::of(run, request)))
    {
        show_request(view, content, request, Proof::of(run, request));
    } else if let Some(reply) = &run.reply {
        view.line("");
        view.line(&truncate(&reply.text.0, 1200));
    } else if let Some(step) = run.step {
        view.line(text(
            locale,
            match step {
                Step::Thinking => "taskActivity.detail.thinking",
                Step::Responding => "taskActivity.detail.responding",
                Step::Command => "taskActivity.detail.runningCommand",
                Step::Reading => "taskActivity.detail.readingFiles",
                Step::Editing | Step::Tool => "taskActivity.detail.working",
            },
        ));
    }
    if can_stop(run.status) && !content.busy && !content.stopping.contains(key) {
        view.button(
            locale,
            "taskActivity.stopTask",
            Action::Stop(key.clone()),
            false,
        );
    }
    view.button(
        locale,
        "taskActivity.viewTask",
        Action::Open(key.clone()),
        false,
    );
    view.button(
        locale,
        "taskActivity.back",
        Action::Browse(Page::Overview),
        false,
    );
    true
}

fn show_request(view: &mut Presentation, content: &Content<'_>, request: &Request, proof: Proof) {
    let locale = content.locale;
    let respond = |answer| Action::Respond(proof.clone(), answer);
    view.line("");
    match request {
        Request::Input(request) => {
            view.line(&truncate(&request.title.0, 1500));
            if !can_answer(request) || content.busy {
                return;
            }
            for (index, option) in request.options.0.iter().enumerate() {
                view.add(
                    truncate(&option.0, 46),
                    respond(Decision::Option(index)),
                    false,
                );
            }
            let submit_index = view.actions.len();
            view.button(locale, "taskActivity.send", respond(Decision::Reply), true);
            view.input = Some(Input {
                submit_index,
                placeholder: text(locale, "taskActivity.replyPlaceholder").into(),
            });
            view.button(locale, "taskActivity.skip", respond(Decision::Skip), false);
        }
        Request::Confirmation(request) => {
            view.line(&request.title.0);
            if let Some(scope) = grant_scope(&request.scope) {
                view.line(text(locale, scope));
            }
            view.line(&truncate(&request.detail.0, 1400));
            if let Some(review) = &request.review {
                view.line(&truncate(&review.reason.0, 300));
            }
            if !content.busy && full_approval(request) {
                view.button(
                    locale,
                    "taskActivity.allowOnce",
                    respond(Decision::AllowOnce),
                    true,
                );
            }
            if !content.busy {
                view.button(
                    locale,
                    "taskActivity.decline",
                    respond(Decision::Decline),
                    false,
                );
            }
        }
    }
}

fn grant_scope(grant: &Grant) -> Option<&'static str> {
    Some(match grant {
        Grant::File(file) => match (file.tool, file.location) {
            (FileTool::Read, Location::Inside) => "taskActivity.scope.read.inside",
            (FileTool::Read, Location::Outside) => "taskActivity.scope.read.outside",
            (FileTool::Write, Location::Inside) => "taskActivity.scope.write.inside",
            (FileTool::Write, Location::Outside) => "taskActivity.scope.write.outside",
            (FileTool::Edit, Location::Inside) => "taskActivity.scope.edit.inside",
            (FileTool::Edit, Location::Outside) => "taskActivity.scope.edit.outside",
        },
        Grant::Tool(tool) => match tool.tool {
            Tool::Bash => "taskActivity.scope.bash",
            Tool::Command => "taskActivity.scope.command",
            Tool::Mcp => "taskActivity.scope.mcp",
            Tool::Web => "taskActivity.scope.web",
            Tool::App => "taskActivity.scope.app",
            Tool::Automation => "taskActivity.scope.automation",
            Tool::Capability => "taskActivity.scope.capability",
        },
        _ => return None,
    })
}

fn run_name(locale: Locale, run: &Run) -> String {
    if run.title.0.trim().is_empty() {
        text(locale, "task.notice.fallbackTitle").into()
    } else {
        truncate(&run.title.0, 128)
    }
}

fn truncate(value: &str, limit: usize) -> String {
    if value.chars().count() <= limit {
        value.to_owned()
    } else {
        value.chars().take(limit - 1).collect::<String>() + "…"
    }
}

fn text(locale: Locale, key: &str) -> &'static str {
    locale.text(key).unwrap_or("")
}

impl Presentation {
    fn new(title: &str, height: i32) -> Self {
        Self {
            card: Card {
                identity: "task-activity".into(),
                title: title.to_owned(),
                body: String::new(),
                buttons: Vec::new(),
                compact: false,
                working: false,
            },
            actions: Vec::new(),
            groups: Vec::new(),
            input: None,
            height,
        }
    }

    fn line(&mut self, text: &str) {
        if !self.card.body.is_empty() {
            self.card.body.push('\n');
        }
        self.card.body.push_str(text);
    }

    fn button(&mut self, locale: Locale, key: &str, action: Action, primary: bool) {
        self.add(text(locale, key).into(), action, primary);
    }

    fn add(&mut self, label: String, action: Action, primary: bool) {
        let label = label.split_whitespace().collect::<Vec<_>>().join(" ");
        self.card.buttons.push(Button {
            label,
            primary,
            dismiss: matches!(action, Action::Close),
        });
        self.actions.push(action);
    }
}
