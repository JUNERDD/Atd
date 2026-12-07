use super::export::Status;
use crate::{
    app::module_windows::overlays::{
        Button, Card,
        media::{AttachmentStatus, Kind},
    },
    recording::asr::Unavailable,
};
use ai_win_core::localization::Locale;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Close,
    Open,
    Ask,
    Transcription,
    ZoomOut,
    ResetZoom,
    ZoomIn,
    Save,
    Attach,
}

impl Action {
    fn button(self, locale: Locale, export: Status<'_>, attachment: AttachmentStatus) -> Button {
        let key = match self {
            Self::Close => "windows.island.lightbox.closePreview",
            Self::Ask => "windows.island.lightbox.askQuestion",
            Self::Open => "windows.island.lightbox.openPreview",
            Self::Transcription => "windows.island.lightbox.localTranscription",
            Self::ZoomOut => "windows.island.lightbox.zoomOut",
            Self::ResetZoom => "windows.island.lightbox.resetZoom",
            Self::ZoomIn => "windows.island.lightbox.zoomIn",
            Self::Attach if attachment == AttachmentStatus::Failed => {
                "windows.island.lightbox.retryAttachment"
            }
            Self::Attach => "windows.island.lightbox.addToConversation",
            Self::Save => match export {
                Status::Saving => "windows.island.lightbox.cancelSave",
                Status::Saved | Status::Failed(_) | Status::Cancelled { choose_path: true } => {
                    "windows.common.saveAs"
                }
                Status::Ready | Status::Cancelled { choose_path: false } => "island.recording.save",
            },
        };
        Button {
            label: locale.text(key).unwrap_or_default().into(),
            dismiss: self == Self::Close,
            primary: self == Self::Open,
        }
    }
}

pub(super) fn actions(kind: Kind, full: bool) -> &'static [Action] {
    use Action::*;
    match (kind.image(), full) {
        (false, false) => &[Close, Transcription, Open, Ask, Save, Attach],
        (false, true) => &[Close, Transcription, Ask, Save, Attach],
        (true, false) => &[Close, Open, Ask, Save, Attach],
        (true, true) => &[Close, ZoomOut, ResetZoom, ZoomIn, Ask, Save, Attach],
    }
}

