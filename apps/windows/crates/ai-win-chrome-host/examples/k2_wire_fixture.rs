use ai_win_chrome_host::framing;
use serde_json::json;
use std::io;

const BOUNDARY: usize = 32 * 1024 * 1024;

fn main() -> io::Result<()> {
    let over = std::env::args().nth(1).is_some_and(|arg| arg == "over");
    let mut frame = json!({"v":1,"t":"cdp","conn":"native-fixture","msg":""});
    let shell = serde_json::to_string(&frame)?.encode_utf16().count();
    // Include an escaped character and a non-BMP character among ASCII slices.
    let tail = "\\é🦉";
    let encoded_tail = serde_json::to_string(tail)?.encode_utf16().count() - 2;
    frame["msg"] = json!(format!(
        "{}{tail}",
        "a".repeat(BOUNDARY - shell - encoded_tail + usize::from(over))
    ));
    let mut stdout = io::stdout().lock();
    let result = framing::send(&mut stdout, &frame, "native-fixture-boundary");
    if over {
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::InvalidData);
        return Ok(());
    }
    result
}
