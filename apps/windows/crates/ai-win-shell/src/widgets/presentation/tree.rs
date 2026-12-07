use super::{escape, link, symbols};
use serde_json::Value;
use std::fmt::Write;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub fn render(
    out: &mut String,
    node: &Value,
    image: &mut impl FnMut(&str) -> Option<String>,
    depth: usize,
) {
    if depth > 8 {
        return;
    }
    let number = |key, fallback: f64| {
        node[key]
            .as_f64()
            .filter(|value| value.is_finite())
            .unwrap_or(fallback)
    };
    let text = |key| escape(node[key].as_str().unwrap_or_default());
    let color = color(&node["color"]);
    let kind = node["type"].as_str().unwrap_or_default();
    match kind {
        "vstack" | "hstack" | "zstack" => {
            let (vertical, horizontal) = alignment(node["alignment"].as_str());
            let alignment = if kind == "hstack" {
                vertical
            } else {
                horizontal
            };
            let pad = number("padding", 0.0).clamp(0.0, 32.0);
            let gap = number("spacing", 4.0).clamp(0.0, 32.0);
            let fill = color_token(&node["background"]).unwrap_or("transparent");
            let _ = write!(
                out,
                "<div class='{kind}' style='--align:{alignment};--vertical:{vertical};--horizontal:{horizontal};padding:{pad}px;gap:{gap}px;background:{fill}'>"
            );
            for child in node["children"].as_array().into_iter().flatten() {
                render(out, child, image, depth + 1);
            }
            out.push_str("</div>");
        }
        "spacer" => {
            let length = number("minLength", 0.0).clamp(0.0, 32.0);
            let _ = write!(
                out,
                "<div class='space' style='min-width:{length}px;min-height:{length}px'></div>"
            );
        }
        "divider" => out.push_str("<hr>"),
        "text" => {
            let style = style(&node["style"]);
            let weight = match node["weight"].as_str() {
                Some("bold") => 700,
                Some("semibold") => 600,
                Some("medium") => 500,
                _ if style == "headline" => 700,
                _ => 400,
            };
            let lines = node["lineLimit"].as_u64().unwrap_or(10).clamp(1, 10);
            let _ = write!(
                out,
                "<span class='text {style}' style='color:{color};font-weight:{weight};-webkit-line-clamp:{lines}'>{}</span>",
                text("text")
            );
        }
        "symbol" => {
            let size = number("size", 14.0).clamp(8.0, 96.0);
            let name = node["name"].as_str().unwrap_or_default();
            symbols::render(out, name, size, color);
        }
        "image" => {
            if let Some(data) = node["src"].as_str().and_then(image) {
                let class = if node["width"].is_number() && node["height"].is_number() {
                    " class='fixed-image'"
                } else {
                    ""
                };
                let width = number("width", 64.0).clamp(1.0, 512.0);
                let height = number("height", 64.0).clamp(1.0, 512.0);
                let fit = if node["contentMode"] == "fill" {
                    "cover"
                } else {
                    "contain"
                };
                let _ = write!(
                    out,
                    "<img{class} alt='' src='{data}' width='{width}' height='{height}' style='object-fit:{fit}'>"
                );
            }
        }
        "gauge" | "progress" => {
            let lower = number("min", 0.0);
            let width = number("max", 1.0) - lower;
            let ratio = if width > 0.0 {
                ((number("value", lower) - lower) / width).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let percent = (ratio * 100.0).round();
            let label = text("label");
            let color = color_token(&node["color"]).unwrap_or("var(--accent)");
            meter(out, &label, color, percent, node["style"] == "circular");
        }
        "date" => {
            let time = node["date"]
                .as_str()
                .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok());
            if let Some(time) = time {
                let date = match node["style"].as_str() {
                    Some("relative") => {
                        let seconds = (OffsetDateTime::now_utc() - time).whole_seconds();
                        let minutes = seconds.abs() / 60;
                        if minutes < 1 {
                            "now".to_owned()
                        } else if seconds > 0 {
                            format!("{minutes} min ago")
                        } else {
                            format!("in {minutes} min")
                        }
                    }
                    Some("timer") => {
                        let seconds = (OffsetDateTime::now_utc() - time).whole_seconds().abs();
                        format!("{}:{:02}", seconds / 60, seconds % 60)
                    }
                    _ => format!("{:02}:{:02}", time.hour(), time.minute()),
                };
                let _ = write!(
                    out,
                    "<time class='{}' style='color:{color}'>{}</time>",
                    style(&node["textStyle"]),
                    escape(&date)
                );
            }
        }
        "list" => {
            out.push_str("<ul>");
            for row in node["rows"].as_array().into_iter().flatten() {
                let label = |key| escape(row[key].as_str().unwrap_or_default());
                let mut icon = String::new();
                if let Some(name) = row["symbol"].as_str() {
                    symbols::render(&mut icon, name, 14.0, "currentColor");
                }
                let shade = color_token(&row["color"]).unwrap_or("inherit");
                let _ = write!(
                    out,
                    "<li style='color:{shade}'><span>{icon}</span><div><strong>{}</strong><small>{}</small></div><small>{}</small></li>",
                    label("title"),
                    label("subtitle"),
                    label("trailing")
                );
            }
            out.push_str("</ul>");
        }
        "chart" => chart(out, node, color),
        "link" => {
            let _ = write!(
                out,
                "<a class='node-link' href='{}'>",
                link(node["route"].as_str().unwrap_or("/"))
            );
            render(out, &node["child"], image, depth + 1);
            out.push_str("</a>");
        }
        _ => {}
    }
}

