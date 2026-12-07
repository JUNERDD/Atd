use std::env;

#[path = "../../packaging/sparse-msix/pe-icon.rs"]
mod pe_icon;
#[path = "../../packaging/sparse-msix/pe-identity.rs"]
mod pe_identity;

const BUILD_NUMBER: &str = "ATD_WINDOWS_BUILD_NUMBER";

fn main() {
    println!("cargo:rerun-if-env-changed=ATD_WINDOWS_REHEARSAL_MIRROR_ID");
    if let Ok(id) = env::var("ATD_WINDOWS_REHEARSAL_MIRROR_ID") {
        let component = |s: &str| {
            s.len() <= 20
                && !s.starts_with('0')
                && s.parse::<u64>().is_ok_and(|v| v.to_string() == s)
        };
        assert!(
            id.split_once('-')
                .is_some_and(|(run, attempt)| component(run) && component(attempt)),
            "Invalid rehearsal run ID and attempt."
        );
    }
    println!("cargo:rerun-if-changed=Atd.manifest");
    println!("cargo:rerun-if-changed=../../package.json");
    println!("cargo:rerun-if-env-changed={BUILD_NUMBER}");
    let package: serde_json::Value = serde_json::from_str(include_str!("../../package.json"))
        .expect("The Windows package manifest is valid JSON");
    let version = package["version"]
        .as_str()
        .expect("The Windows package declares its version");
    println!("cargo:rerun-if-env-changed=ATD_WINDOWS_RELEASE_VERSION");
    let override_version = env::var("ATD_WINDOWS_RELEASE_VERSION").ok();
    let version = override_version.as_deref().unwrap_or(version);
    assert!(
        version.len() <= 48
            && !version.is_empty()
            && version
                .bytes()
                .all(|b| b.is_ascii_digit() || b".-rc".contains(&b)),
        "Invalid Windows build version"
    );
    let _parsed = semver::Version::parse(version)
        .expect("The Windows release version must be a semantic version");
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
