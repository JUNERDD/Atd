use std::io;

use ai_win_platform::identity::known_folder;
use windows::Win32::UI::Shell::FOLDERID_LocalAppData;

use super::{authority::prepare_directory, reply};

pub(super) fn prepare() -> io::Result<()> {
    let dir = known_folder(&FOLDERID_LocalAppData)?.join("Atd Windows Keyring");
    prepare_directory(&dir)?;
    let value = dir
        .to_str()
        .ok_or_else(|| io::Error::other("LocalAppData path is not valid Unicode"))?;
    reply(value)
}
