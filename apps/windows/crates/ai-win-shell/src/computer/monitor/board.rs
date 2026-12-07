use ai_win_driver_kit::DriverRect;
use serde_json::Value;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(crate) type Live = Arc<Mutex<Board>>;

const FRAME_LIFETIME: Duration = Duration::from_secs(2);
const MAX_JPEG_BASE64: usize = 1_398_104;

#[derive(Clone)]
pub(crate) struct Mark {
    pub rect: DriverRect,
    pub label: String,
    pub direction: Option<String>,
    pub until: Instant,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PreviewStatus {
    Starting,
    Permission,
    Locked,
    Disconnected,
    Paused,
}

impl PreviewStatus {
    pub(super) fn title(self) -> &'static str {
        match self {
            Self::Starting => "Starting preview",
            Self::Permission => "Capture permission denied",
            Self::Locked => "Windows is locked",
            Self::Disconnected => "Source disconnected",
            Self::Paused => "Preview paused",
        }
    }

    pub(super) fn detail(self) -> Option<&'static str> {
        match self {
            Self::Permission => {
                Some("Allow Windows to capture the selected source to see its preview.")
            }
            Self::Locked => Some("Unlock this PC to use the selected source again."),
            _ => None,
        }
    }
}

#[derive(Clone)]
pub(super) enum Preview {
    Image {
        jpeg: Arc<str>,
        expires: Instant,
        guard: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
    },
    Status(PreviewStatus),
}

pub(super) struct Tile {
    pub label: String,
    pub preview: Preview,
}

struct Frame {
    source_id: String,
    preview: Preview,
}

#[derive(Default)]
pub(crate) struct Board {
    pub sources: Vec<Value>,
    pub mark: Option<Mark>,
    pub pointer: bool,
    pub visible: bool,
    pub task: String,
    pub native_ready: bool,
    pub host: String,
    pub generation: u64,
    pub locked: bool,
    pub open_actions: Vec<String>,
    frames: Vec<Frame>,
    frame_serial: u64,
    revision: u64,
    terminal: Option<(Vec<String>, PreviewStatus)>,
}

fn source_id(source: &Value) -> Option<&str> {
    source["sourceId"].as_str().filter(|id| !id.is_empty())
}

