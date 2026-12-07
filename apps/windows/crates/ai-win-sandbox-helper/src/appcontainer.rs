use std::{fmt::Write as _, io, os::windows::io::AsRawHandle, ptr};

use windows_sys::Win32::Security::{
    CreateWellKnownSid,
    Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom},
    EqualSid, FreeSid, GetTokenInformation, PSID, SECURITY_CAPABILITIES, SECURITY_MAX_SID_SIZE,
    SID_AND_ATTRIBUTES, TOKEN_APPCONTAINER_INFORMATION, TOKEN_QUERY, TokenAppContainerSid,
    WinCapabilityInternetClientSid,
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    System::{SystemServices::SE_GROUP_ENABLED, Threading::OpenProcessToken},
};

use crate::{
    acl::Profile,
    native::{check, owned},
    policy::Network,
};

pub(crate) struct Container {
    profile: Profile,
    sid: PSID,
}

pub(crate) fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut bytes = [0u8; N];
    // SAFETY: The RNG receives a live writable buffer and uses the system provider.
    let code = unsafe {
        BCryptGenRandom(
            ptr::null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if code < 0 {
        return Err(io::Error::other(format!(
            "BCryptGenRandom failed: {code:#x}"
        )));
    }
    Ok(bytes)
}

pub(crate) fn random_id() -> io::Result<String> {
    let bytes = random::<16>()?;
    let mut name = String::with_capacity(32);
    for byte in bytes {
        let _ = write!(name, "{byte:02x}");
    }
    Ok(name)
}

impl Container {
    pub(crate) fn new() -> io::Result<Self> {
        let (profile, sid) = Profile::create()?;
        Ok(Self { profile, sid })
    }

    pub(crate) fn release(&mut self) -> io::Result<()> {
        self.profile.release()
    }

    pub(crate) fn record_worker(&self, process: HANDLE) -> io::Result<()> {
        self.profile.record_worker(process)
    }

    pub(crate) fn sid(&self) -> PSID {
        self.sid
    }

    pub(crate) fn verify_process(&self, process: HANDLE) -> io::Result<()> {
        let mut token = ptr::null_mut();
        // SAFETY: process comes from the retained CreateProcessW result; token is writable.
        check(unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) })?;
        let token = owned(token)?;
        let mut buffer = [0usize; 32];
        let mut size = 0;
        // SAFETY: token is open with TOKEN_QUERY; buffer is aligned and exceeds the size of a
        // TOKEN_APPCONTAINER_INFORMATION header followed by the maximum SID bytes.
        check(unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenAppContainerSid,
                buffer.as_mut_ptr().cast(),
                size_of_val(&buffer) as u32,
                &mut size,
            )
        })?;
        // SAFETY: The successful call wrote the matching structure and any SID into buffer.
        let information = unsafe { &*buffer.as_ptr().cast::<TOKEN_APPCONTAINER_INFORMATION>() };
        if information.TokenAppContainer.is_null() {
            return Err(io::Error::other(
                "suspended process does not have an AppContainer token",
            ));
        }
        // SAFETY: Both SIDs are valid while their profile and token buffers are live.
        if unsafe { EqualSid(self.sid, information.TokenAppContainer) } == 0 {
            return Err(io::Error::other(
                "suspended process has the wrong AppContainer token",
            ));
        }
        Ok(())
    }
}

impl Drop for Container {
    fn drop(&mut self) {
        // SAFETY: This SID was allocated by the successful CreateAppContainerProfile call.
        unsafe { FreeSid(self.sid) };
    }
}

/// Backing storage for the sole network capability, kept alive through CreateProcessW.
pub(crate) struct Capability {
    sid: [u32; SECURITY_MAX_SID_SIZE as usize / size_of::<u32>()],
    entry: SID_AND_ATTRIBUTES,
}

impl Capability {
    pub(crate) fn new(network: Network) -> io::Result<Option<Box<Self>>> {
        if network == Network::Denied {
            return Ok(None);
        }
        let mut result = Box::new(Self {
            sid: [0; _],
            entry: SID_AND_ATTRIBUTES::default(),
        });
        let mut len = size_of_val(&result.sid) as u32;
        let sid = result.sid.as_mut_ptr().cast();
        // SAFETY: sid is aligned and points to SECURITY_MAX_SID_SIZE bytes of writable storage.
        check(unsafe {
            CreateWellKnownSid(
                WinCapabilityInternetClientSid,
                ptr::null_mut(),
                sid,
                &mut len,
            )
        })?;
        result.entry = SID_AND_ATTRIBUTES {
            Sid: sid,
            Attributes: SE_GROUP_ENABLED as u32,
        };
        Ok(Some(result))
    }

    pub(crate) fn for_process(
        container: &Container,
        capability: Option<&Self>,
    ) -> SECURITY_CAPABILITIES {
        SECURITY_CAPABILITIES {
            AppContainerSid: container.sid(),
            Capabilities: capability.map_or(ptr::null_mut(), |value| {
                ptr::from_ref(&value.entry).cast_mut()
            }),
            CapabilityCount: u32::from(capability.is_some()),
            Reserved: 0,
        }
    }
}
