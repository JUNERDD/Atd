use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverTarget {
    pub pid: u32,
    pub window_id: i64,
}

#[derive(Debug, Copy, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriverPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Copy, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriverRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriverAXActionKind {
    Press,
    Pick,
    Confirm,
    Increment,
    Decrement,
    ShowAlternateUI,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriverScrollKind {
    ToVisible,
    PageUp,
    PageDown,
    PageLeft,
    PageRight,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriverTextRange {
    pub location: i64,
    pub length: i64,
}

fn false_value(value: &bool) -> bool {
    !*value
}

fn optional_false<'de, D: Deserializer<'de>>(input: D) -> Result<bool, D::Error> {
    Ok(Option::<bool>::deserialize(input)?.unwrap_or_default())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DriverPrimitive {
    AxAction {
        element: String,
        action: DriverAXActionKind,
    },
    AxSetValue {
        element: String,
        value: String,
    },
    AxInsertText {
        element: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        replace_range: Option<DriverTextRange>,
    },
    AxFocus {
        element: String,
    },
    AxMenu {
        path: Vec<String>,
    },
    AxScroll {
        #[serde(skip_serializing_if = "Option::is_none")]
        element: Option<String>,
        kind: DriverScrollKind,
    },
    Pointer {
        point: DriverPoint,
        click_count: i64,
    },
    Scroll {
        point: DriverPoint,
        delta_x: f64,
        delta_y: f64,
        #[serde(
            default,
            deserialize_with = "optional_false",
            skip_serializing_if = "false_value"
        )]
        pixels: bool,
    },
    Keys {
        chord: String,
    },
    Text {
        text: String,
    },
    Drag {
        from: DriverPoint,
        to: DriverPoint,
    },
}
