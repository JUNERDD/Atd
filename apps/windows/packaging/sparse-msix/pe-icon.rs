use std::{env, fs, path::PathBuf};

pub fn link() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc")
    {
        return;
    }
    let icon = if env::var("PROFILE").as_deref() == Ok("debug") {
        include_bytes!("../../../macos/App/Assets.xcassets/AppIconDev.appiconset/icon_256x256.png")
            .as_slice()
    } else {
        include_bytes!("../../../macos/App/Assets.xcassets/AppIcon.appiconset/icon_256x256.png")
            .as_slice()
    };
    let target =
        PathBuf::from(env::var_os("OUT_DIR").expect("Cargo provides OUT_DIR")).join("AtdIcon.res");
    fs::write(&target, resources(icon)).expect("Write the Windows executable icon resources");
    println!("cargo:rustc-link-arg-bin=atd-shell={}", target.display());
}

fn resources(icon: &[u8]) -> Vec<u8> {
    let mut result = Vec::new();
    // Microsoft .res files start with an empty ordinal record. RT_ICON holds the same original
    // 256px brand PNG used in the installed app; RT_GROUP_ICON points Explorer at that image.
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
