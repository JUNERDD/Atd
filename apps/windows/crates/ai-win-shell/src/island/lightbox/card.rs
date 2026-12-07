use crate::{
    app::module_windows::overlays::{Button, Card, media::Kind},
    capabilities::surfaces::recording::asr::Unavailable,
};
use ai_win_core::localization::Locale;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Close,
    Open,
    Transcription,
    ZoomOut,
    ResetZoom,
    ZoomIn,
}

impl Action {
    fn button(self, locale: Locale) -> Button {
        let text = match self {
            Self::Close => ("Close preview", "关闭预览"),
            Self::Open => ("Open preview", "打开预览"),
            Self::Transcription => ("Local transcription", "本地转写"),
            Self::ZoomOut => ("Zoom out", "缩小"),
            Self::ResetZoom => ("Reset zoom", "重置缩放"),
            Self::ZoomIn => ("Zoom in", "放大"),
        };
        Button {
            label: localized(locale, text).into(),
            dismiss: self == Self::Close,
            primary: self == Self::Open,
        }
    }
}

pub(super) fn actions(kind: Kind, full: bool) -> &'static [Action] {
    use Action::*;
    match (kind.image(), full) {
        (false, false) => &[Close, Transcription, Open],
        (false, true) => &[Close, Transcription],
        (true, false) => &[Close, Open],
        (true, true) => &[Close, ZoomOut, ResetZoom, ZoomIn],
    }
}

pub(super) fn result_card(
    kind: Kind,
    full: bool,
    transcript: Option<Unavailable>,
    locale: Locale,
) -> Card {
    let title = if kind.image() {
        localized(locale, ("Long Screenshot", "长截图"))
    } else {
        localized(locale, ("Screen Recording", "屏幕录制"))
    };
    let body = match (kind.image(), transcript) {
        (false, Some(Unavailable::NoSupportedLocalProvider)) => localized(
            locale,
            (
                "Local transcription is unavailable in this build.",
                "当前版本没有可用的本地转写引擎。",
            ),
        ),
        _ => "",
    };
    Card {
        identity: if full {
            "result-lightbox"
        } else {
            "result-preview"
        }
        .into(),
        title: title.into(),
        body: body.into(),
        buttons: actions(kind, full)
            .iter()
            .map(|action| action.button(locale))
            .collect(),
        compact: false,
    }
}

fn localized(locale: Locale, text: (&'static str, &'static str)) -> &'static str {
    if locale == Locale::SimplifiedChinese {
        text.1
    } else {
        text.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capabilities::surfaces::recording::asr::local_transcription;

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
                let before = result_card(Kind::Mp4, full, None, locale);
                assert!(before.body.is_empty());
                assert_eq!(before.buttons[index].label, label);
                assert_eq!(actions(Kind::Mp4, full)[index], Action::Transcription);
                let after = result_card(Kind::Mp4, full, Some(local_transcription()), locale);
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
}
