use super::image_resources::{window, word16, word32};

#[derive(Debug, PartialEq, Eq)]
pub struct Version {
    pub product: String,
    pub original: String,
}

/// Parse the embedded VS_VERSION_INFO. Looking up the path with the Win32 version API also reads
/// language-specific MUI files, which are not covered by this executable's verified signature.
pub fn read_version(bytes: &[u8]) -> Option<Version> {
    let root = Block::read(bytes)?;
    if root.key != "VS_VERSION_INFO"
        || root.kind != 0
        || root.data.len() != 52
        || word32(root.data, 0)? != 0xfeef_04bd
    {
        return None;
    }
    let mut version = None;
    let mut has_strings = false;
    let mut has_vars = false;
    root.each(|child| {
        match child.key.as_str() {
            "StringFileInfo" if !has_strings && child.empty_container() => {
                has_strings = true;
                child.each(|table| {
                    if table.key.len() != 8
                        || !table.key.bytes().all(|b| b.is_ascii_hexdigit())
                        || !table.empty_container()
                    {
                        return None;
                    }
                    let current = read_table(table)?;
                    if version
                        .as_ref()
                        .is_some_and(|existing| *existing != current)
                    {
                        return None;
                    }
                    version = Some(current);
                    Some(())
                })?;
            }
            "VarFileInfo" if !has_vars && child.data.is_empty() => has_vars = true,
            _ => return None,
        }
        Some(())
    })?;
    version
}

fn read_table(table: Block<'_>) -> Option<Version> {
    let mut product = None;
    let mut original = None;
    table.each(|entry| {
        let slot = match entry.key.as_str() {
            "ProductName" => &mut product,
            "OriginalFilename" => &mut original,
            _ => return Some(()),
        };
        if slot.is_some() || entry.kind != 1 || !entry.children.is_empty() {
            return None;
        }
        let data = entry
            .data
            .as_chunks::<2>()
            .0
            .iter()
            .copied()
            .map(u16::from_le_bytes);
        let units = data.take_while(|&value| value != 0).collect::<Vec<_>>();
        if units.is_empty()
            || units.len() > 120
            || units.len().checked_mul(2)? + 2 != entry.data.len()
        {
            return None;
        }
        *slot = Some(String::from_utf16(&units).ok()?);
        Some(())
    })?;
    Some(Version {
        product: product?,
        original: original?,
    })
}

struct Block<'a> {
    key: String,
    kind: u16,
    size: usize,
    data: &'a [u8],
    children: &'a [u8],
}

impl<'a> Block<'a> {
    fn read(input: &'a [u8]) -> Option<Self> {
        let size = word16(input, 0)? as usize;
        let bytes = input.get(..size)?;
        let count = word16(bytes, 2)? as usize;
        let kind = word16(bytes, 4)?;
        let mut code = bytes
            .get(6..)?
            .as_chunks::<2>()
            .0
            .iter()
            .copied()
            .map(u16::from_le_bytes);
        let mut key = Vec::new();
        loop {
            let unit = code.next()?;
            if unit == 0 {
                break;
            }
            if key.len() >= 128 {
                return None;
            }
            key.push(unit);
        }
        let data_start = align(8 + 2 * key.len()).min(size);
        let data_len = match kind {
            0 => count,
            1 => count.checked_mul(2)?,
            _ => return None,
        };
        let data = window(bytes, data_start, data_len)?;
        let children = bytes.get(align(data_start + data_len).min(size)..)?;
        Some(Self {
            key: String::from_utf16(&key).ok()?,
            kind,
            size,
            data,
            children,
        })
    }

    fn empty_container(&self) -> bool {
        self.kind == 1 && self.data.is_empty()
    }

    fn each(self, mut visit: impl FnMut(Block<'a>) -> Option<()>) -> Option<()> {
        let mut children = self.children;
        let mut count = 0;
        while !children.is_empty() {
            if children.len() < 4 && children.iter().all(|&b| b == 0) {
                break;
            }
            let child = Self::read(children)?;
            let remaining = align(child.size).min(children.len());
            if remaining == 0 || count >= 256 {
                return None;
            }
            visit(child)?;
            children = children.get(remaining..)?;
            count += 1;
        }
        Some(())
    }
}

fn align(size: usize) -> usize {
    size.next_multiple_of(4)
}
