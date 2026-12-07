const PIN_EVENT_PREFIX: &str = r"Local\Atd.StoragePin.";

pub(crate) fn valid_pin_event_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(PIN_EVENT_PREFIX) else {
        return false;
    };
    !suffix.is_empty()
        && suffix.len() <= 96
        && suffix.bytes().all(|byte| {
            byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || matches!(byte, b'-' | b'.')
        })
}

#[cfg(windows)]
mod win {
    use std::{
        ffi::OsStr,
        io,
        os::windows::io::{AsRawHandle, OwnedHandle},
        path::Path,
    };

    use ai_win_platform::{
        identity::{io_error, own},
        pipe::OwnerSecurityAttributes,
    };
    use windows::{
        Win32::{
            Foundation::{
                ERROR_ALREADY_EXISTS, ERROR_SHARING_VIOLATION, GENERIC_READ, GetLastError, HANDLE,
                SetLastError, WAIT_OBJECT_0, WIN32_ERROR,
            },
            Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL},
            System::Threading::{
                CreateEventW, EVENT_MODIFY_STATE, INFINITE, OpenEventW, SetEvent,
                WaitForMultipleObjects,
            },
        },
        core::HSTRING,
    };

    use super::valid_pin_event_name;
    use crate::storage::{
        acl::PrivateDescriptor, authority, invalid, open_existing, protect_directory, reply,
    };

    fn parse_event_name(event_name: &OsStr) -> io::Result<&str> {
        event_name
            .to_str()
            .filter(|name| valid_pin_event_name(name))
            .ok_or_else(|| invalid("invalid storage pin event name"))
    }

    pub(in crate::storage) fn pin_directory(
        dir: &Path,
        parent: OwnedHandle,
        event_name: &OsStr,
    ) -> io::Result<()> {
        let event_name = parse_event_name(event_name)?;
        let security = OwnerSecurityAttributes::for_current_user()?;
        let wide_name = HSTRING::from(event_name);
        // SAFETY: Clearing thread last-error and passing live `OwnerSecurityAttributes` + `HSTRING`
        // creates a non-inheritable owner-only (`D:P(A;;GA;;;<sid>)`) manual-reset named event.
        let stop_event = unsafe {
            SetLastError(WIN32_ERROR(0));
            let raw = CreateEventW(Some(security.attributes()), true, false, &wide_name)
                .map_err(io_error)?;
            let prior = GetLastError();
            let owned = own(raw)?;
            if prior == ERROR_ALREADY_EXISTS {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "storage pin event already exists",
                ));
            }
            owned
        };

        let _parents = authority::parents(dir)?;
        let descriptor = PrivateDescriptor::new(true)?;
        protect_directory(dir, &descriptor)?;
        // A no-delete directory handle protects the credential paths until the operation returns.
        let pin = match open_existing(
            dir,
            GENERIC_READ.0 | READ_CONTROL.0,
            FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0,
            true,
        ) {
            Ok(pin) => pin,
            Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION.0 as i32) => {
                return reply("busy");
            }
            Err(error) => return Err(error),
        };
        if !descriptor.matches(pin.as_raw_handle())? {
            return Err(invalid("pinned directory does not have the private DACL"));
        }
        reply("locked")?;

        let handles = [
            HANDLE(parent.as_raw_handle()),
            HANDLE(stop_event.as_raw_handle()),
        ];
        // SAFETY: Both handles remain live and carry SYNCHRONIZE access; blocking with INFINITE
        // performs zero timer polling until the parent exits or `storage-unpin` signals `stop_event`.
        let status = unsafe { WaitForMultipleObjects(&handles, false, INFINITE) };
        if status == WAIT_OBJECT_0 || status.0 == WAIT_OBJECT_0.0 + 1 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    pub(in crate::storage) fn unpin_directory(event_name: &OsStr) -> io::Result<()> {
        let event_name = parse_event_name(event_name)?;
        // SAFETY: `event_name` is a validated `Local\Atd.StoragePin.*` name; `EVENT_MODIFY_STATE`
        // requests signal-only access without handle inheritance.
        let event = unsafe {
            own(
                OpenEventW(EVENT_MODIFY_STATE, false, &HSTRING::from(event_name))
                    .map_err(io_error)?,
            )?
        };
        // SAFETY: `event` is a live event handle opened with `EVENT_MODIFY_STATE`.
        unsafe { SetEvent(HANDLE(event.as_raw_handle())) }.map_err(io_error)
    }
}

#[cfg(windows)]
pub(super) use win::{pin_directory, unpin_directory};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pin_event_names_require_local_storage_pin_prefix_and_safe_suffix() {
        assert!(valid_pin_event_name(
            r"Local\Atd.StoragePin.4200.84422970-8f8b-416b-b09c-4560bf8f195c"
        ));
        for bad in [
            "",
            r"Global\Atd.StoragePin.4200.abcd",
            r"Local\Atd.StoragePin.",
            r"Local\Atd.StoragePin.4200.ABCD",
            r"Local\Atd.StoragePin.4200\nested",
            &format!(r"Local\Atd.StoragePin.{}", "a".repeat(97)),
        ] {
            assert!(!valid_pin_event_name(bad), "{bad}");
        }
    }
}
