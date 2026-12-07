use super::{image_resources, product, version_info};

const PE: usize = 0x80;
const HEADER: usize = PE + 24;
const OPTIONAL_SIZE: usize = 0xf0;
const SECTION: usize = HEADER + OPTIONAL_SIZE;
const RAW: usize = 0x200;
const RVA: usize = 0x1000;
const RESOURCE_SIZE: usize = 0xc00;
const CERTIFICATE: usize = RAW + RESOURCE_SIZE;
const DATA: usize = 0x100;

fn put16(bytes: &mut [u8], at: usize, value: usize) {
    bytes[at..at + 2].copy_from_slice(&(value as u16).to_le_bytes());
}
fn put32(bytes: &mut [u8], at: usize, value: usize) {
    bytes[at..at + 4].copy_from_slice(&(value as u32).to_le_bytes());
}

fn block(key: &str, kind: u16, data: &[u8], children: &[Vec<u8>]) -> Vec<u8> {
    let mut result = vec![0; 6];
    for unit in key.encode_utf16().chain([0]) {
        result.extend(unit.to_le_bytes());
    }
    result.resize(result.len().next_multiple_of(4), 0);
    result.extend_from_slice(data);
    for child in children {
        result.resize(result.len().next_multiple_of(4), 0);
        result.extend(child);
    }
    let length = result.len();
    put16(&mut result, 0, length);
    put16(
        &mut result,
        2,
        if kind == 1 {
            data.len() / 2
        } else {
            data.len()
        },
    );
    put16(&mut result, 4, kind.into());
    result
}

fn text(key: &str, value: &str) -> Vec<u8> {
    let data = value
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    block(key, 1, &data, &[])
}

fn version(label: &str, basename: &str, duplicate: bool) -> Vec<u8> {
    let mut fields = vec![
        text("ProductName", label),
        text("OriginalFilename", basename),
    ];
    if duplicate {
        fields.push(text("OriginalFilename", basename));
    }
    let table = block("040904b0", 1, &[], &fields);
    let localized = block("StringFileInfo", 1, &[], &[table]);
    let translations = block(
        "VarFileInfo",
        0,
        &[],
        &[block("Translation", 0, &[9, 4, 176, 4], &[])],
    );
    let mut fixed = [0; 52];
    put32(&mut fixed, 0, 0xfeef_04bd);
    block("VS_VERSION_INFO", 0, &fixed, &[localized, translations])
}

fn image(resources: &[Vec<u8>]) -> Vec<u8> {
    let mut bytes = vec![0u8; CERTIFICATE + 8 + 256];
    bytes[..2].copy_from_slice(b"MZ");
    put32(&mut bytes, 0x3c, PE);
    bytes[PE..PE + 4].copy_from_slice(b"PE\0\0");
    put16(&mut bytes, PE + 4, 0x8664);
    put16(&mut bytes, PE + 6, 1);
    put16(&mut bytes, PE + 20, OPTIONAL_SIZE);
    put16(&mut bytes, HEADER, 0x20b);
    put32(&mut bytes, HEADER + 60, RAW);
    put32(&mut bytes, HEADER + 108, 16);
    put32(&mut bytes, HEADER + 112 + 16, RVA);
    put32(&mut bytes, HEADER + 112 + 20, RESOURCE_SIZE);
    put32(&mut bytes, HEADER + 112 + 32, CERTIFICATE);
    put32(&mut bytes, HEADER + 112 + 36, 8);
    put32(&mut bytes, SECTION + 8, RESOURCE_SIZE);
    put32(&mut bytes, SECTION + 12, RVA);
    put32(&mut bytes, SECTION + 16, RESOURCE_SIZE);
    put32(&mut bytes, SECTION + 20, RAW);
    let root = &mut bytes[RAW..CERTIFICATE];
    put16(root, 14, 1);
    put32(root, 16, 16);
    put32(root, 20, 0x8000_0020);
    put16(root, 0x20 + 14, 1);
    put32(root, 0x20 + 16, 1);
    put32(root, 0x20 + 20, 0x8000_0040);
    put16(root, 0x40 + 14, resources.len());
    let mut at = DATA;
    for (index, resource) in resources.iter().enumerate() {
        let language = 0x40 + 16 + index * 8;
        let leaf = 0x80 + index * 16;
        put32(root, language, 0x409 + index);
        put32(root, language + 4, leaf);
        put32(root, leaf, RVA + at);
        put32(root, leaf + 4, resource.len());
        root[at..at + resource.len()].copy_from_slice(resource);
        at += resource.len();
    }
    bytes
}

#[test]
fn real_resource_layout_selects_chrome_and_edge_and_rejects_conflicting_languages() {
    let chrome = version("Google Chrome", "chrome.exe", false);
    let edge = version("Microsoft Edge", "msedge.exe", false);
    let google = product::embedded_version(&image(&[chrome.clone(), chrome.clone()])).unwrap();
    let microsoft = product::embedded_version(&image(std::slice::from_ref(&edge))).unwrap();
    assert!(product::identify("chrome.exe", "Google LLC", &google).is_some());
    assert!(product::identify("msedge.exe", "Microsoft Corporation", &microsoft).is_some());
    assert!(product::embedded_version(&image(&[chrome, edge])).is_none());
    assert!(version_info::read_version(&version("Google Chrome", "chrome.exe", true)).is_none());
}

#[test]
fn no_pe_resource_path_can_resolve_into_header_certificate_or_overlay_bytes() {
    let chrome = version("Google Chrome", "chrome.exe", false);
    let original = image(std::slice::from_ref(&chrome));
    for suspicious in [
        0x100,
        RVA - 10,
        RVA + RESOURCE_SIZE,
        RVA + RESOURCE_SIZE + 8,
    ] {
        let mut altered = original.clone();
        put32(&mut altered, RAW + 0x80, suspicious);
        assert!(image_resources::versions(&altered).is_none());
    }
    let mut overlap = original.clone();
    put32(&mut overlap, HEADER + 112 + 32, RAW + DATA);
    assert!(image_resources::versions(&overlap).is_none());
    let mut duplicate_language = image(&[chrome.clone(), chrome]);
    put32(&mut duplicate_language, RAW + 0x40 + 24, 0x409);
    assert!(image_resources::versions(&duplicate_language).is_none());
}