fn label(source: &Value) -> String {
    source["label"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(120)
        .collect()
}

impl Board {
    pub fn publish_sources(&mut self, mut sources: Vec<Value>) {
        sources.retain(|s| {
            source_id(s).is_some()
                && s["taskId"].as_str().is_some_and(|id| !id.is_empty())
                && s["runId"].as_str().is_some_and(|id| !id.is_empty())
        });
        sources.truncate(4);
        let Some(task) = sources.first().and_then(|s| s["taskId"].as_str()) else {
            if !self.sources.is_empty() {
                self.suspend(PreviewStatus::Disconnected);
            }
            return;
        };
        if self.task != task {
            self.visible = false;
            self.mark = None;
        }
        self.frames.retain(|frame| {
            sources.iter().any(|s| {
                source_id(s) == Some(frame.source_id.as_str())
                    && s["taskId"] == task
                    && self.sources.iter().any(|old| {
                        old["sourceId"] == s["sourceId"]
                            && old["taskId"] == s["taskId"]
                            && old["runId"] == s["runId"]
                    })
            })
        });
        self.task = task.into();
        self.sources = sources;
        self.terminal = None;
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn publish_frames(&mut self, frames: Vec<Value>, serial: u64) {
        let now = Instant::now();
        let utc = OffsetDateTime::now_utc();
        self.frames = self
            .live_sources()
            .filter_map(|source| {
                let id = source_id(source)?;
                let frame = frames.iter().find(|f| source_id(f) == Some(id))?;
                Some(Frame {
                    source_id: id.into(),
                    preview: to_preview(frame, now, utc),
                })
            })
            .collect();
        self.frame_serial = serial;
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn guard_sources(
        &mut self,
        selected: impl Fn(&str) -> bool,
        valid: Arc<dyn Fn() -> bool + Send + Sync>,
    ) {
        for frame in &mut self.frames {
            if selected(&frame.source_id)
                && let Preview::Image { guard, .. } = &mut frame.preview
            {
                *guard = Some(valid.clone());
            }
        }
    }

    pub fn suspend(&mut self, status: PreviewStatus) {
        if self.visible {
            let labels = self.live_sources().map(label).collect::<Vec<_>>();
            self.terminal = (!labels.is_empty()).then_some((labels, status));
        } else if let Some((_, previous)) = self.terminal.as_mut() {
            *previous = status;
        }
        self.reset();
    }

    pub fn dismiss(&mut self) {
        self.terminal = None;
        self.reset();
    }

    fn reset(&mut self) {
        self.visible = false;
        self.mark = None;
        self.frames.clear();
        self.sources.clear();
        self.task.clear();
        self.revision = self.revision.wrapping_add(1);
    }

    fn live_sources(&self) -> impl Iterator<Item = &Value> {
        self.sources.iter().filter(|s| s["taskId"] == self.task)
    }

    pub(super) fn has_terminal(&self) -> bool {
        self.terminal.is_some()
    }

    pub(super) fn snapshot(&self, serial: u64, locked: bool, now: Instant) -> (u64, Vec<Tile>) {
        if let Some((labels, status)) = &self.terminal {
            let tiles = labels
                .iter()
                .map(|label| Tile {
                    label: label.clone(),
                    preview: Preview::Status(*status),
                })
                .collect();
            return (self.revision, tiles);
        }
        let tiles = self
            .live_sources()
            .map(|source| {
                let ready = self.visible && self.frame_serial == serial;
                let preview = if locked {
                    Preview::Status(PreviewStatus::Locked)
                } else if ready {
                    self.frames
                        .iter()
                        .find(|f| Some(f.source_id.as_str()) == source_id(source))
                        .map_or(Preview::Status(PreviewStatus::Starting), |f| {
                            if stale(&f.preview, now) {
                                Preview::Status(PreviewStatus::Paused)
                            } else {
                                f.preview.clone()
                            }
                        })
                } else {
                    Preview::Status(PreviewStatus::Starting)
                };
                Tile {
                    label: label(source),
                    preview,
                }
            })
            .collect();
        (self.revision, tiles)
    }

    pub(super) fn paint_key(&self, serial: u64, now: Instant) -> (u64, u64, usize) {
        let expired = self
            .frames
            .iter()
            .filter(|f| stale(&f.preview, now))
            .count();
        (self.revision, serial, expired)
    }

    pub(super) fn accepts_pixels(&self, revision: u64, serial: u64) -> bool {
        self.visible && self.revision == revision && self.frame_serial == serial
    }
}

fn stale(preview: &Preview, now: Instant) -> bool {
    matches!(preview, Preview::Image { expires, guard, .. } if *expires <= now || guard.as_ref().is_some_and(|valid| !valid()))
}

fn to_preview(frame: &Value, now: Instant, utc: OffsetDateTime) -> Preview {
    if frame["state"] == "frame" && frame["mime"] == "image/jpeg" {
        let jpeg = frame["base64"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= MAX_JPEG_BASE64);
        let valid_size = |key| {
            frame
                .get(key)
                .and_then(Value::as_u64)
                .is_some_and(|n| (1..=1280).contains(&n))
        };
        let age = frame["capturedAt"]
            .as_str()
            .and_then(|stamp| OffsetDateTime::parse(stamp, &Rfc3339).ok())
            .and_then(|capture| Duration::try_from(utc - capture).ok());
        if let Some((jpeg, remaining)) =
            jpeg.zip(age.and_then(|age| FRAME_LIFETIME.checked_sub(age)))
            && valid_size("width")
            && valid_size("height")
        {
            return Preview::Image {
                jpeg: jpeg.into(),
                guard: None,
                expires: now + remaining,
            };
        }
        return Preview::Status(PreviewStatus::Paused);
    }
    Preview::Status(match frame["reason"].as_str() {
        Some("permission") => PreviewStatus::Permission,
        Some("locked") => PreviewStatus::Locked,
        Some("disconnected" | "targetUnavailable") => PreviewStatus::Disconnected,
        Some("starting") => PreviewStatus::Starting,
        _ => PreviewStatus::Paused,
    })
}

#[cfg(test)]
#[path = "board_tests.rs"]
mod tests;
