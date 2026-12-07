use super::history::{Color, Tool};
use ai_win_core::localization::Locale;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Action {
    Tool(Tool),
    Undo,
    Redo,
    Ocr,
    Long,
    Cancel,
    Pin,
    Save,
    Color,
    Font,
    Size,
    AddText,
    Language,
    PreviewSensitive,
    CancelSensitive,
    ApplySensitive,
    UseText,
    CancelText,
    RunCommand,
}

pub(super) const TOOLS: [Tool; 11] = [
    Tool::Crop,
    Tool::Rectangle,
    Tool::Ellipse,
    Tool::Arrow,
    Tool::Line,
    Tool::Pen,
    Tool::Highlight,
    Tool::Text,
    Tool::Mosaic,
    Tool::Spotlight,
    Tool::Number,
];

pub(super) const COLORS: [Color; 7] = [
    [66, 62, 242],
    [250, 120, 28],
    [90, 176, 41],
    [24, 206, 248],
    [251; 3],
    [20; 3],
    [222, 96, 165],
];

pub(super) fn label(locale: Locale, action: Action) -> &'static str {
    let key = match action {
        Action::Tool(tool) => match tool {
            Tool::Crop => "windows.capture.tool.crop",
            Tool::Rectangle => "capture.tool.rectangle",
            Tool::Ellipse => "capture.tool.ellipse",
            Tool::Arrow => "capture.tool.arrow",
            Tool::Line => "capture.tool.line",
            Tool::Pen => "capture.tool.pen",
            Tool::Highlight => "capture.tool.highlighter",
            Tool::Text => "capture.tool.text",
            Tool::Mosaic => "capture.tool.mosaic",
            Tool::Spotlight => "capture.tool.spotlight",
            Tool::Number => "capture.tool.step",
        },
        Action::Undo => "capture.undo",
        Action::Redo => "capture.redo",
        Action::Ocr => "windows.capture.editor.scanText",
        Action::Long => "longScreenshot.capture.name",
        Action::Cancel => "common.cancel",
        Action::Pin => "capture.pin.label",
        Action::Save => "capture.confirm",
        Action::Color => "windows.capture.editor.color",
        Action::Font => "windows.capture.editor.font",
        Action::Size => "capture.size",
        Action::AddText => "windows.capture.editor.addText",
        Action::PreviewSensitive => "windows.capture.editor.previewSensitive",
        Action::CancelSensitive => "windows.capture.editor.cancelSensitive",
        Action::ApplySensitive => "windows.capture.editor.applySensitive",
        Action::UseText => "windows.capture.editor.useText",
        Action::RunCommand => "windows.capture.editor.runCommand",
        Action::CancelText => "windows.capture.editor.cancelText",
        Action::Language => "windows.capture.editor.installLanguage",
    };
    locale.text(key).unwrap_or_default()
}

pub(super) const STYLE: [Action; 11] = [
    Action::Color,
    Action::Font,
    Action::Size,
    Action::AddText,
    Action::Language,
    Action::PreviewSensitive,
    Action::CancelSensitive,
    Action::ApplySensitive,
    Action::UseText,
    Action::CancelText,
    Action::RunCommand,
];

pub(super) const FINISH: [Action; 3] = [Action::Cancel, Action::Pin, Action::Save];
