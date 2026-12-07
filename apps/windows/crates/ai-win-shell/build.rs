use std::{env, fs, path::PathBuf};

const PACKAGE_NAME: &str = "ATD_WINDOWS_PACKAGE_NAME";
const PUBLISHER: &str = "ATD_WINDOWS_PACKAGE_PUBLISHER";
const APPLICATION_ID: &str = "ATD_WINDOWS_APPLICATION_ID";
const BUILD_NUMBER: &str = "ATD_WINDOWS_BUILD_NUMBER";

fn main() {
    println!("cargo:rerun-if-changed=Atd.manifest");
    println!("cargo:rerun-if-changed=../../package.json");
    for var in [PACKAGE_NAME, PUBLISHER, APPLICATION_ID, BUILD_NUMBER] {
        println!("cargo:rerun-if-env-changed={var}");
    }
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
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc")
    {
        return;
    }
    let development = env::var("PROFILE").as_deref() == Ok("debug");
    let name = if development {
        "com.junerdd.ai.dev"
    } else {
        "com.junerdd.ai"
    };
    let identity = sparse_identity();
    let source = include_str!("Atd.manifest")
        .replace("@ATD_ASSEMBLY_NAME@", name)
        .replace("@ATD_MSIX_IDENTITY@", &identity);
    let path =
        PathBuf::from(env::var_os("OUT_DIR").expect("Cargo provides OUT_DIR")).join("Atd.manifest");
    fs::write(&path, source).expect("Write the Atd executable manifest");
    println!("cargo:rustc-link-arg-bin=atd-shell=/MANIFEST:EMBED");
    println!(
        "cargo:rustc-link-arg-bin=atd-shell=/MANIFESTINPUT:{}",
        path.display()
    );
    // The executable manifest already sets the requested execution level.
    println!("cargo:rustc-link-arg-bin=atd-shell=/MANIFESTUAC:NO");
}

fn sparse_identity() -> String {
    let fields = [PACKAGE_NAME, PUBLISHER, APPLICATION_ID].map(|name| match env::var(name) {
        Ok(value) => Some(xml_attr(&value)),
        Err(env::VarError::NotPresent) => None,
        Err(err) => panic!("Invalid {name}: {err}"),
    });
    match fields {
        [None, None, None] => String::new(),
        [Some(name), Some(publisher), Some(id)] => format!(
            r#"<msix xmlns="urn:schemas-microsoft-com:msix.v1" publisher="{publisher}" packageName="{name}" applicationId="{id}" />"#,
        ),
        _ => panic!(
            "Set {PACKAGE_NAME}, {PUBLISHER}, and {APPLICATION_ID} to the sparse AppxManifest's matching values."
        ),
    }
}

fn xml_attr(value: &str) -> String {
    assert!(
        !value.trim().is_empty()
            && !value
                .chars()
                .any(|ch| ch.is_control() || matches!(ch, '\u{fffe}' | '\u{ffff}')),
        "Sparse package identity values must be nonempty XML attributes."
    );
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
