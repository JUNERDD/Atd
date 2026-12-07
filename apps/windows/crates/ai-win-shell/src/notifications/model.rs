use ai_win_core::localization::Locale;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::invocation::Action;

mod identifiers;
pub(super) use identifiers::{identifier, plugin_id};

pub(super) const MAX_NOTICES: usize = 50;
pub(super) const MAX_OPTIONS: usize = 5;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Feed {
    Task,
    Plugin,
    Automation,
}

impl Feed {
    pub const ALL: [Self; 3] = [Self::Task, Self::Plugin, Self::Automation];

    pub(super) fn scope(scope: &str) -> Option<Self> {
        match scope {
            "taskNotices" => Some(Self::Task),
            "pluginNotices" => Some(Self::Plugin),
            "automations" => Some(Self::Automation),
            _ => None,
        }
    }

    pub(super) fn route(self) -> &'static str {
        match self {
            Self::Task => "/v1/task-notices",
            Self::Plugin => "/v1/plugin-notices",
            Self::Automation => "/v1/automation-notices",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Finished {
    Never,
    WhenAway,
    Always,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Preferences {
    pub finished: Finished,
    pub attention: bool,
    pub sound: bool,
    pub previews: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            finished: Finished::WhenAway,
            attention: true,
            sound: true,
            previews: true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) enum Target {
    Task(String),
    Plugin(String),
    Automations,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Request {
    pub id: String,
    pub revision: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) enum Answer {
    None,
    Input {
        request: Request,
        options: Vec<String>,
    },
    Decline(Request),
}

impl Answer {
    pub(super) fn request(&self) -> Option<&Request> {
        match self {
            Self::Input { request, .. } | Self::Decline(request) => Some(request),
            Self::None => None,
        }
    }

    pub(super) fn body(&self, action: &Action) -> Option<Value> {
        let answer = match (self, action) {
            (Self::Input { options, .. }, Action::Reply(text)) if options.len() < MAX_OPTIONS => {
                json!({ "answer": text })
            }
            (Self::Input { options, .. }, Action::Option(index)) => {
                json!({ "answer": options.get(*index)? })
            }
            (Self::Decline(_), Action::Decline) => json!({ "decision": "declined" }),
            _ => return None,
        };
        let request = self.request()?;
        Some(json!({ "requestId": request.id, "revision": request.revision, "answer": answer }))
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Key {
    pub tag: String,
    pub group: String,
}

impl Key {
    fn new(domain: &str, owner: &str, item: &str) -> Self {
        Self {
            group: fingerprint(&[domain, owner]),
            tag: fingerprint(&[domain, owner, item]),
        }
    }
}

pub(super) fn fingerprint(parts: &[&str]) -> String {
    let mut digest = Sha256::new();
    for part in parts {
        digest.update((part.len() as u64).to_le_bytes());
        digest.update(part);
    }
    format!("{:x}", digest.finalize())[..16].to_owned()
}

#[derive(Clone, Debug)]
pub(super) struct Toast {
    pub title: String,
    pub body: String,
    pub key: Key,
    pub target: Target,
    pub answer: Answer,
    /// Retained even when inline actions are unavailable, so a resolved notice can take it back.
    pub request: Option<Request>,
}

pub(super) enum Change {
    Publish(Toast),
    Resolve { key: Key, request: Request },
    Ignore,
}

pub(super) fn notice(
    feed: Feed,
    notice: &Value,
    id: &str,
    prefs: Preferences,
    locale: Locale,
    looking_at: Option<&str>,
) -> Change {
    let Some(kind) = notice["kind"].as_str() else {
        return Change::Ignore;
    };
    let toast = match feed {
        Feed::Task => {
            return task(notice, kind, prefs, locale, looking_at).unwrap_or(Change::Ignore);
        }
        Feed::Plugin => plugin(notice, kind, id, prefs, locale),
        Feed::Automation => automation(notice, kind, id, prefs, locale),
    };
    toast.map_or(Change::Ignore, Change::Publish)
}

fn task(
    notice: &Value,
    kind: &str,
    prefs: Preferences,
    locale: Locale,
    looking_at: Option<&str>,
) -> Option<Change> {
    let id = identifier(&notice["taskId"])?;
    let key = Key::new("task", id, "");
    let request = || {
        Some(Request {
            id: identifier(&notice["request"]["id"])?.to_owned(),
            revision: notice["request"]["revision"].as_u64().filter(|n| *n > 0)?,
        })
    };
    if kind == "resolved" {
        return Some(Change::Resolve {
            key,
            request: request()?,
        });
    }
    let looking = looking_at == Some(id);
    let fixed = match kind {
        "needsInput" if prefs.attention && !looking => "task.notice.needsInput.body",
        "needsConfirmation" if prefs.attention && !looking => "task.notice.needsConfirmation.body",
        "completed" if finished(prefs, looking) => "task.notice.completed.body",
        "failed" if finished(prefs, looking) => "task.notice.failed.body",
        _ => return None,
    };
    let fallback = wording(locale, fixed);
    let preview = preview(&notice["preview"], prefs, 500);
    let title = preview_text(&notice["taskTitle"], 200);
    let body = if kind == "needsInput" {
        preview.unwrap_or_else(|| fallback.to_owned())
    } else {
        join(fallback, preview)
    };
    let request = request();
    let answer = match (kind, request.as_ref().filter(|_| prefs.previews)) {
        ("needsInput", Some(request)) => input_answer(request, &notice["options"]),
        ("needsConfirmation", Some(request)) => Answer::Decline(request.clone()),
        _ => Answer::None,
    };
    Some(Change::Publish(Toast {
        title: title.unwrap_or_else(|| wording(locale, "task.notice.fallbackTitle").to_owned()),
        body,
        key,
        target: Target::Task(id.to_owned()),
        answer,
        request,
    }))
}

fn finished(prefs: Preferences, looking: bool) -> bool {
    prefs.finished == Finished::Always || (prefs.finished == Finished::WhenAway && !looking)
}

fn input_answer(request: &Request, value: &Value) -> Answer {
    let options: Vec<_> = value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|option| {
            option
                .as_str()
                .filter(|option| !option.trim().is_empty() && option.chars().count() <= 500)
                .map(str::to_owned)
        })
        .collect();
    if options.len() > MAX_OPTIONS {
        Answer::None
    } else {
        Answer::Input {
            request: request.clone(),
            options,
        }
    }
}

fn plugin(
    notice: &Value,
    kind: &str,
    id: &str,
    prefs: Preferences,
    locale: Locale,
) -> Option<Toast> {
    let plugin = plugin_id(&notice["pluginId"])?;
    let name = preview_text(&notice["pluginName"], 120)?;
    let (label, body, tag) = match kind {
        "message" => {
            let label = wording(locale, "pluginNotice.message.title").replace("%@", &name);
            let title = preview(&notice["title"], prefs, 256);
            let message = preview(&notice["body"], prefs, 2000);
            let body = match title {
                Some(title) => join(&title, message),
                None => wording(locale, "notification.hiddenPreview").to_owned(),
            };
            (label, body, identifier(&notice["tag"]).unwrap_or(id))
        }
        "consentNeeded" if prefs.attention => (
            wording(locale, "pluginNotice.consent.title").replace("%@", &name),
            wording(locale, "pluginNotice.consent.bodyGeneric").to_owned(),
            kind,
        ),
        "hooksPaused" => (
            wording(locale, "pluginNotice.hooksPaused.title").replace("%@", &name),
            wording(locale, "pluginNotice.hooksPaused.body").replace("%@", &name),
            kind,
        ),
        _ => return None,
    };
    Some(Toast {
        title: label,
        body,
        key: Key::new("plugin", plugin, tag),
        target: Target::Plugin(plugin.to_owned()),
        answer: Answer::None,
        request: None,
    })
}

fn automation(
    notice: &Value,
    kind: &str,
    id: &str,
    prefs: Preferences,
    locale: Locale,
) -> Option<Toast> {
    let automation = identifier(&notice["automationId"])?;
    let name = preview_text(&notice["automationName"], 120)?;
    let kind = match kind {
        "needsAttention" => "attention",
        "delivered" | "failed" | "paused" => kind,
        _ => return None,
    };
    let title = locale
        .text(&format!("automation.notice.{kind}.title"))
        .map_or(name.clone(), |format| format.replace("%@", &name));
    let body = join(
        wording(locale, &format!("automation.notice.{kind}.body")),
        preview(&notice["summary"], prefs, 500),
    );
    let target = identifier(&notice["taskId"])
        .map_or(Target::Automations, |task| Target::Task(task.to_owned()));
    Some(Toast {
        title,
        body,
        target,
        key: Key::new("automation", automation, id),
        request: None,
        answer: Answer::None,
    })
}

fn wording(locale: Locale, key: &str) -> &'static str {
    locale.text(key).unwrap_or("")
}

fn preview(value: &Value, prefs: Preferences, max: usize) -> Option<String> {
    prefs.previews.then(|| preview_text(value, max)).flatten()
}

fn preview_text(value: &Value, max: usize) -> Option<String> {
    let text = value.as_str()?.trim();
    (!text.is_empty()).then(|| text.chars().take(max).collect())
}

fn join(first: &str, second: Option<String>) -> String {
    second.map_or_else(|| first.to_owned(), |second| format!("{first}\n{second}"))
}
