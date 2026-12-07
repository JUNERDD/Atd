pub(crate) fn parse_pid_arg(arg: &str) -> Result<Option<u32>, &'static str> {
    if arg.is_empty() || !arg.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("invalid process ID");
    }
    Ok(arg.parse::<u32>().ok().filter(|&pid| pid > 0))
}

pub(crate) fn format_metrics_line(
    pid: u32,
    rss_bytes: u64,
    kernel_ticks: u64,
    user_ticks: u64,
) -> String {
    let cpu_seconds = (kernel_ticks.saturating_add(user_ticks) as f64) / 10_000_000.0;
    format!("{pid} {rss_bytes} {cpu_seconds:.7}")
}

#[cfg(windows)]
mod win {
    use std::{
        ffi::OsString,
        io::{self, Write},
        mem::size_of,
        os::windows::io::{AsRawHandle, OwnedHandle},
    };

    use ai_win_platform::identity::own;
    use windows::Win32::{
        Foundation::{FILETIME, HANDLE, STILL_ACTIVE, WAIT_TIMEOUT},
        System::{
            ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Threading::{
                GetExitCodeProcess, GetProcessTimes, OpenProcess,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_VM_READ,
                WaitForSingleObject,
            },
        },
    };

    use super::{format_metrics_line, parse_pid_arg};
    use crate::policy::invalid;

    fn filetime_ticks(ft: FILETIME) -> u64 {
        (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime)
    }

    pub(crate) fn run(params: &[OsString]) -> io::Result<()> {
        let mut pids = Vec::with_capacity(params.len());
        for raw in params {
            let text = raw.to_str().ok_or_else(|| invalid("invalid process ID"))?;
            if let Some(pid) = parse_pid_arg(text).map_err(invalid)? {
                pids.push(pid);
            }
        }
        let mut output = io::stdout().lock();
        for pid in pids {
            if let Some((rss_bytes, kernel_ticks, user_ticks)) = sample_pid(pid) {
                writeln!(
                    output,
                    "{}",
                    format_metrics_line(pid, rss_bytes, kernel_ticks, user_ticks)
                )?;
            }
        }
        output.flush()
    }

    fn sample_pid(pid: u32) -> Option<(u64, u64, u64)> {
        let (process, has_sync) = open_for_metrics(pid)?;
        let raw = HANDLE(process.as_raw_handle());
        if has_sync {
            // SAFETY: `raw` is a live process handle opened with `PROCESS_SYNCHRONIZE`.
            if unsafe { WaitForSingleObject(raw, 0) } != WAIT_TIMEOUT {
                return None;
            }
        } else {
            let mut exit_code = 0u32;
            // SAFETY: `raw` has `PROCESS_QUERY_LIMITED_INFORMATION` and `exit_code` is writable.
            if unsafe { GetExitCodeProcess(raw, &mut exit_code) }.is_err()
                || exit_code != STILL_ACTIVE.0 as u32
            {
                return None;
            }
        }

        let mut counters = PROCESS_MEMORY_COUNTERS {
            cb: size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
            ..Default::default()
        };
        // SAFETY: `raw` carries query rights and `counters` is an initialized `PROCESS_MEMORY_COUNTERS`.
        if !unsafe {
            K32GetProcessMemoryInfo(
                raw,
                &mut counters,
                size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
            )
        }
        .as_bool()
        {
            return None;
        }

        let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
        // SAFETY: `raw` carries query rights and all four FILETIME outputs are distinct and writable.
        unsafe { GetProcessTimes(raw, &mut created, &mut exited, &mut kernel, &mut user) }.ok()?;
        Some((
            counters.WorkingSetSize as u64,
            filetime_ticks(kernel),
            filetime_ticks(user),
        ))
    }

    fn open_for_metrics(pid: u32) -> Option<(OwnedHandle, bool)> {
        for (rights, has_sync) in [
            (
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_VM_READ,
                true,
            ),
            (
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                true,
            ),
            (PROCESS_QUERY_LIMITED_INFORMATION, false),
        ] {
            // SAFETY: `OpenProcess` requests read-only query/synchronize rights without inheritance.
            if let Ok(raw) = unsafe { OpenProcess(rights, false, pid) }
                && let Ok(handle) = own(raw)
            {
                return Some((handle, has_sync));
            }
        }
        None
    }
}

#[cfg(windows)]
pub(crate) use win::run;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_decimal_pids_and_skips_zero_or_overflow() {
        assert_eq!(parse_pid_arg("4242"), Ok(Some(4242)));
        assert_eq!(parse_pid_arg("0"), Ok(None));
        assert_eq!(parse_pid_arg("9999999999999"), Ok(None));
        assert!(parse_pid_arg("").is_err());
        assert!(parse_pid_arg("-7").is_err());
        assert!(parse_pid_arg("12x").is_err());
    }

    #[test]
    fn formats_working_set_and_100ns_cpu_ticks_in_seconds() {
        assert_eq!(
            format_metrics_line(1204, 104_857_600, 0, 0),
            "1204 104857600 0.0000000"
        );
        assert_eq!(
            format_metrics_line(1204, 52_428_800, 12_500_000, 2_500_001),
            "1204 52428800 1.5000001"
        );
    }
}
