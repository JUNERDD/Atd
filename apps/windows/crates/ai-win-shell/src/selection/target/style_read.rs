use super::Failure;

pub(in crate::capabilities::surfaces::selection) fn read_style(
    clear_error: impl FnOnce(),
    read: impl FnOnce() -> isize,
    has_error: impl FnOnce() -> bool,
) -> Result<i32, Failure> {
    clear_error();
    let style = read();
    if style == 0 && has_error() {
        return Err(Failure::Protected);
    }
    Ok(style as i32)
}
