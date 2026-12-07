use std::{
    io,
    mem::{offset_of, size_of},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
};

use windows::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCP6TABLE_OWNER_PID, MIB_TCPROW_OWNER_PID,
        MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
    },
    Networking::WinSock::{AF_INET, AF_INET6},
};

pub(super) fn verified_address(host: &str, port: u16, pid: u32) -> io::Result<SocketAddr> {
    let ipv4 = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let ipv6 = IpAddr::V6(Ipv6Addr::LOCALHOST);
    let choices = match host {
        "127.0.0.1" => [Some(ipv4), None],
        "::1" | "[::1]" => [Some(ipv6), None],
        "localhost" => [Some(ipv4), Some(ipv6)],
        _ => return Err(io::Error::other("Expected a loopback service address")),
    };
    choices
        .into_iter()
        .flatten()
        .map(|ip| SocketAddr::new(ip, port))
        .find(|address| owns(*address, pid).unwrap_or(false))
        .ok_or_else(|| io::Error::other("The recorded service does not own its TCP listener"))
}

pub(super) fn owns(address: SocketAddr, pid: u32) -> io::Result<bool> {
    let records = if address.is_ipv4() {
        let table = tcp_table(u32::from(AF_INET.0))?;
        rows(
            &table,
            offset_of!(MIB_TCPTABLE_OWNER_PID, table),
            size_of::<MIB_TCPROW_OWNER_PID>(),
        )?
        .map(ipv4_row)
        .collect::<Vec<_>>()
    } else {
        let table = tcp_table(u32::from(AF_INET6.0))?;
        rows(
            &table,
            offset_of!(MIB_TCP6TABLE_OWNER_PID, table),
            size_of::<MIB_TCP6ROW_OWNER_PID>(),
        )?
        .map(ipv6_row)
        .collect::<Vec<_>>()
    };
    Ok(unique_exact_owner(records, address, pid))
}

fn unique_exact_owner(
    records: impl IntoIterator<Item = (SocketAddr, u32)>,
    address: SocketAddr,
    pid: u32,
) -> bool {
    let mut matches = records.into_iter().filter(|(candidate, _)| {
        candidate.port() == address.port()
            && (candidate.ip() == address.ip() || candidate.ip().is_unspecified())
    });
    matches.next() == Some((address, pid)) && matches.next().is_none()
}

// GetExtendedTcpTable supplies DWORD-aligned fixed-size rows preceded by a DWORD count.
fn tcp_table(family: u32) -> io::Result<Vec<u32>> {
    let mut len = 0;
    // SAFETY: No output buffer is supplied on the size query; len is writable.
    let status = unsafe {
        GetExtendedTcpTable(
            None,
            &mut len,
            false,
            family,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if status != ERROR_INSUFFICIENT_BUFFER.0 {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    // A listener can appear between the size query and the read. Use the new size for a bounded
    // retry and fail closed if there is no consistent snapshot.
    for _ in 0..3 {
        if !(4..=16 * 1024 * 1024).contains(&len) {
            break;
        }
        let mut output = vec![0u32; (len as usize).div_ceil(size_of::<u32>())];
        // SAFETY: output is aligned and has at least len writable bytes; the API updates len.
        let status = unsafe {
            GetExtendedTcpTable(
                Some(output.as_mut_ptr().cast()),
                &mut len,
                false,
                family,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        match status {
            0 if len as usize <= output.len() * size_of::<u32>() => {
                output.truncate(len as usize / size_of::<u32>());
                return Ok(output);
            }
            error if error == ERROR_INSUFFICIENT_BUFFER.0 => {}
            error => return Err(io::Error::from_raw_os_error(error as i32)),
        }
    }
    Err(io::Error::other("TCP listener table is unavailable"))
}

fn rows(
    table: &[u32],
    offset: usize,
    row_bytes: usize,
) -> io::Result<impl Iterator<Item = &[u32]>> {
    let row_words = row_bytes / size_of::<u32>();
    let start = offset / size_of::<u32>();
    let count = table.first().copied().unwrap_or(0) as usize;
    let end = count
        .checked_mul(row_words)
        .and_then(|words| start.checked_add(words))
        .ok_or_else(|| io::Error::other("Invalid TCP listener table size"))?;
    Ok(table
        .get(start..end)
        .ok_or_else(|| io::Error::other("Truncated TCP listener table"))?
        .chunks_exact(row_words))
}

fn ipv4_row(row: &[u32]) -> (SocketAddr, u32) {
    let ip = Ipv4Addr::from(row[offset_of!(MIB_TCPROW_OWNER_PID, dwLocalAddr) / 4].to_ne_bytes());
    let port = u16::from_be(row[offset_of!(MIB_TCPROW_OWNER_PID, dwLocalPort) / 4] as u16);
    let pid = row[offset_of!(MIB_TCPROW_OWNER_PID, dwOwningPid) / 4];
    (SocketAddr::new(ip.into(), port), pid)
}

fn ipv6_row(row: &[u32]) -> (SocketAddr, u32) {
    let offset = offset_of!(MIB_TCP6ROW_OWNER_PID, ucLocalAddr) / 4;
    let mut bytes = [0; 16];
    for (output, word) in bytes
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(&row[offset..offset + 4])
    {
        *output = word.to_ne_bytes();
    }
    let port = u16::from_be(row[offset_of!(MIB_TCP6ROW_OWNER_PID, dwLocalPort) / 4] as u16);
    let pid = row[offset_of!(MIB_TCP6ROW_OWNER_PID, dwOwningPid) / 4];
    (SocketAddr::new(Ipv6Addr::from(bytes).into(), port), pid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn requires_one_exact_listener_and_refuses_wildcard_or_foreign_owners() {
        let loopback = SocketAddr::from(([127, 0, 0, 1], 43210));
        let wildcard = SocketAddr::from(([0, 0, 0, 0], 43210));
        assert!(unique_exact_owner([(loopback, 10)], loopback, 10));
        assert!(!unique_exact_owner([(loopback, 99)], loopback, 10));
        assert!(!unique_exact_owner([(wildcard, 10)], loopback, 10));
        assert!(!unique_exact_owner(
            [(loopback, 10), (wildcard, 11)],
            loopback,
            10
        ));
    }

    #[test]
    fn windows_tcp_table_reports_our_live_loopback_listener_and_refuses_a_wrong_pid() {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = socket.local_addr().unwrap();
        let pid = std::process::id();
        assert!(owns(address, pid).unwrap());
        assert!(!owns(address, 0).unwrap());
        assert_eq!(
            verified_address("localhost", address.port(), pid).unwrap(),
            address
        );
        drop(socket);
        assert!(!owns(address, pid).unwrap());
    }
}
