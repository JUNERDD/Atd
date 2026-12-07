use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::{Path, PathBuf},
    ptr,
};

use windows_sys::Win32::{
    Foundation::HANDLE,
    Security::{
        ACCESS_ALLOWED_ACE, ACL,
        Authorization::{ConvertStringSidToSidW, GetSecurityInfo, SE_FILE_OBJECT},
        DACL_SECURITY_INFORMATION, EqualSid, GetAce, GetSecurityDescriptorControl,
        INHERIT_ONLY_ACE, INHERITED_ACE, OWNER_SECURITY_INFORMATION, SE_DACL_PROTECTED,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ALL_ACCESS, FILE_APPEND_DATA, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_WRITE_DATA, GetFileInformationByHandle,
        READ_CONTROL, SYNCHRONIZE,
    },
    System::SystemServices::ACCESS_ALLOWED_ACE_TYPE,
};

use crate::{
    native::{Local, check, equal_path, status, wide},
    policy::{Policy, invalid},
    storage::current_user_sid,
};

pub(crate) use crate::broker_request::is_id;

#[path = "capsule_lifecycle.rs"]
pub(crate) mod lifecycle;

#[path = "capsule_owner.rs"]
mod owner;

use lifecycle::Registry;
use owner::LaunchOwner;

pub(crate) struct Capsule {
    pub id: String,
    directory: PathBuf,
    base: PathBuf,
    _owner: File,
    _registry: Registry,
    _directory: File,
}

impl Capsule {
    pub(crate) fn from_path(policy: &Path, service: HANDLE) -> io::Result<Self> {
        let id = policy
            .parent()
            .and_then(Path::file_name)
            .and_then(OsStr::to_str)
            .and_then(|name| name.strip_prefix("launch-"))
            .ok_or_else(|| invalid("unknown sandbox launch capsule"))?;
        let capsule = Self::open(id, service)?;
        if !equal_path(
            capsule.directory.join("policy.json").as_os_str(),
            policy.as_os_str(),
        ) {
            if !policy.is_absolute() {
                return Err(invalid("sandbox policy path must be absolute"));
            }
            let canonical = fs::canonicalize(policy)?;
            if !equal_path(
                capsule.directory.join("policy.json").as_os_str(),
                canonical.as_os_str(),
            ) {
                return Err(invalid(
                    "sandbox policy is outside its trusted launch capsule",
                ));
            }
        }
        Ok(capsule)
    }

    pub(crate) fn open(id: &str, service: HANDLE) -> io::Result<Self> {
        if !is_id(id) {
            return Err(invalid("invalid sandbox launch ID"));
        }
        let registry = Registry::open(false)?;
        let owner = registry.owner_path(LaunchOwner::read(service)?);
        let owner_pin = directory_pin(&owner)?;
        let directory = owner.join(format!("launch-{id}"));
        let directory_pin = directory_pin(&directory)?;
        Ok(Self {
            id: id.into(),
            directory,
            base: registry.base.clone(),
            _owner: owner_pin,
            _registry: registry,
            _directory: directory_pin,
        })
    }

    pub(crate) fn verify_started(&self) -> io::Result<()> {
        self.open_input("guardian.started").map(drop)
    }

    pub(crate) fn finished(&self) -> io::Result<bool> {
        match self.open_input("guardian.done") {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn policy(&self) -> io::Result<Policy> {
        const LIMIT: u64 = 1024 * 1024;
        let mut json = Vec::new();
        self.open_input("policy.json")?
            .take(LIMIT + 1)
            .read_to_end(&mut json)?;
        if json.len() as u64 > LIMIT {
            return Err(invalid("sandbox policy exceeds 1 MiB"));
        }
        let policy = Policy::parse(&json)?;
        for path in policy.read_roots.iter().chain(&policy.write_roots) {
            let root = crate::runtime_paths::policy_root(&policy, path)?;
            if contains(&root, &self.base) || contains(&self.base, &root) {
                return Err(invalid("sandbox launch metadata overlaps an access root"));
            }
        }
        Ok(policy)
    }

    pub(crate) fn key(&self) -> io::Result<[u8; 32]> {
        let mut bytes = Vec::new();
        self.open_input("ipc.key")?
            .take(65)
            .read_to_end(&mut bytes)?;
        let hex = std::str::from_utf8(&bytes).map_err(io::Error::other)?;
        if hex.len() != 64 || !hex.is_ascii() || !is_id(&hex[..32]) || !is_id(&hex[32..]) {
            return Err(invalid("invalid sandbox IPC key"));
        }
        let mut key = [0; 32];
        for (index, slot) in key.iter_mut().enumerate() {
            let start = index * 2;
            *slot = u8::from_str_radix(&hex[start..start + 2], 16).map_err(io::Error::other)?;
        }
        Ok(key)
    }

    pub(crate) fn output(&self, name: &'static str) -> io::Result<File> {
        let file = open(
            &self.directory.join(name),
            FILE_APPEND_DATA,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        )?;
        verify(&file, false)?;
        Ok(file)
    }

    /// Separate from the worker's append-only handle, with only the rights needed by FSCTL.
    pub(crate) fn spool(&self, name: &'static str) -> io::Result<File> {
        if !matches!(name, "stdout" | "stderr") {
            return Err(invalid("invalid sandbox spool stream"));
        }
        let file = open(
            &self.directory.join(name),
            FILE_WRITE_DATA,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
        )?;
        verify(&file, false)?;
        Ok(file)
    }

    pub(crate) fn spool_owner(&self) -> io::Result<File> {
        self.open_input("spool.owner")
    }

    pub(crate) fn create(&self, name: &'static str) -> io::Result<File> {
        create_file(&self.directory.join(name))
    }

    pub(crate) fn mark(&self, name: &'static str) -> io::Result<()> {
        self.create(name)?.flush()
    }

    fn open_input(&self, name: &'static str) -> io::Result<File> {
        let file = open(&self.directory.join(name), FILE_READ_DATA, FILE_SHARE_READ)?;
        verify(&file, false)?;
        Ok(file)
    }
}

fn contains(root: &Path, candidate: &Path) -> bool {
    candidate
        .ancestors()
        .any(|path| equal_path(root.as_os_str(), path.as_os_str()))
}

fn open(path: &Path, access: u32, share: u32) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access | READ_CONTROL | FILE_READ_ATTRIBUTES | SYNCHRONIZE)
        .share_mode(share)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
}

