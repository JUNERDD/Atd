use std::net::SocketAddr;

pub(super) fn marker_socket(marker: &str) -> Option<(String, SocketAddr)> {
    let mut lines = marker.lines();
    let port = lines
        .next()?
        .parse::<u16>()
        .ok()
        .filter(|port| *port != 0)?;
    let path = lines.next()?;
    let id = path.strip_prefix("/devtools/browser/")?;
    if lines.next().is_some()
        || id.is_empty()
        || id.len() > 128
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return None;
    }
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    Some((format!("ws://{address}{path}"), address))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn marker_is_a_single_local_browser_socket_and_not_an_address_override() {
        assert_eq!(
            marker_socket("9911\n/devtools/browser/decafe\n").unwrap().0,
            "ws://127.0.0.1:9911/devtools/browser/decafe"
        );
        for value in [
            "0\n/devtools/browser/decafe",
            "80\n/devtools/page/decafe",
            "80\n/devtools/browser/a?b",
            "80\n/devtools/browser/a\nexternal",
            "http://elsewhere/\n/devtools/browser/decafe",
        ] {
            assert!(marker_socket(value).is_none(), "{value}");
        }
    }
}
