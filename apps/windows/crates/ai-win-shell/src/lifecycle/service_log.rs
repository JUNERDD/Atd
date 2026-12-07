use std::{
    fs::{self, File, OpenOptions},
    io,
    os::windows::fs::OpenOptionsExt,
    path::Path,
};

pub(super) fn rotate(data: &Path) -> io::Result<File> {
    let dir = data.join("logs");
    fs::create_dir_all(&dir)?;
    for index in (1..=4).rev() {
        let old = if index == 1 {
            dir.join("service.log")
        } else {
            dir.join(format!("service.{}.log", index - 1))
        };
        match fs::rename(old, dir.join(format!("service.{index}.log"))) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .share_mode(1 | 2 | 4)
        .open(dir.join("service.log"))
}