pub(super) fn result_card(
    kind: Kind,
    full: bool,
    transcript: Option<Unavailable>,
    export: Status<'_>,
    attachment: AttachmentStatus,
    locale: Locale,
) -> Card {
    let t = |key| locale.text(key).unwrap_or_default();
    let title = if kind.image() {
        t("longScreenshot.card.title")
    } else {
        t("island.recording.title")
    };
    let transcription = match (kind.image(), transcript) {
        (false, Some(Unavailable::NoSupportedLocalProvider)) => {
            t("windows.island.lightbox.transcriptionUnavailable")
        }
        _ => "",
    };
    let feedback = match export {
        Status::Ready => "",
        Status::Saving => t("windows.captureDelivery.issue.saving"),
        Status::Saved => t("windows.island.lightbox.savedLocalCopy"),
        Status::Cancelled { .. } => t("windows.island.lightbox.saveCancelled"),
        Status::Failed(Some(error)) => error,
        Status::Failed(None) => t("windows.island.lightbox.saveFailed"),
    };
    let attachment_feedback = match attachment {
        AttachmentStatus::Available => "",
        AttachmentStatus::Added => t("windows.island.lightbox.attached"),
        AttachmentStatus::Failed => t("windows.island.lightbox.attachFailed"),
    };
    Card {
        identity: if full {
            "result-lightbox"
        } else {
            "result-preview"
        }
        .into(),
        title: title.into(),
        body: [transcription, feedback, attachment_feedback]
            .into_iter()
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        buttons: actions(kind, full)
            .iter()
            .filter(|action| **action != Action::Attach || attachment != AttachmentStatus::Added)
            .map(|action| action.button(locale, export, attachment))
            .collect(),
        compact: false,
        working: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recording::asr::local_transcription;

    #[test]
    fn video_preview_and_lightbox_expose_the_same_local_transcription_state() {
        for (locale, label, message) in [
            (
                Locale::English,
                "Local transcription",
                "Local transcription is unavailable in this build.",
            ),
            (
                Locale::SimplifiedChinese,
                "本地转写",
                "当前版本没有可用的本地转写引擎。",
            ),
        ] {
            for (full, index) in [(false, 1), (true, 1)] {
                let before = result_card(
                    Kind::Mp4,
                    full,
                    None,
                    Status::Ready,
                    AttachmentStatus::Available,
                    locale,
                );
                assert!(before.body.is_empty());
                assert_eq!(before.buttons[index].label, label);
                assert_eq!(actions(Kind::Mp4, full)[index], Action::Transcription);
                let after = result_card(
                    Kind::Mp4,
                    full,
                    Some(local_transcription()),
                    Status::Ready,
                    AttachmentStatus::Available,
                    locale,
                );
                assert_eq!(after.body, message);
                assert_eq!(
                    after.identity, before.identity,
                    "preserve the video element"
                );
                assert_eq!(after.buttons[index].label, label);
            }
        }
    }

    #[test]
    fn long_screenshot_never_exposes_recording_transcription() {
        for full in [false, true] {
            let card = result_card(
                Kind::Png,
                full,
                Some(local_transcription()),
                Status::Ready,
                AttachmentStatus::Available,
                Locale::English,
            );
            assert!(card.body.is_empty());
            assert!(!actions(Kind::Png, full).contains(&Action::Transcription));
            assert!(
                !card
                    .buttons
                    .iter()
                    .any(|b| b.label == "Local transcription")
            );
            assert!(card.buttons[0].dismiss);
        }
    }
    #[test]
    fn bilingual_save_feedback_keeps_the_original_action_positions() {
        for (locale, save, cancel, retry, saved) in [
            (
                Locale::English,
                "Save",
                "Cancel save",
                "Save as…",
                "Saved the local copy.",
            ),
            (
                Locale::SimplifiedChinese,
                "保存",
                "取消保存",
                "另存为…",
                "已保存本机副本。",
            ),
        ] {
            for kind in [Kind::Png, Kind::Mp4] {
                for full in [false, true] {
                    let actions = actions(kind, full);
                    assert_eq!(actions.first(), Some(&Action::Close));
                    assert_eq!(actions.last(), Some(&Action::Attach));
                    let save_index = actions.len() - 2;
                    assert_eq!(actions[save_index], Action::Save);
                    let card = |status| {
                        result_card(
                            kind,
                            full,
                            None,
                            status,
                            AttachmentStatus::Available,
                            locale,
                        )
                    };
                    let ready = card(Status::Ready);
                    let saving = card(Status::Saving);
                    let saved_card = card(Status::Saved);
                    let failed = card(Status::Failed(None));
                    let detailed = card(Status::Failed(Some("Exact local copy failure.")));
                    assert_eq!(detailed.body, "Exact local copy failure.");
                    assert_eq!(ready.buttons[save_index].label, save);
                    assert_eq!(saving.buttons[save_index].label, cancel);
                    assert_eq!(failed.buttons[save_index].label, retry);
                    assert_eq!(saved_card.body, saved);
                    assert_eq!(ready.identity, saved_card.identity);
                    assert!(
                        ready
                            .buttons
                            .iter()
                            .take(save_index)
                            .zip(failed.buttons.iter())
                            .all(|(a, b)| a.label == b.label)
                    );
                }
            }
        }
    }
    #[test]
    fn attachment_action_disappears_only_after_success_in_both_result_views() {
        for (locale, label, retry_label, added) in [
            (
                Locale::English,
                "Add to conversation",
                "Retry attachment",
                "Attached to conversation.",
            ),
            (
                Locale::SimplifiedChinese,
                "附加到对话",
                "重试附加",
                "已附加到对话。",
            ),
        ] {
            for kind in [Kind::Png, Kind::Mp4] {
                for full in [false, true] {
                    let card = |attachment| {
                        result_card(kind, full, None, Status::Ready, attachment, locale)
                    };
                    let available = card(AttachmentStatus::Available);
                    let failed = card(AttachmentStatus::Failed);
                    let success = card(AttachmentStatus::Added);
                    assert_eq!(available.buttons.last().unwrap().label, label);
                    assert_eq!(failed.buttons.last().unwrap().label, retry_label);
                    assert_eq!(success.body, added);
                    assert_eq!(available.buttons.len(), success.buttons.len() + 1);
                    assert_eq!(
                        available.buttons[success.buttons.len() - 1].label,
                        success.buttons.last().unwrap().label
                    );
                }
            }
        }
    }
}
