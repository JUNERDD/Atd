//! Validates complete Win32 notification batches before handing any of their events to the index.

use std::ffi::OsString;
use std::mem::offset_of;
use std::os::windows::ffi::OsStringExt;
use std::path::Path;

use windows_sys::Win32::Storage::FileSystem::{
    FILE_ACTION_ADDED, FILE_ACTION_MODIFIED, FILE_ACTION_REMOVED, FILE_ACTION_RENAMED_NEW_NAME,
    FILE_ACTION_RENAMED_OLD_NAME, FILE_ATTRIBUTE_DIRECTORY, FILE_NOTIFY_EXTENDED_INFORMATION,
    FILE_NOTIFY_INFORMATION,
};

use crate::watch::{RawEvent, flags};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Format {
    Extended,
    Basic,
}

impl Format {
    fn layout(self) -> (usize, usize) {
        match self {
            Self::Extended => (
                offset_of!(FILE_NOTIFY_EXTENDED_INFORMATION, FileNameLength),
                offset_of!(FILE_NOTIFY_EXTENDED_INFORMATION, FileName),
            ),
            Self::Basic => (
                offset_of!(FILE_NOTIFY_INFORMATION, FileNameLength),
                offset_of!(FILE_NOTIFY_INFORMATION, FileName),
            ),
        }
    }

    fn kind(self, record: &[u8]) -> Option<u32> {
        match self {
            Self::Extended => {
                let offset = offset_of!(FILE_NOTIFY_EXTENDED_INFORMATION, FileAttributes);
                let attributes = read_u32(record, offset)?;
                Some(if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
                    flags::ITEM_IS_DIR
                } else {
                    0
                })
            }
            Self::Basic => Some(flags::ITEM_TYPE_UNKNOWN),
        }
    }
}

pub(super) fn parse(format: Format, root: &Path, mut bytes: &[u8]) -> Option<Vec<RawEvent>> {
    let (length_offset, name_offset) = format.layout();
    let mut events = Vec::new();
    loop {
        let next = read_u32(bytes, 0)? as usize;
        let action = match read_u32(bytes, 4)? {
            FILE_ACTION_ADDED => flags::ITEM_CREATED,
            FILE_ACTION_REMOVED => flags::ITEM_REMOVED,
            FILE_ACTION_MODIFIED => flags::ITEM_MODIFIED,
            FILE_ACTION_RENAMED_OLD_NAME | FILE_ACTION_RENAMED_NEW_NAME => flags::ITEM_RENAMED,
            _ => return None,
        };
        let length = read_u32(bytes, length_offset)? as usize;
        let end = name_offset.checked_add(length)?;
        if length == 0
            || !length.is_multiple_of(2)
            || (next != 0 && (next < end || !next.is_multiple_of(4)))
        {
            return None;
        }
        let (units, _) = bytes.get(name_offset..end)?.as_chunks::<2>();
        let name: Vec<u16> = units.iter().copied().map(u16::from_le_bytes).collect();
        if !valid_name(&name) {
            return None;
        }
        events.push(RawEvent {
            path: root.join(OsString::from_wide(&name)),
            flags: action | format.kind(bytes)?,
            id: 0,
        });
        if next == 0 {
            return Some(events);
        }
        bytes = bytes.get(next..)?;
    }
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn valid_name(name: &[u16]) -> bool {
    // A kernel name is relative to the watched directory and has no alternate stream suffix.
    // Reject traversal and rooted paths before PathBuf::join can reinterpret the string.
    const DOT: u16 = b'.' as u16;
    const BACKSLASH: u16 = b'\\' as u16;
    const SLASH: u16 = b'/' as u16;
    const COLON: u16 = b':' as u16;
    !name.iter().any(|unit| matches!(*unit, 0 | SLASH | COLON))
        && name
            .split(|unit| *unit == BACKSLASH)
            .all(|part| !part.is_empty() && part != [DOT] && part != [DOT, DOT])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(format: Format, name: &str, action: u32, attributes: u32) -> Vec<u8> {
        let (length_offset, name_offset) = format.layout();
        let units: Vec<_> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let mut result = vec![0; name_offset];
        result[4..8].copy_from_slice(&action.to_le_bytes());
        result[length_offset..length_offset + 4]
            .copy_from_slice(&(units.len() as u32).to_le_bytes());
        if format == Format::Extended {
            let offset = offset_of!(FILE_NOTIFY_EXTENDED_INFORMATION, FileAttributes);
            result[offset..offset + 4].copy_from_slice(&attributes.to_le_bytes());
        }
        result.extend(units);
        result.resize(result.len().next_multiple_of(4), 0);
        result
    }

    #[test]
    fn decodes_both_rename_paths_in_order_and_preserves_directory_type() {
        let format = Format::Extended;
        let root = Path::new(r"C:\Home");
        let mut batch = record(
            format,
            r"上级\之前",
            FILE_ACTION_RENAMED_OLD_NAME,
            FILE_ATTRIBUTE_DIRECTORY,
        );
        let next = (batch.len() as u32).to_le_bytes();
        batch[..4].copy_from_slice(&next);
        batch.extend(record(
            format,
            r"上级\之后",
            FILE_ACTION_RENAMED_NEW_NAME,
            FILE_ATTRIBUTE_DIRECTORY,
        ));
        let events = parse(format, root, &batch).unwrap();
        assert_eq!(events[0].path, root.join(r"上级\之前"));
        assert_eq!(events[1].path, root.join(r"上级\之后"));
        assert!(
            events
                .iter()
                .all(|event| event.flags == flags::ITEM_RENAMED | flags::ITEM_IS_DIR)
        );
    }

    #[test]
    fn a_basic_removal_preserves_the_unknown_type() {
        let root = Path::new(r"C:\Home");
        let bytes = record(Format::Basic, r"notes\deleted", FILE_ACTION_REMOVED, 0);
        let events = parse(Format::Basic, root, &bytes).unwrap();
        assert_eq!(
            events[0].flags,
            flags::ITEM_REMOVED | flags::ITEM_TYPE_UNKNOWN
        );
    }

    #[test]
    fn rejects_escaping_paths_and_incomplete_records() {
        let format = Format::Extended;
        let root = Path::new(r"C:\Home");
        for name in [
            r"..\outside",
            r"sub\..\outside",
            r"\outside",
            r"C:outside",
            r"sub\\path",
        ] {
            let bytes = record(format, name, FILE_ACTION_ADDED, 0);
            assert!(parse(format, root, &bytes).is_none(), "{name}");
        }
        let mut bytes = record(format, "some note.md", FILE_ACTION_ADDED, 0);
        assert!(parse(format, root, &bytes[..bytes.len() - 4]).is_none());
        bytes[..4].copy_from_slice(&4_u32.to_le_bytes());
        assert!(parse(format, root, &bytes).is_none());
    }
}
