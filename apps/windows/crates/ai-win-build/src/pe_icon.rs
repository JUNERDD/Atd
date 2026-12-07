//! Windows `.res` `RT_ICON` / `RT_GROUP_ICON` builder backed by canonical 256px brand PNGs.

use std::{env, fs, path::PathBuf};

const RELEASE_ICON: &[u8] =
    include_bytes!("../../../../../packages/ui/src/assets/brands/atd/app-icon-256.png");
const DEV_ICON: &[u8] =
    include_bytes!("../../../../../packages/ui/src/assets/brands/atd/app-icon-dev-256.png");

/// Embeds the profile-appropriate 256px brand PNG into `atd-shell` on Windows MSVC targets.
pub fn link() {
    link_for("atd-shell");
}

/// Embeds the profile-appropriate 256px brand PNG into `binary` on Windows MSVC targets.
pub fn link_for(binary: &str) {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc")
    {
        return;
    }
    let icon = if env::var("PROFILE").as_deref() == Ok("debug") {
        DEV_ICON
    } else {
        RELEASE_ICON
    };
    let target =
        PathBuf::from(env::var_os("OUT_DIR").expect("Cargo provides OUT_DIR")).join("AtdIcon.res");
    fs::write(&target, resources(icon)).expect("Write the Windows executable icon resources");
    println!("cargo:rustc-link-arg-bin={binary}={}", target.display());
}

fn resources(icon: &[u8]) -> Vec<u8> {
    let mut result = Vec::new();
    // Microsoft .res files start with an empty ordinal record. RT_ICON holds the 256x256 brand
    // PNG; RT_GROUP_ICON uses width=0, height=0 to point Explorer at that 256px image.
    record(&mut result, 0, 0, &[]);
    record(&mut result, 3, 1, icon);
    let mut group = vec![0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0];
    group.extend_from_slice(&(icon.len() as u32).to_le_bytes());
    group.extend_from_slice(&1u16.to_le_bytes());
    record(&mut result, 14, 1, &group);
    result
}

fn record(output: &mut Vec<u8>, kind: u16, name: u16, bytes: &[u8]) {
    output.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    output.extend_from_slice(&32u32.to_le_bytes());
    for ordinal in [0xffff, kind, 0xffff, name] {
        output.extend_from_slice(&ordinal.to_le_bytes());
    }
    output.extend_from_slice(&[0; 16]);
    output.extend_from_slice(bytes);
    output.resize(output.len().next_multiple_of(4), 0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_brand_icons_are_exact_256px_pngs_and_build_aligned_res_records() {
        for icon in [RELEASE_ICON, DEV_ICON] {
            assert_eq!(&icon[..8], b"\x89PNG\r\n\x1a\n");
            assert_eq!(&icon[12..16], b"IHDR");
            assert_eq!(u32::from_be_bytes(icon[16..20].try_into().unwrap()), 256);
            assert_eq!(u32::from_be_bytes(icon[20..24].try_into().unwrap()), 256);
            let res = resources(icon);
            assert_eq!(res.len() % 4, 0);
            assert!(res.len() > icon.len() + 96);
        }
    }
}
