use std::{
    mem::{offset_of, size_of},
    net::{Ipv4Addr, SocketAddr},
};
use windows::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        TCP_TABLE_OWNER_PID_LISTENER,
    },
    Networking::WinSock::AF_INET,
};

/// The browser marker can name only an IPv4 loopback listener opened by the held process.
pub(super) fn owns(address: SocketAddr, pid: u32) -> bool {
    if address.ip() != Ipv4Addr::LOCALHOST || address.port() == 0 {
        return false;
    }
    let mut size = 0;
    // SAFETY: No buffer is supplied on the size query. The service writes only size.
    let status = unsafe {
        GetExtendedTcpTable(
            None,
            &mut size,
            false,
            u32::from(AF_INET.0),
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if status != ERROR_INSUFFICIENT_BUFFER.0 {
        return false;
    }
    for _ in 0..3 {
        if !(4..=16 * 1024 * 1024).contains(&size) {
            return false;
        }
        let mut table = vec![0u32; (size as usize).div_ceil(size_of::<u32>())];
        // SAFETY: The DWORD-aligned buffer is at least size bytes and remains live.
        let status = unsafe {
            GetExtendedTcpTable(
                Some(table.as_mut_ptr().cast()),
                &mut size,
                false,
                u32::from(AF_INET.0),
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if status == ERROR_INSUFFICIENT_BUFFER.0 {
            continue;
        }
        if status != 0 {
            return false;
        }
        return matches_table(&table, size as usize, address.port(), pid);
    }
    false
}

fn matches_table(table: &[u32], size: usize, port: u16, pid: u32) -> bool {
    const WORD: usize = size_of::<u32>();
    const ROW: usize = size_of::<MIB_TCPROW_OWNER_PID>() / WORD;
    const START: usize = offset_of!(MIB_TCPTABLE_OWNER_PID, table) / WORD;
    const ADDRESS: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwLocalAddr) / WORD;
    const PORT: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwLocalPort) / WORD;
    const PID: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwOwningPid) / WORD;
    let count = table.first().copied().unwrap_or(0) as usize;
    let Some(rows) = count
        .checked_mul(ROW)
        .and_then(|words| words.checked_add(START))
        .filter(|end| *end <= size / WORD)
        .and_then(|end| table.get(START..end))
    else {
        return false;
    };
    let any = Ipv4Addr::UNSPECIFIED;
    let local = Ipv4Addr::LOCALHOST;
    let mut candidates = rows.as_chunks::<ROW>().0.iter().filter_map(|row| {
        let ip = Ipv4Addr::from(row[ADDRESS].to_ne_bytes());
        (u16::from_be(row[PORT] as u16) == port && (ip == any || ip == local))
            .then_some((ip, row[PID]))
    });
    candidates.next() == Some((local, pid)) && candidates.next().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn windows_listener_checks_the_signed_process_pid_and_exact_loopback_binding() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        assert!(owns(address, std::process::id()));
        assert!(!owns(address, 0));
        drop(listener);
        assert!(!owns(address, std::process::id()));
        let wildcard = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
        let local = SocketAddr::from((Ipv4Addr::LOCALHOST, wildcard.local_addr().unwrap().port()));
        assert!(!owns(local, std::process::id()));
    }
}
