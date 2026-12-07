use crate::win32::{DropContent, ImageFormat, drop_image};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub(in crate::app) fn import(
    importer: &impl Fn(&[PathBuf]) -> Result<Value, String>,
    content: DropContent,
) -> Value {
    match content {
        DropContent::Paths(batch) => {
            let mut result = if batch.paths.is_empty() {
                failure(&[])
            } else {
                importer(&batch.paths).unwrap_or_else(|_| failure(&batch.paths))
            };
            extend_failures(
                &mut result,
                batch
                    .failures
                    .into_iter()
                    .map(|item| json!({"name":item.name,"reason":item.reason})),
            );
            result
        }
        DropContent::Image { bytes, format } => {
            const NAME: &str = "Pasted image.png";
            let fallback = || failure(&[PathBuf::from(NAME)]);
            let Ok(directory) = tempfile::tempdir() else {
                return fallback();
            };
            let path = directory.path().join(NAME);
            if format == ImageFormat::Bitmap {
                let intermediate = directory.path().join("clipboard.bmp");
                if std::fs::write(&intermediate, bytes).is_err()
                    || drop_image::bmp_to_png(&intermediate, &path).is_err()
                {
                    return fallback();
                }
            } else if std::fs::write(&path, bytes).is_err() {
                return fallback();
            }
            if std::fs::metadata(&path).is_ok_and(|metadata| metadata.len() > 8 * 1024 * 1024) {
                return json!({"resources":[],"folders":[],"failures":[{"name":NAME,"reason":"tooLarge"}]});
            }
            importer(&[path]).unwrap_or_else(|_| fallback())
        }
    }
}

pub(in crate::app) fn failed(content: DropContent) -> Value {
    match content {
        DropContent::Paths(batch) => {
            let mut result = failure(&batch.paths);
            extend_failures(
                &mut result,
                batch
                    .failures
                    .into_iter()
                    .map(|item| json!({"name":item.name,"reason":item.reason})),
            );
            result
        }
        DropContent::Image { .. } => failure(&[PathBuf::from("Pasted image.png")]),
    }
}

fn extend_failures(result: &mut Value, staging: impl Iterator<Item = Value>) {
    if let Some(failures) = result["failures"].as_array_mut() {
        failures.extend(staging);
    }
}

pub(in crate::app) fn failure(paths: &[PathBuf]) -> Value {
    let failures: Vec<_> = paths
        .iter()
        .map(PathBuf::as_path)
        .map(|path: &Path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            json!({ "name": name, "reason": "failed" })
        })
        .collect();
    json!({ "resources": [], "folders": [], "failures": failures })
}
