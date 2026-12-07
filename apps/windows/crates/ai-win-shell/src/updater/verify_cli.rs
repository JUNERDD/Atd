use super::{canonical, package, policy::Asset};

pub fn verify_command(args: &[std::ffi::OsString]) -> Option<std::process::ExitCode> {
    if args.first()?.to_str()? == "--canonicalize-update-package" {
        return Some(match &args[1..] {
            [input, output] => match canonical::write(input.as_ref(), output.as_ref()) {
                Ok(()) => std::process::ExitCode::SUCCESS,
                Err(e) => {
                    eprintln!("Atd update canonicalization: {e}");
                    std::process::ExitCode::FAILURE
                }
            },
            _ => {
                eprintln!("Expected <source.nupkg> <new-output.nupkg>.");
                std::process::ExitCode::FAILURE
            }
        });
    }
    if args.first()?.to_str()? != "--verify-update-package" {
        return None;
    }
    let result = (|| {
        let (json, package, rebuilt) = match &args[1..] {
            [asset, file] => (asset, file, false),
            [asset, file, flag] if flag == "--reconstructed" => (asset, file, true),
            _ => {
                return Err(
                    "Expected --verify-update-package <asset.json> <nupkg> [--reconstructed]."
                        .to_string(),
                );
            }
        };
        use std::{fs::File, io::Read, path::Path};
        let asset: Asset = serde_json::from_reader(
            File::open(json)
                .map_err(|e| e.to_string())?
                .take(128 * 1024),
        )
        .map_err(|e| e.to_string())?;
        asset.check()?;
        let path = Path::new(package);
        if path.file_name().and_then(|s| s.to_str()) != Some(&asset.file_name)
            || (rebuilt && asset.kind != "Full")
        {
            return Err("Wrong package filename or reconstruction type.".into());
        }
        package::verify(
            path.parent().ok_or("Missing package directory.")?,
            &asset,
            path,
            rebuilt,
        )
        .map(|_| ())
    })();
    Some(match result {
        Ok(()) => {
            println!("Verified Atd Windows update package.");
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("Atd update verification: {error}");
            std::process::ExitCode::FAILURE
        }
    })
}
