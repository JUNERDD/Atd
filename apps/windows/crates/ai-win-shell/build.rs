use std::env;

#[path = "../../packaging/sparse-msix/pe-icon.rs"]
mod pe_icon;
#[path = "../../packaging/sparse-msix/pe-identity.rs"]
mod pe_identity;

const BUILD_NUMBER: &str = "ATD_WINDOWS_BUILD_NUMBER";

fn main() {
    println!("cargo:rerun-if-changed=Atd.manifest");
    println!("cargo:rerun-if-changed=../../package.json");
    println!("cargo:rerun-if-env-changed={BUILD_NUMBER}");
    let package: serde_json::Value = serde_json::from_str(include_str!("../../package.json"))
        .expect("The Windows package manifest is valid JSON");
    let version = package["version"]
        .as_str()
        .expect("The Windows package declares its version");
    let build = env::var(BUILD_NUMBER).unwrap_or_else(|_| version.to_owned());
    assert!(
        build
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
            && !build.is_empty()
    );
    println!("cargo:rustc-env=ATD_APP_VERSION={version}");
    println!("cargo:rustc-env=ATD_APP_BUILD_NUMBER={build}");
    for set in ["AppIcon", "AppIconDev"] {
        println!(
            "cargo:rerun-if-changed=../../../macos/App/Assets.xcassets/{set}.appiconset/icon_256x256.png"
        );
    }
    pe_icon::link();
    let identity = pe_identity::attributes("Atd");
    let name = if env::var("PROFILE").as_deref() == Ok("debug") {
        "com.junerdd.ai.dev"
    } else {
        "com.junerdd.ai"
    };
    pe_identity::link("atd-shell", name, include_str!("Atd.manifest"), &identity);
}
