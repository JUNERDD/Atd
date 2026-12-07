use std::ops::Range;

#[derive(Debug)]
struct Section {
    rva: usize,
    virtual_size: usize,
    file: Range<usize>,
}

#[derive(Debug)]
struct Image<'a> {
    bytes: &'a [u8],
    sections: Vec<Section>,
    resources: Range<usize>,
}

/// Authenticode hashes mapped section contents. Restrict resources to one unambiguous section,
/// excluding headers, the certificate table, overlays and ambiguous RVA/file mappings.
pub fn versions(bytes: &[u8]) -> Option<Vec<&[u8]>> {
    let image = Image::read(bytes)?;
    let root = image.rva_to_bytes(&image.resources)?;
    let version_dir = child_directory(root, 0, 16)?; // RT_VERSION
    if resource_entries(root, version_dir)?.len() != 1 {
        return None;
    }
    let locale_dir = child_directory(root, version_dir, 1)?; // VS_VERSION_INFO
    let entries = resource_entries(root, locale_dir)?;
    if entries.is_empty() || entries.len() > 64 {
        return None;
    }
    let mut ids = Vec::new();
    let mut result = Vec::new();
    for entry in entries {
        let id = word32(entry, 0)?;
        let data = word32(entry, 4)?;
        if id > u16::MAX.into() || ids.contains(&id) || data & SUBDIRECTORY != 0 {
            return None;
        }
        ids.push(id);
        let leaf = window(root, data as usize, 16)?;
        let rva = word32(leaf, 0)? as usize;
        let size = word32(leaf, 4)? as usize;
        let end = rva.checked_add(size)?;
        if size == 0
            || size > 65_535
            || word32(leaf, 12)? != 0
            || rva < image.resources.start
            || end > image.resources.end
        {
            return None;
        }
        result.push(image.rva_to_bytes(&(rva..end))?);
    }
    Some(result)
}

impl<'a> Image<'a> {
    fn read(bytes: &'a [u8]) -> Option<Self> {
        if bytes.get(..2)? != b"MZ" {
            return None;
        }
        let pe_offset = word32(bytes, 0x3c)? as usize;
        if pe_offset < 64 || window(bytes, pe_offset, 4)? != b"PE\0\0" {
            return None;
        }
        let coff = window(bytes, pe_offset.checked_add(4)?, 20)?;
        let section_count = word16(coff, 2)? as usize;
        let optional_size = word16(coff, 16)? as usize;
        if !(1..=96).contains(&section_count) {
            return None;
        }
        let optional_offset = pe_offset.checked_add(24)?;
        let optional = window(bytes, optional_offset, optional_size)?;
        let directories = match word16(optional, 0)? {
            0x10b => 96,
            0x20b => 112,
            _ => return None,
        };
        if word32(optional, directories - 4)? < 5 {
            return None;
        }
        let headers = word32(optional, 60)? as usize;
        let table = optional_offset.checked_add(optional_size)?;
        let table_len = section_count.checked_mul(40)?;
        if table.checked_add(table_len)? > headers || headers > bytes.len() {
            return None;
        }
        let resources = directory(optional, directories + 16)?;
        let certificate = directory(optional, directories + 32)?;
        if certificate.start < headers
            || certificate.end > bytes.len()
            || !certificate.start.is_multiple_of(8)
            || certificate.len() < 8
        {
            return None;
        }
        let mut sections = Vec::with_capacity(section_count);
        for row in window(bytes, table, table_len)?.as_chunks::<40>().0 {
            let virtual_size = word32(row, 8)? as usize;
            let rva = word32(row, 12)? as usize;
            let size = word32(row, 16)? as usize;
            let raw = word32(row, 20)? as usize;
            if size == 0 {
                continue;
            }
            let end = raw.checked_add(size)?;
            rva.checked_add(virtual_size.max(size))?;
            if raw < headers || end > bytes.len() || end > certificate.start {
                return None;
            }
            sections.push(Section {
                rva,
                virtual_size,
                file: raw..end,
            });
        }
        sections.sort_unstable_by_key(|section| section.file.start);
        if sections
            .windows(2)
            .any(|pair| pair[0].file.end > pair[1].file.start)
        {
            return None;
        }
        let result = Self {
            bytes,
            sections,
            resources,
        };
        result.rva_to_bytes(&result.resources)?;
        Some(result)
    }

    fn rva_to_bytes(&self, range: &Range<usize>) -> Option<&'a [u8]> {
        let mut matching = self.sections.iter().filter(|section| {
            let end = section.rva + section.virtual_size.max(section.file.len());
            range.start < end && section.rva < range.end
        });
        let section = matching.next()?;
        if matching.next().is_some() {
            return None;
        }
        let start = range.start.checked_sub(section.rva)?;
        let end = range.end.checked_sub(section.rva)?;
        if end > section.file.len() || end > section.virtual_size {
            return None;
        }
        self.bytes
            .get(section.file.start + start..section.file.start + end)
    }
}

const SUBDIRECTORY: u32 = 0x8000_0000;

fn child_directory(root: &[u8], at: usize, wanted: u32) -> Option<usize> {
    let mut found = None;
    for entry in resource_entries(root, at)? {
        if word32(entry, 0)? != wanted {
            continue;
        }
        let data = word32(entry, 4)?;
        if found.is_some() || data & SUBDIRECTORY == 0 {
            return None;
        }
        found = Some((data & !SUBDIRECTORY) as usize);
    }
    found
}

fn resource_entries(bytes: &[u8], at: usize) -> Option<&[[u8; 8]]> {
    let table = bytes.get(at..)?;
    let entries = (word16(table, 12)? as usize).checked_add(word16(table, 14)? as usize)?;
    if entries > 4096 {
        return None;
    }
    Some(
        window(table, 16, entries.checked_mul(8)?)?
            .as_chunks::<8>()
            .0,
    )
}

fn directory(header: &[u8], at: usize) -> Option<Range<usize>> {
    let start = word32(header, at)? as usize;
    let size = word32(header, at + 4)? as usize;
    (start != 0 && size != 0).then_some(start..start.checked_add(size)?)
}

pub(super) fn word16(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(window(bytes, at, 2)?.try_into().ok()?))
}

pub(super) fn word32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(window(bytes, at, 4)?.try_into().ok()?))
}

pub(super) fn window(bytes: &[u8], at: usize, size: usize) -> Option<&[u8]> {
    bytes.get(at..at.checked_add(size)?)
}
