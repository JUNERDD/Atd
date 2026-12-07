pub fn approved(blob: Option<&[u8]>) -> Option<bool> {
    let Some(blob) = blob else { return Some(true) };
    match blob {
        [2 | 6, 0, 0, 0, ..] if blob.len() == 12 => Some(true),
        [3 | 7, 0, 0, 0, ..] if blob.len() == 12 => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn respects_both_windows_states_and_refuses_unknown_or_truncated_records() {
        assert_eq!(approved(None), Some(true));
        for (state, enabled) in [(2, true), (3, false), (6, true), (7, false)] {
            let mut entry = [0; 12];
            entry[0] = state;
            assert_eq!(approved(Some(&entry)), Some(enabled));
            assert_eq!(approved(Some(&entry[..1])), None);
            entry[1] = 7;
            assert_eq!(approved(Some(&entry)), None);
        }
        assert_eq!(approved(Some(&[0; 12])), None);
    }
}
