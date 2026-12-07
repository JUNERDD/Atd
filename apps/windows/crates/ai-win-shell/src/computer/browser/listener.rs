use std::{
    mem::{offset_of, size_of},
    net::{Ipv4Addr, SocketAddr},
};
use windows::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP_STATE_ESTAB, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        TCP_TABLE_CLASS, TCP_TABLE_OWNER_PID_CONNECTIONS, TCP_TABLE_OWNER_PID_LISTENER,
    },
    Networking::WinSock::AF_INET,
};

/// The browser marker can name only an IPv4 loopback listener opened by the held process.
pub(super) fn owns(address: SocketAddr, pid: u32) -> bool {
    if address.ip() != Ipv4Addr::LOCALHOST || address.port() == 0 {
        return false;
    }
    inspect(TCP_TABLE_OWNER_PID_LISTENER, |rows| {
        let candidates = rows
            .iter()
            .filter(|row| {
                row.local.port() == address.port()
                    && (row.local.ip().is_unspecified() || row.local == address)
            })
            .collect::<Vec<_>>();
        matches!(candidates.as_slice(), [row] if row.local == address && row.pid == pid)
    })
}

pub(super) fn connected(client: SocketAddr, server: SocketAddr, pid: u32) -> bool {
    if client.ip() != Ipv4Addr::LOCALHOST || server.ip() != Ipv4Addr::LOCALHOST || pid == 0 {
        return false;
    }
    inspect(TCP_TABLE_OWNER_PID_CONNECTIONS, |rows| {
        rows.iter().any(|row| {
            row.state == MIB_TCP_STATE_ESTAB.0 as u32
                && row.local == client
                && row.remote == server
                && row.pid == pid
        })
    })
}

struct Row {
    state: u32,
    local: SocketAddr,
    remote: SocketAddr,
    pid: u32,
}

fn inspect(class: TCP_TABLE_CLASS, matches: impl FnOnce(&[Row]) -> bool) -> bool {
    let mut size = 0;
    // SAFETY: No buffer is supplied on the size query. The service writes only size.
    let status =
        unsafe { GetExtendedTcpTable(None, &mut size, false, u32::from(AF_INET.0), class, 0) };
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
                class,
                0,
            )
        };
        if status == ERROR_INSUFFICIENT_BUFFER.0 {
            continue;
        }
        if status != 0 {
            return false;
        }
        return decode(&table, size as usize).is_some_and(|rows| matches(&rows));
    }
    false
}

fn decode(table: &[u32], size: usize) -> Option<Vec<Row>> {
    const WORD: usize = size_of::<u32>();
    const ROW: usize = size_of::<MIB_TCPROW_OWNER_PID>() / WORD;
    const START: usize = offset_of!(MIB_TCPTABLE_OWNER_PID, table) / WORD;
    const ADDRESS: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwLocalAddr) / WORD;
    const PORT: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwLocalPort) / WORD;
    const PID: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwOwningPid) / WORD;
    let count = table.first().copied().unwrap_or(0) as usize;
    let end = count.checked_mul(ROW)?.checked_add(START)?;
    if end > size / WORD {
        return None;
    }
    const REMOTE: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwRemoteAddr) / WORD;
    const REMOTE_PORT: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwRemotePort) / WORD;
    const STATE: usize = offset_of!(MIB_TCPROW_OWNER_PID, dwState) / WORD;
    let endpoint = |addr: u32, port: u32| {
        SocketAddr::from((
            Ipv4Addr::from(addr.to_ne_bytes()),
            u16::from_be(port as u16),
        ))
    };
    Some(
        table
            .get(START..end)?
            .as_chunks::<ROW>()
            .0
            .iter()
            .map(|row| Row {
                state: row[STATE],
                local: endpoint(row[ADDRESS], row[PORT]),
                remote: endpoint(row[REMOTE], row[REMOTE_PORT]),
                pid: row[PID],
            })
            .collect(),
    )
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
        let client = std::net::TcpStream::connect(address).unwrap();
        let (_accepted, peer) = listener.accept().unwrap();
        assert_eq!(client.local_addr().unwrap(), peer);
        assert!(connected(peer, address, std::process::id()));
        assert!(!connected(peer, address, 0));
        drop(listener);
        assert!(!owns(address, std::process::id()));
        let wildcard = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
        let local = SocketAddr::from((Ipv4Addr::LOCALHOST, wildcard.local_addr().unwrap().port()));
        assert!(!owns(local, std::process::id()));
    }
}
