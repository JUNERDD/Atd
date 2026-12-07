#[cfg(windows)]
mod pipe_client;

fn main() {
    let Some(origin) = std::env::args_os().nth(1) else {
        exit(64, "expected the caller origin as the first argument");
    };
    let Some(origin) = origin
        .to_str()
        .filter(|value| ai_win_chrome_host::hello::valid_origin(value))
    else {
        exit(64, "expected a Chromium extension origin");
    };
    #[cfg(windows)]
    pipe_client::run(origin);
    #[cfg(not(windows))]
    {
        let _ = origin;
        exit(
            69,
            "Atd is not listening on a Windows Native Messaging pipe",
        );
    }
}

fn exit(code: i32, reason: &str) -> ! {
    if code != 0 {
        eprintln!("atd-chrome-host: {reason}");
    }
    std::process::exit(code)
}
