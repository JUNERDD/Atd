use std::{
    ffi::OsStr,
    fs::File,
    io::{self, Read, Write},
    mem::size_of_val,
    os::windows::io::AsRawHandle,
    ptr,
};

use windows_sys::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::GetVolumeInformationByHandleW,
    System::{
        IO::DeviceIoControl,
        Ioctl::{FILE_ZERO_DATA_INFORMATION, FSCTL_SET_SPARSE, FSCTL_SET_ZERO_DATA},
        Threading::GetProcessId,
    },
};

use crate::{
    capsule::Capsule,
    launch::WATCH_RIGHTS,
    native::{check, creation_time, parent_with_access, stage},
    policy::invalid,
};

const ALIGNMENT: i64 = 8 * 1024 * 1024;

fn open(id: &OsStr, owner: HANDLE) -> io::Result<Capsule> {
    Capsule::open(
        id.to_str()
            .ok_or_else(|| invalid("invalid spool launch ID"))?,
        owner,
    )
}

// Authenticate the actual process that called initialize/reclaim. Creation time rules out PID
// reuse. The capsule DACL keeps the marker and its exact output files away from the AppContainer.
fn process_stamp(handle: HANDLE) -> io::Result<String> {
    // SAFETY: handle is retained and was opened with PROCESS_QUERY_LIMITED_INFORMATION.
    let pid = unsafe { GetProcessId(handle) };
    if pid == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(format!("{pid}:{}", creation_time(handle)?))
}

pub(crate) fn initialize(capsule: &Capsule, service: HANDLE) -> io::Result<()> {
    let owner = process_stamp(service)?;
    for name in ["stdout", "stderr"] {
        let file = capsule.spool(name)?;
        if file.metadata()?.len() != 0 {
            return Err(invalid("sandbox spool must be initialized before writing"));
        }
        stage("enable sparse NTFS sandbox output", make_sparse(&file))?;
    }
    capsule.create("spool.owner")?.write_all(owner.as_bytes())
}

pub(crate) fn reclaim(id: &OsStr, stream: &OsStr, from: &OsStr, through: &OsStr) -> io::Result<()> {
    let caller = parent_with_access(WATCH_RIGHTS)?;
    let capsule = open(id, caller.as_raw_handle())?;
    let mut owner = String::new();
    capsule.spool_owner()?.take(64).read_to_string(&mut owner)?;
    if owner != process_stamp(caller.as_raw_handle())? {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "sandbox spool belongs to another process",
        ));
    }
    let name = match stream.to_str() {
        Some("stdout") => "stdout",
        Some("stderr") => "stderr",
        _ => return Err(invalid("invalid sandbox spool stream")),
    };
    let offset = |value: &OsStr| {
        value
            .to_str()
            .and_then(|text| text.parse::<i64>().ok())
            .filter(|value| *value >= 0 && value % ALIGNMENT == 0)
            .ok_or_else(|| invalid("invalid sandbox spool offset"))
    };
    clear_range(&capsule.spool(name)?, offset(from)?, offset(through)?)
}

fn make_sparse(file: &File) -> io::Result<()> {
    let mut fs = [0u16; 8];
    // SAFETY: the file is live and the UTF-16 filesystem name goes into the writable buffer.
    check(unsafe {
        GetVolumeInformationByHandleW(
            file.as_raw_handle(),
            ptr::null_mut(),
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            fs.as_mut_ptr(),
            fs.len() as u32,
        )
    })?;
    if !fs.starts_with(&[b'N' as u16, b'T' as u16, b'F' as u16, b'S' as u16, 0]) {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "sandbox output reclamation requires NTFS",
        ));
    }
    let mut returned = 0;
    // SAFETY: FSCTL_SET_SPARSE takes an optional input. NULL enables sparseness.
    check(unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            FSCTL_SET_SPARSE,
            ptr::null(),
            0,
            ptr::null_mut(),
            0,
            &mut returned,
            ptr::null_mut(),
        )
    })
}

fn clear_range(file: &File, from: i64, through: i64) -> io::Result<()> {
    if from < 0 || from >= through || through as u64 > file.metadata()?.len() {
        return Err(invalid("sandbox spool range exceeds written output"));
    }
    let range = FILE_ZERO_DATA_INFORMATION {
        FileOffset: from,
        BeyondFinalZero: through,
    };
    let mut returned = 0;
    // SAFETY: The validated range is wholly inside the file. This API does not move the writer's
    // append offset or change EOF. Only the caller's already-consumed prefix is reclaimed.
    check(unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            FSCTL_SET_ZERO_DATA,
            ptr::from_ref(&range).cast(),
            size_of_val(&range) as u32,
            ptr::null_mut(),
            0,
            &mut returned,
            ptr::null_mut(),
        )
    })
}

#[cfg(test)]
mod tests {
    use std::io::{Seek, SeekFrom};

    use super::*;

    #[test]
    fn reclaims_a_prefix_without_changing_eof_or_later_data() -> io::Result<()> {
        let mut file = tempfile::tempfile()?;
        make_sparse(&file)?;
        file.write_all(&vec![17; ALIGNMENT as usize])?;
        file.write_all(b"untouched")?;
        clear_range(&file, 0, ALIGNMENT)?;
        assert_eq!(file.metadata()?.len(), ALIGNMENT as u64 + 9);
        let mut first = [255];
        file.seek(SeekFrom::Start(0))?;
        file.read_exact(&mut first)?;
        assert_eq!(first, [0]);
        file.seek(SeekFrom::Start(ALIGNMENT as u64))?;
        let mut tail = String::new();
        file.read_to_string(&mut tail)?;
        assert_eq!(tail, "untouched");
        assert!(clear_range(&file, ALIGNMENT, ALIGNMENT * 2).is_err());
        Ok(())
    }
}
