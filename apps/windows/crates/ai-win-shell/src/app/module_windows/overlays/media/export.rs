use super::{File, Media, Ordering, open_read, regular_length, same_file};
use tempfile::TempPath;

impl Media {
    pub(crate) fn stage_export(&self) -> Result<(TempPath, File), String> {
        let retained = &self.0;
        let sequence = retained.export_sequence.fetch_add(1, Ordering::Relaxed);
        let extension = if self.kind().image() { "png" } else { "mp4" };
        let directory = retained._directory.path();
        let staged = directory.join(format!("export-{sequence}.{extension}"));
        // Keep this name private and scoped to the delivery. The open handle also ensures
        // the worker uses the checked inode if a same-user process replaces its name later.
        std::fs::hard_link(directory.join("capture"), &staged)
            .map_err(|_| "Windows could not stage the local copy.")?;
        let staged = TempPath::try_from_path(staged)
            .map_err(|_| "Windows could not prepare the local copy.")?;
        let file = open_read(&staged)?;
        if !same_file(retained.identity, &file)
            || regular_length(&file, retained.kind)? != retained.bytes
        {
            return Err("The local capture changed before saving.".into());
        }
        Ok((staged, file))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::module_windows::overlays::media::Kind;
    use std::io::{Read, Write};

    #[test]
    fn staged_png_and_mp4_retain_confirmed_bytes_past_the_attachment_limit() {
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x20\x00\x00\x00\x20";
        let mp4 = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41";
        for (kind, extension, header) in [(Kind::Png, "png", png), (Kind::Mp4, "mp4", mp4)] {
            let mut source = tempfile::NamedTempFile::new().unwrap();
            source.write_all(header).unwrap();
            source.as_file().set_len(64 * 1024 * 1024 + 1).unwrap();
            let source = source.into_temp_path();
            let retained = Media::link(&source, kind).unwrap();
            drop(source);

            let (first, mut read) = retained.stage_export().unwrap();
            let (next, _second_read) = retained.stage_export().unwrap();
            assert_eq!(first.extension().unwrap(), extension);
            assert_ne!(&*first, &*next);
            assert_eq!(read.metadata().unwrap().len(), 64 * 1024 * 1024 + 1);
            let mut buffer = [0; 24];
            read.read_exact(&mut buffer).unwrap();
            assert_eq!(&buffer, header);

            let name = first.to_path_buf();
            drop(first);
            assert!(!name.exists());
            assert!(next.is_file());
        }
    }

    #[test]
    fn a_replaced_preview_name_cannot_change_the_export_source() {
        let header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x20\x00\x00\x00\x20";
        let mut source = tempfile::NamedTempFile::new().unwrap();
        source.write_all(header).unwrap();
        let retained = Media::link(&source.into_temp_path(), Kind::Png).unwrap();
        let retained_name = retained.0._directory.path().join("capture");
        let (staged, mut approved_handle) = retained.stage_export().unwrap();
        let removed = retained.0._directory.path().join("replaced");
        std::fs::rename(&retained_name, removed).unwrap();
        std::fs::write(&retained_name, header).unwrap();
        assert!(retained.stage_export().is_err());

        let displaced_stage = retained.0._directory.path().join("old-export");
        std::fs::rename(&staged, displaced_stage).unwrap();
        std::fs::write(&staged, [0; 24]).unwrap();
        let mut bytes = [0; 24];
        approved_handle.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, header);
    }
}
