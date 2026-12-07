use super::{Action, Locale, Tool, localized};

pub(super) fn label(locale: Locale, action: Action) -> &'static str {
    let (en, zh) = match action {
        Action::Tool(tool) => match tool {
            Tool::Crop => ("Crop", "裁切"),
            Tool::Rectangle => ("Rectangle", "矩形"),
            Tool::Ellipse => ("Ellipse", "椭圆"),
            Tool::Arrow => ("Arrow", "箭头"),
            Tool::Line => ("Line", "直线"),
            Tool::Pen => ("Pen", "画笔"),
            Tool::Highlight => ("Highlighter", "高亮"),
            Tool::Text => ("Text", "文字"),
            Tool::Mosaic => ("Mosaic", "马赛克"),
            Tool::Spotlight => ("Spotlight", "聚光"),
            Tool::Number => ("Step number", "步骤编号"),
        },
        Action::Undo => ("Undo", "撤销"),
        Action::Redo => ("Redo", "重做"),
        Action::Ocr => ("Scan text", "识别文字"),
        Action::Long => ("Long screenshot", "长截图"),
        Action::Cancel => ("Cancel", "取消"),
        Action::Pin => ("Pin", "贴图"),
        Action::Save => ("Done", "完成"),
        Action::Color => ("Color", "颜色"),
        Action::Font => ("Font", "字体"),
        Action::Size => ("Size", "大小"),
        Action::AddText => ("Add text", "添加文字"),
        Action::PreviewSensitive => ("Preview sensitive areas", "预览敏感区域"),
        Action::CancelSensitive => ("Cancel sensitive-area check", "取消敏感区域检查"),
        Action::ApplySensitive => ("Apply mosaic", "应用马赛克"),
        Action::UseText => ("Use selected text", "使用选中文字"),
        Action::RunCommand => ("Run command", "运行命令"),
        Action::CancelText => ("Cancel text action", "取消文字操作"),
        Action::Language => ("Install language", "安装语言"),
    };
    localized(locale, en, zh)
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
