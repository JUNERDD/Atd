use super::now;
use super::targets::{Reply, not_allowed};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
pub(super) fn result(op: &Value, id: &str, url: &str, data: &str) -> Reply {
    let bytes = STANDARD.decode(data).map_err(|_| not_allowed())?;
    let (width, height) = jpeg_size(&bytes).ok_or_else(not_allowed)?;
    let now = now();
    let mut problems = Vec::new();
    if op["include"]["tree"] == true {
        problems.push("treeEmpty");
    }
    if op["include"]["text"] == true {
        problems.push("textUnavailable");
    }
    Ok(
        json!({"kind":"observation","observation":{"ref":{"id":id,"targetRefId":op["targetRef"]["id"],
        "version":1,"capturedAt":now},"url":url,"elements":[],"problems":problems,"capabilities":["read"],
        "screenshot":{"mime":"image/jpeg","base64":data},"capture":{"id":id,"mime":"image/jpeg",
            "width":width,"height":height,"scale":1,"capturedAt":now,
            "frame":{"x":0,"y":0,"width":width,"height":height}}}}),
    )
}

fn jpeg_size(bytes: &[u8]) -> Option<(u16, u16)> {
    if !bytes.starts_with(&[0xff, 0xd8])
        || !bytes.ends_with(&[0xff, 0xd9])
        || bytes.len() > 1_240_000
    {
        return None;
    }
    let mut rest = &bytes[2..];
    while rest.len() >= 9 && rest[0] == 0xff {
        let length = u16::from_be_bytes([rest[2], rest[3]]) as usize;
        if length < 2 || length + 2 > rest.len() {
            return None;
        }
        if matches!(rest[1], 0xc0..=0xc2) {
            if length < 8 {
                return None;
            }
            let height = u16::from_be_bytes([rest[5], rest[6]]);
            let width = u16::from_be_bytes([rest[7], rest[8]]);
            return (1..=8192)
                .contains(&width)
                .then_some((width, height))
                .filter(|(_, h)| (1..=8192).contains(h));
        }
        rest = &rest[length + 2..];
    }
    None
}
