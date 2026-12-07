mod mailbox;
mod pipe;
mod signature;

pub use mailbox::{absolute_selection, consume, discard, normalize_selection, publish};
pub use pipe::{Identity, Peer, Transport, client_peer, send};

use crate::protocol::Ticket;
use std::os::windows::process::CommandExt;
use std::{
    path::{Path, PathBuf},
    process::Command as Process,
};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;

pub(crate) fn deliver(image: &Path, selections: &[PathBuf]) -> Result<(), String> {
    let _verified = verify_image(image)?;
    let ticket = publish(selections)?;
    launch(image, &ticket)
}

fn launch(image: &Path, ticket: &Ticket) -> Result<(), String> {
    let result = Process::new(image)
        .creation_flags(CREATE_NO_WINDOW.0)
        .arg("--add-files")
        .arg(ticket.name())
        .spawn();
    if let Err(error) = result {
        discard(ticket);
        return Err(format!(
            "Could not open Atd for the Explorer selection: {error}"
        ));
    }
    Ok(())
}

fn verify_image(path: &Path) -> Result<std::fs::File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
    // Hold a reader that denies replacement/write until the child has opened the image.
    let image = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
        .map_err(|e| e.to_string())?;
    let pin = if cfg!(debug_assertions) {
        option_env!("ATD_WINDOWS_DEV_SIGNER_SHA256")
    } else {
        Some(
            option_env!("ATD_WINDOWS_TOAST_SIGNER_SHA256")
                .ok_or("The installed Atd has no publisher certificate pin.")?,
        )
    };
    if let Some(pin) = pin
        && !signature::pin(pin).is_some_and(|digest| signature::matches(&image, path, &digest))
    {
        return Err("Atd's activation executable has an unexpected signature.".into());
    }
    Ok(image)
}