fn color(node: &Value) -> &'static str {
    color_token(node).unwrap_or("inherit")
}

fn color_token(node: &Value) -> Option<&'static str> {
    Some(match node.as_str()? {
        "primary" => "var(--label)",
        "secondary" => "var(--secondary)",
        "accent" => "var(--accent)",
        "destructive" => "var(--destructive)",
        "success" => "var(--success)",
        "warning" => "var(--warning)",
        "containerBackground" => "var(--surface)",
        _ => return None,
    })
}

fn style(node: &Value) -> &'static str {
    match node.as_str() {
        Some("largeTitle") => "large-title",
        Some("title") => "title",
        Some("title2") => "title2",
        Some("title3") => "title3",
        Some("headline") => "headline",
        Some("subheadline") => "subheadline",
        Some("callout") => "callout",
        Some("footnote") => "footnote",
        _ => "body-copy",
    }
}

pub(super) fn alignment(value: Option<&str>) -> (&'static str, &'static str) {
    let (mut vertical, mut horizontal) = ("center", "center");
    match value {
        Some("top" | "topLeading" | "topTrailing") => vertical = "start",
        Some("bottom" | "bottomLeading" | "bottomTrailing") => vertical = "end",
        _ => {}
    }
    match value {
        Some("leading" | "topLeading" | "bottomLeading") | None => horizontal = "start",
        Some("trailing" | "topTrailing" | "bottomTrailing") => horizontal = "end",
        _ => {}
    }
    if value.is_none() {
        vertical = "start";
    }
    (vertical, horizontal)
}

fn meter(out: &mut String, label: &str, color: &str, percent: f64, circular: bool) {
    let _ = write!(out, "<div class='meter' style='color:{color}'>");
    if circular {
        let _ = write!(
            out,
            "<svg class='gauge' viewBox='0 0 40 40' role='meter' aria-label='{label}' aria-valuenow='{percent}'><circle cx='20' cy='20' r='16' stroke='currentColor' stroke-opacity='.22'/><circle cx='20' cy='20' r='16' pathLength='100' stroke='currentColor' stroke-dasharray='{percent} 100' transform='rotate(-90 20 20)'/></svg>"
        );
    } else {
        let _ = write!(
            out,
            "<progress aria-label='{label}' value='{percent}' max='100'></progress>"
        );
    }
    let _ = write!(out, "<small>{label}</small></div>");
}

fn chart(out: &mut String, node: &Value, color: &str) {
    let Some(values) = node["points"].as_array() else {
        return;
    };
    let numbers: Vec<_> = values
        .iter()
        .filter_map(|point| point["y"].as_f64())
        .collect();
    if numbers.is_empty() {
        return;
    }
    let low = numbers.iter().copied().fold(0.0, f64::min);
    let high = numbers.iter().copied().fold(0.0, f64::max);
    let scale = high.abs().max(low.abs()).max(1.0);
    let span = (high / scale - low / scale).max(f64::EPSILON);
    let y = |number: f64| 38.0 - 36.0 * (number / scale - low / scale) / span;
    let x =
        |index: usize| 5.0 + 90.0 * index as f64 / numbers.len().saturating_sub(1).max(1) as f64;
    let _ = write!(
        out,
        "<svg class='chart' viewBox='0 0 100 40' role='img' aria-label='{}' style='color:{color}'>",
        escape(
            &values
                .iter()
                .map(|point| format!("{} {}", point["x"].as_str().unwrap_or_default(), point["y"]))
                .collect::<Vec<_>>()
                .join(", ")
        )
    );
    if node["kind"] == "line" {
        out.push_str("<polyline stroke='currentColor' fill='none' stroke-width='2' points='");
        for (index, number) in numbers.iter().enumerate() {
            let _ = write!(out, "{},{} ", x(index), y(*number));
        }
        out.push_str("'/>");
    } else {
        let width = (80.0 / numbers.len() as f64).min(12.0);
        let base = y(0.0);
        for (index, number) in numbers.iter().enumerate() {
            let vertical = y(*number);
            let left = x(index) - width / 2.0;
            let _ = write!(
                out,
                "<rect x='{left}' y='{}' width='{width}' height='{}' fill='currentColor'/>",
                vertical.min(base),
                (vertical - base).abs()
            );
        }
    }
    out.push_str("</svg>");
}
