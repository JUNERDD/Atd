use super::{
    image_resources,
    version_info::{self, Version},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Product {
    pub vendor: &'static str,
    pub label: &'static str,
    pub install_path: Option<&'static str>,
}

/// Authenticate the product using fields read from the same image as the trusted signer.
pub fn identify(basename: &str, signer: &str, version: &Version) -> Option<Product> {
    let (vendor, label, expected, install_path) = match (signer, version.product.as_str()) {
        ("Google LLC" | "Google Inc", "Google Chrome") => {
            ("chrome", "Google Chrome", "chrome.exe", None)
        }
        ("Microsoft Corporation", "Microsoft Edge") => {
            ("edge", "Microsoft Edge", "msedge.exe", None)
        }
        ("Brave Software, Inc.", "Brave Browser") => (
            "brave",
            "Brave",
            "brave.exe",
            Some(r"BraveSoftware\Brave-Browser\Application\brave.exe"),
        ),
        _ => return None,
    };
    (basename.eq_ignore_ascii_case(expected) && version.original.eq_ignore_ascii_case(expected))
        .then_some(Product {
            vendor,
            label,
            install_path,
        })
}

pub(super) fn embedded_version(bytes: &[u8]) -> Option<Version> {
    let resources = image_resources::versions(bytes)?;
    let mut versions = resources.into_iter();
    let version = versions.next().and_then(version_info::read_version)?;
    if versions.any(|entry| version_info::read_version(entry).as_ref() != Some(&version)) {
        return None;
    }
    Some(version)
}

#[cfg(windows)]
pub(super) fn held_version(mut file: &std::fs::File) -> std::io::Result<Version> {
    use super::identity::denied;
    use std::io::{Read, Seek, SeekFrom};
    const IMAGE_LIMIT: u64 = 64 * 1024 * 1024;
    let length = file.metadata()?.len();
    if !(64..=IMAGE_LIMIT).contains(&length) {
        return Err(denied());
    }
    let mut bytes = Vec::with_capacity(length as usize);
    file.seek(SeekFrom::Start(0))?;
    file.take(IMAGE_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != length {
        return Err(denied());
    }
    embedded_version(&bytes).ok_or_else(denied)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brave_stable_requires_exact_signed_product_and_install_path() {
        let brave = Version {
            product: "Brave Browser".into(),
            original: "brave.exe".into(),
        };
        assert_eq!(
            identify("brave.EXE", "Brave Software, Inc.", &brave),
            Some(Product {
                vendor: "brave",
                label: "Brave",
                install_path: Some(r"BraveSoftware\Brave-Browser\Application\brave.exe"),
            })
        );
        assert!(identify("brave.exe", "Brave Software", &brave).is_none());
        assert!(identify("chrome.exe", "Brave Software, Inc.", &brave).is_none());
        for (signer, product, original) in [
            ("Brave Software, Inc.", "Brave Browser", "BraveUpdate.exe"),
            ("Brave Software, Inc.", "Brave Origin", "brave.exe"),
            ("The Chromium Authors", "Chromium", "chrome.exe"),
            ("Google LLC", "Chromium", "chrome.exe"),
            ("THE BROWSER COMPANY OF NEW YORK INC.", "Arc", "Arc.exe"),
        ] {
            assert!(
                identify(
                    original,
                    signer,
                    &Version {
                        product: product.into(),
                        original: original.into(),
                    }
                )
                .is_none()
            );
        }
    }

    #[test]
    fn basename_signer_and_two_embedded_fields_must_agree() {
        let chrome = Version {
            product: "Google Chrome".into(),
            original: "chrome.exe".into(),
        };
        let edge = Version {
            product: "Microsoft Edge".into(),
            original: "msedge.exe".into(),
        };
        assert_eq!(
            identify("Chrome.exe", "Google LLC", &chrome)
                .unwrap()
                .vendor,
            "chrome"
        );
        assert_eq!(
            identify("msedge.exe", "Microsoft Corporation", &edge)
                .unwrap()
                .vendor,
            "edge"
        );
        assert!(identify("chrome.exe", "Microsoft Corporation", &edge).is_none());
        assert!(identify("msedge.exe", "Google LLC", &chrome).is_none());
        assert!(
            identify(
                "msedge.exe",
                "Microsoft Corporation",
                &Version {
                    product: "Microsoft Edge".into(),
                    original: "msedgeupdate.exe".into(),
                }
            )
            .is_none()
        );
        assert!(
            identify(
                "chrome.exe",
                "Google LLC",
                &Version {
                    product: "Google Update".into(),
                    original: "chrome.exe".into(),
                }
            )
            .is_none()
        );
        assert!(
            identify(
                "brave.exe",
                "Brave Software, Inc.",
                &Version {
                    product: "Brave".into(),
                    original: "brave.exe".into(),
                }
            )
            .is_none()
        );
    }
}
