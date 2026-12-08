use super::{
    lost_current::Layout,
    package, pe_content,
    policy::{self, ARCH, Asset},
};
use std::{collections::BTreeSet, io, path::Path};

pub(super) fn version(name: &str, before: &str) -> Option<String> {
    let issuer = if let Some(v) = name.strip_prefix("atd-updater-") {
        v
    } else {
        let n = name.strip_prefix("Atd-")?;
        let (_, end) = n.split_once("-win-")?;
        if ![
            format!("{ARCH}.cat"),
            format!("{ARCH}.trust.json"),
            format!("{ARCH}-full.nupkg"),
        ]
        .iter()
        .any(|s| s == end)
        {
            return None;
        }
        n.split_once("-win-")?.0
    };
    (policy::version(issuer).ok()? < policy::version(before).ok()?).then(|| issuer.into())
}
pub(super) fn verify(
    layout: &mut Layout,
    packages: &Path,
    old: &str,
    references: &[String],
) -> Result<(), String> {
    let versions: BTreeSet<_> = layout
        .files
        .keys()
        .chain(layout.dirs.iter().map(|(p, _)| p))
        .filter(|p| p.parent() == Some(packages))
        .filter_map(|p| version(p.file_name()?.to_str()?, old))
        .collect();
    for v in versions {
        let stem = format!("Atd-{v}-win-{ARCH}");
        let mut asset = Asset {
            package_id: "Atd".into(),
            version: v.clone(),
            kind: "Full".into(),
            file_name: format!("{stem}-full.nupkg"),
            sha256: String::new(),
            size: 1,
        };
        let trust = package::metadata_cached(packages, &asset)?;
        asset.sha256 = trust
            .packages
            .get(&asset.file_name)
            .and_then(|s| s.first())
            .ok_or("Missing historical signed full package digest.")?
            .clone();
        trust.accepts(&asset, &trust.leaf_sha256, &asset.sha256, false)?;
        let tools = packages.join(format!("atd-updater-{v}"));
        let image = tools.join("Update.exe");
        let tool = layout.dirs.iter().any(|(p, _)| p == &tools);
        let mut proven = None;
        for full in [
            packages.join(&asset.file_name),
            packages.join(format!("Atd-{v}-full.nupkg")),
        ] {
            if let Some(held) = layout.files.get(&full) {
                asset.size = held.metadata().map_err(|e| e.to_string())?.len();
                let archive = package::verify_cached(packages, &asset, &full, true)?;
                if tool {
                    proven = Some(
                        super::member::Member::updater(&archive, &mut io::sink())
                            .map_err(|e| e.to_string())?,
                    );
                }
                layout.remove_verified(&full)?;
            }
        }
        if tool {
            if let Some(exact) = proven {
                layout.product(&image, &exact, &trust.leaf_sha256)?;
            } else {
                let cat = packages.join(asset.sidecar("cat"));
                let exe = layout
                    .files
                    .get(&image)
                    .ok_or("Missing historical updater.")?;
                super::authenticode::product(&image, exe, &trust.leaf_sha256)?;
                match super::authenticode::catalog_member_cached(&cat, &image, exe) {
                    Ok(leaf) if leaf == trust.leaf_sha256 => (),
                    Ok(_) => {
                        return Err(
                            "Unexpected signer for the cataloged historical updater.".into()
                        );
                    }
                    Err(error) => {
                        let record = layout
                            .files
                            .get_mut(&packages.join(asset.sidecar("trust.json")))
                            .ok_or("Missing historical trust record.")?;
                        if !super::historical_catalog::legacy(&cat, record, &trust)? {
                            return Err(error);
                        }
                        let exe = layout
                            .files
                            .get_mut(&image)
                            .ok_or("Missing historical updater.")?;
                        let digest = pe_content::digest(exe).map_err(|e| e.to_string())?;
                        if !references.contains(&digest) {
                            return Err("Cannot establish the historical update tool's signed program identity.".into());
                        }
                    }
                }
                layout.remove_verified(&image)?;
            }
        }
        layout.remove_verified(&packages.join(asset.sidecar("cat")))?;
        layout.remove_verified(&packages.join(asset.sidecar("trust.json")))?;
    }
    Ok(())
}
