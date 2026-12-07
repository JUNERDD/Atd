//! Fixed local media resource for the current native result overlay.

mod attachment;
mod export;
pub(crate) use attachment::{AttachmentStatus, ResultAttachment};
mod range;
mod stream;

use ai_win_relay::{Endpoint, RelayState};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    mem::size_of,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, Prefix},
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment, ICoreWebView2WebResourceResponse,
};
use windows::{
    Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FileIdInfo, GetDriveTypeW,
            GetFileInformationByHandleEx,
        },
    },
    core::{HSTRING, Result},
};

pub(crate) const URL: &str = "https://atd-overlay.invalid/media";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Kind {
    Png,
    Mp4,
}

impl Kind {
    pub(crate) fn image(self) -> bool {
        self == Self::Png
    }

    fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Mp4 => "video/mp4",
        }
    }

    fn max_bytes(self) -> u64 {
        match self {
            Self::Png => 160 * 1024 * 1024,
            Self::Mp4 => 4 * 1024 * 1024 * 1024,
        }
    }
}

#[derive(Clone)]
pub(crate) struct Media(Arc<LocalFile>);

struct LocalFile {
    file: Mutex<File>,
    _directory: tempfile::TempDir,
    identity: FILE_ID_INFO,
    export_sequence: AtomicU64,
    bytes: u64,
    kind: Kind,
}

impl Media {
    /// Only shell-owned capture encoders hand a TempPath to this method. The private hard link
    /// preserves the encoded inode even after the capture/import owner releases its own name.
    pub(crate) fn link(path: &tempfile::TempPath, kind: Kind) -> std::result::Result<Self, String> {
        let folder = path
            .parent()
            .filter(|folder| fixed_drive(folder))
            .ok_or("The encoded capture is unavailable for local preview.")?;
        let base = folder
            .canonicalize()
            .map_err(|_| "The encoded capture folder is unavailable.")?;
        if !fixed_drive(&base) {
            return Err("The encoded capture folder is unavailable.".into());
        }
        let input = base.join(
            path.file_name()
                .ok_or("The encoded capture is unavailable.")?,
        );
        let original = open_read(&input)?;
        let identity = id(&original).ok_or("Could not identify the encoded preview.")?;
        let length = regular_length(&original, kind)?;
        let directory = tempfile::Builder::new()
            .prefix("atd-preview-")
            .tempdir_in(base)
            .map_err(|_| "Windows could not prepare the local preview.")?;
        let retained = directory.path().join("capture");
        std::fs::hard_link(&input, &retained)
            .map_err(|_| "Windows could not retain the local preview.")?;
        let mut file = open_read(&retained)?;
        if !same_file(identity, &file) || regular_length(&file, kind)? != length {
            return Err("The local capture changed before preview.".into());
        }
        let mut header = [0; 24];
        file.read_exact(&mut header)
            .map_err(|_| "The encoded preview is incomplete.")?;
        if !expected_header(kind, &header) {
            return Err("The local preview has an unsupported encoding.".into());
        }
        Ok(Self(Arc::new(LocalFile {
            file: Mutex::new(file),
            _directory: directory,
            identity,
            export_sequence: AtomicU64::new(0),
            bytes: length,
            kind,
        })))
    }

    pub(crate) fn kind(&self) -> Kind {
        self.0.kind
    }
}

fn open_read(path: &Path) -> std::result::Result<File, String> {
    OpenOptions::new()
        .read(true)
        // Allow an import owner to remove its original name. Deny writers and preserve access
        // to the file object itself rather than resolving a file symlink.
        .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_DELETE.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .map_err(|_| "The encoded capture is unavailable.".into())
}

fn regular_length(file: &File, kind: Kind) -> std::result::Result<u64, String> {
    let meta = file
        .metadata()
        .map_err(|_| "The encoded capture is unavailable.")?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || !(24..=kind.max_bytes()).contains(&meta.len())
    {
        return Err("The encoded capture is outside the local preview limits.".into());
    }
    Ok(meta.len())
}

pub(in crate::app) fn fixed_drive(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let letter = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) if path.is_absolute() => letter,
        _ => return false,
    };
    const DRIVE_FIXED: u32 = 3;
    let root = HSTRING::from(format!("{}:\\", char::from(letter)));
    // SAFETY: The query accepts a terminated local drive root, filtered above.
    unsafe { GetDriveTypeW(&root) == DRIVE_FIXED }
}

fn same_file(expected: FILE_ID_INFO, retained: &File) -> bool {
    id(retained).is_some_and(|actual| {
        expected.VolumeSerialNumber == actual.VolumeSerialNumber
            && expected.FileId.Identifier == actual.FileId.Identifier
    })
}

