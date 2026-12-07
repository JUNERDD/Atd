use super::{
    image_resources,
    version_info::{self, Version},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Product {
    pub vendor: &'static str,
    pub label: &'static str,
}

/// Only the Windows Chrome and Edge versioned executables have verified combinations.
/// The basename and signer organization alone also describe unrelated renamed vendor tools.
pub fn identify(basename: &str, signer: &str, version: &Version) -> Option<Product> {
    let product = match (signer, version.product.as_str()) {
        ("Google LLC" | "Google Inc", "Google Chrome") => Product {
            vendor: "chrome",
            label: "Google Chrome",
        },
        ("Microsoft Corporation", "Microsoft Edge") => Product {
            vendor: "edge",
            label: "Microsoft Edge",
        },
        _ => return None,
    };
    let expected = if product.vendor == "chrome" {
        "chrome.exe"
    } else {
        "msedge.exe"
    };
    (basename.eq_ignore_ascii_case(expected) && version.original.eq_ignore_ascii_case(expected))
        .then_some(product)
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
