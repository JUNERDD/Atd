#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Failure {
    NoSelection,
    TooLong,
    Protected,
    TargetChanged,
    Interrupted,
    Unavailable,
    Busy,
    Declined,
}

impl Failure {
    pub(super) fn message(self) -> String {
        match self {
            Self::NoSelection => "No text is selected in the foreground app.",
            Self::TooLong => "The selection exceeds the text limit.",
            Self::Protected => "Windows does not permit reading this selection.",
            Self::TargetChanged => {
                "The focused selection changed. Try again with the same app focused."
            }
            Self::Interrupted => "The selection read was interrupted or expired.",
            Self::Unavailable => "Windows UI Automation selection reading is unavailable.",
            Self::Busy => "Device is busy",
            Self::Declined => "The selection read was declined.",
        }
        .into()
    }

    pub(super) fn capture_reason(self) -> &'static str {
        match self {
            Self::TooLong => "tooLong",
            Self::Protected | Self::Unavailable => "notTrusted",
            _ => "noSelection",
        }
    }
}