fn id(file: &File) -> Option<FILE_ID_INFO> {
    let mut binding = FILE_ID_INFO::default();
    // SAFETY: The read-only file handle and exact output buffer live through the call.
    unsafe {
        GetFileInformationByHandleEx(
            HANDLE(file.as_raw_handle()),
            FileIdInfo,
            (&raw mut binding).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
        .ok()?;
    }
    Some(binding)
}

fn expected_header(kind: Kind, header: &[u8; 24]) -> bool {
    match kind {
        Kind::Png => {
            let width = u32::from_be_bytes(header[16..20].try_into().unwrap());
            let height = u32::from_be_bytes(header[20..24].try_into().unwrap());
            header.starts_with(b"\x89PNG\r\n\x1a\n")
                && header[8..16] == *b"\x00\x00\x00\x0dIHDR"
                && (1..=32_000_000).contains(&(u64::from(width) * u64::from(height)))
        }
        Kind::Mp4 => {
            header[4..8] == *b"ftyp"
                && (8..=4096).contains(&u32::from_be_bytes(header[..4].try_into().unwrap()))
        }
    }
}

pub(crate) struct Preview {
    lease: Arc<Lease>,
    media: Media,
}

struct Lease {
    media: Weak<LocalFile>,
    relay: Arc<RelayState>,
    endpoint: Endpoint,
    live: AtomicBool,
}

impl Lease {
    fn valid(&self) -> bool {
        self.live.load(Ordering::Acquire) && self.relay.endpoint().as_ref() == Some(&self.endpoint)
    }
}

impl Preview {
    pub(crate) fn new(media: Media, relay: Arc<RelayState>, endpoint: Endpoint) -> Self {
        Self {
            lease: Arc::new(Lease {
                media: Arc::downgrade(&media.0),
                relay,
                endpoint,
                live: AtomicBool::new(true),
            }),
            media,
        }
    }

    pub(crate) fn kind(&self) -> &'static str {
        if self.media.kind().image() {
            "image"
        } else {
            "video"
        }
    }

    pub(crate) fn same_source(&self, other: &Self) -> bool {
        self.lease.endpoint == other.lease.endpoint && Arc::ptr_eq(&self.media.0, &other.media.0)
    }

    pub(crate) fn response(
        &self,
        env: &ICoreWebView2Environment,
        verb: &str,
        requested_range: Option<&str>,
    ) -> Result<ICoreWebView2WebResourceResponse> {
        const POLICY: &str = "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin";
        // SAFETY: WebView2 response creation stays on the owning STA. The stream itself is agile
        // and tests the overlay lease and authenticated endpoint on each media read.
        unsafe {
            if !matches!(verb, "GET" | "HEAD")
                || !self.lease.valid()
                || !self.lease.endpoint.owner_is_current()
            {
                return env.CreateWebResourceResponse(
                    None,
                    404,
                    &HSTRING::from("Not Found"),
                    &HSTRING::from(POLICY),
                );
            }
            let media = &self.media.0;
            let Some(range) = range::select(media.bytes, requested_range) else {
                let headers = HSTRING::from(format!(
                    "{POLICY}\r\nContent-Range: bytes */{}",
                    media.bytes
                ));
                return env.CreateWebResourceResponse(
                    None,
                    416,
                    &HSTRING::from("Range Not Satisfiable"),
                    &headers,
                );
            };
            let body =
                (verb == "GET").then(|| stream::open(self.lease.clone(), range.start, range.len()));
            let mut headers = format!(
                "{POLICY}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}",
                media.kind.mime(),
                range.len()
            );
            if requested_range.is_some() {
                headers.push_str(&format!(
                    "\r\nContent-Range: bytes {}-{}/{}",
                    range.start,
                    range.end - 1,
                    media.bytes
                ));
            }
            let (status, reason) = if requested_range.is_some() {
                (206, "Partial Content")
            } else {
                (200, "OK")
            };
            env.CreateWebResourceResponse(
                body.as_ref(),
                status,
                &HSTRING::from(reason),
                &HSTRING::from(headers),
            )
        }
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.lease.live.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn retains_only_the_regular_encoded_local_file() {
        let mut png = tempfile::NamedTempFile::new().unwrap();
        png.write_all(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x20\x00\x00\x00\x20")
            .unwrap();
        let original = png.into_temp_path();
        assert!(Media::link(&original, Kind::Mp4).is_err());
        let retained = Media::link(&original, Kind::Png).unwrap();
        drop(original);
        assert_eq!(retained.0.bytes, 24);
        assert!(retained.0._directory.path().join("capture").is_file());
    }
}