fn create_file(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .access_mode(FILE_WRITE_DATA | READ_CONTROL | FILE_READ_ATTRIBUTES | SYNCHRONIZE)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    verify(&file, false)?;
    Ok(file)
}

fn directory_pin(path: &Path) -> io::Result<File> {
    let file = open(
        path,
        FILE_LIST_DIRECTORY,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
    )?;
    verify(&file, true)?;
    Ok(file)
}

pub(crate) fn verify(file: &File, directory: bool) -> io::Result<()> {
    let handle = file.as_raw_handle();
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The file handle is live; info is a writable output.
    check(unsafe { GetFileInformationByHandle(handle, &mut info) })?;
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(invalid(
            "launch capsule contains a reparse point or linked file",
        ));
    }
    verify_acl(handle)
}

fn verify_acl(file: HANDLE) -> io::Result<()> {
    let user = wide(current_user_sid()?);
    let mut sid = Local(ptr::null_mut());
    // SAFETY: The string and output slot are valid; Local owns the returned allocation.
    check(unsafe { ConvertStringSidToSidW(user.as_ptr(), &mut sid.0) })?;
    let mut owner = ptr::null_mut();
    let mut acl: *mut ACL = ptr::null_mut();
    let mut security = Local(ptr::null_mut());
    // SAFETY: file is live and the descriptor owns the returned owner and ACL.
    status(unsafe {
        GetSecurityInfo(
            file,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            ptr::null_mut(),
            &mut acl,
            ptr::null_mut(),
            &mut security.0,
        )
    })?;
    let mut control = 0;
    let mut revision = 0;
    // SAFETY: The descriptor remains live and the outputs are distinct.
    check(unsafe { GetSecurityDescriptorControl(security.0, &mut control, &mut revision) })?;
    let denied = || {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "launch capsule is not private to the current user",
        )
    };
    if owner.is_null() || acl.is_null() {
        return Err(denied());
    }
    // SAFETY: Non-null owner and ACL point into the retained validated descriptor.
    let trusted = unsafe { EqualSid(owner, sid.0) != 0 && (*acl).AceCount == 1 };
    if !trusted {
        return Err(denied());
    }
    let mut entry = ptr::null_mut();
    // SAFETY: Exactly one ACE is present; entry is a writable output pointer.
    check(unsafe { GetAce(acl, 0, &mut entry) })?;
    // SAFETY: Windows has returned a live ACE header. Verify type before accessing its SID/mask.
    let header = unsafe { &*entry.cast::<windows_sys::Win32::Security::ACE_HEADER>() };
    if u32::from(header.AceType) != ACCESS_ALLOWED_ACE_TYPE
        || usize::from(header.AceSize) < std::mem::size_of::<ACCESS_ALLOWED_ACE>()
        || u32::from(header.AceFlags) & INHERIT_ONLY_ACE != 0
        || (control & SE_DACL_PROTECTED == 0 && u32::from(header.AceFlags) & INHERITED_ACE == 0)
    {
        return Err(denied());
    }
    // SAFETY: The type and size match an ACCESS_ALLOWED_ACE and Windows validated the ACL.
    let ace = unsafe { &*entry.cast::<ACCESS_ALLOWED_ACE>() };
    // SAFETY: SidStart is the start of the SID in the live ACE.
    let matches_user =
        unsafe { EqualSid(ptr::from_ref(&ace.SidStart).cast_mut().cast(), sid.0) } != 0;
    if ace.Mask != FILE_ALL_ACCESS || !matches_user {
        return Err(denied());
    }
    Ok(())
}
