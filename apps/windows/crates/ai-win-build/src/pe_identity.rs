//! Sparse-MSIX `<msix>` application identity attributes and MSVC `/MANIFEST:EMBED` linker args.

use std::{env, fs, path::PathBuf};

const NAME: &str = "ATD_WINDOWS_PACKAGE_NAME";
const PUBLISHER: &str = "ATD_WINDOWS_PACKAGE_PUBLISHER";
const APPLICATION: &str = "ATD_WINDOWS_APPLICATION_ID";

/// Emits Cargo env directives and formats the `<msix ... />` manifest identity element for `application`.
pub fn attributes(application: &str) -> String {
    for variable in [NAME, PUBLISHER, APPLICATION] {
        println!("cargo:rerun-if-env-changed={variable}");
    }
    if let Ok(shell_id) = env::var(APPLICATION) {
        assert_eq!(
            shell_id, "Atd",
            "The sparse package shell application ID is fixed."
        );
    }
    let debug = env::var("PROFILE").as_deref() == Ok("debug");
    let flavor = if debug {
        "com.junerdd.ai.dev"
    } else {
        "com.junerdd.ai"
    };
    let name = env::var(NAME).unwrap_or_else(|_| flavor.into());
    assert_eq!(
        name, flavor,
        "The sparse package name must match the Cargo profile."
    );
    let publisher = match env::var(PUBLISHER) {
        Ok(publisher) => publisher,
        Err(env::VarError::NotPresent) if debug => "CN=Atd Windows Local Development".into(),
        Err(env::VarError::NotPresent) => return String::new(),
        Err(error) => panic!("Invalid sparse package publisher: {error}"),
    };
    assert!(!publisher.trim().is_empty() && !publisher.chars().any(char::is_control));
    println!("cargo:rustc-env={NAME}={name}");
    println!("cargo:rustc-env={PUBLISHER}={publisher}");
    println!("cargo:rustc-env={APPLICATION}={application}");
    format_msix_element(&publisher, &name, application)
}

fn format_msix_element(publisher: &str, name: &str, application: &str) -> String {
    let publisher = publisher
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;");
    format!(
        r#"<msix xmlns="urn:schemas-microsoft-com:msix.v1" publisher="{publisher}" packageName="{name}" applicationId="{application}" />"#
    )
}

/// Writes the rendered assembly manifest to `OUT_DIR` and emits MSVC embed-manifest link flags.
pub fn link(binary: &str, name: &str, source: &str, identity: &str) {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc")
    {
        return;
    }
    let source = source
        .replace("@ATD_ASSEMBLY_NAME@", name)
        .replace("@ATD_MSIX_IDENTITY@", identity);
    let path =
        PathBuf::from(env::var_os("OUT_DIR").expect("Cargo provides OUT_DIR")).join("Atd.manifest");
    fs::write(&path, source).expect("Write the Windows executable manifest");
    println!("cargo:rustc-link-arg-bin={binary}=/MANIFEST:EMBED");
    println!(
        "cargo:rustc-link-arg-bin={binary}=/MANIFESTINPUT:{}",
        path.display()
    );
    println!("cargo:rustc-link-arg-bin={binary}=/MANIFESTUAC:NO");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_xml_entities_in_sparse_msix_publisher() {
        let xml = format_msix_element(
            r#"CN=Atd & Partners, O="Release""#,
            "com.junerdd.ai",
            "ComputerDriver",
        );
        assert_eq!(
            xml,
            r#"<msix xmlns="urn:schemas-microsoft-com:msix.v1" publisher="CN=Atd &amp; Partners, O=&quot;Release&quot;" packageName="com.junerdd.ai" applicationId="ComputerDriver" />"#
        );
    }
}
