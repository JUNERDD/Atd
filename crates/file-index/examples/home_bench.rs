//! Measures the P6 acceptance numbers on the real home folder: first-walk time, resident memory,
//! query latency, resume time and index size, plus create-to-searchable latency on a temporary
//! folder. Home is only read; the index goes to the data folder given as the first argument.
//! Prints aggregates only, never paths or file names.
//!
//! `cargo run --release -p file-index --example home_bench -- <empty temp dir>`

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use file_index::{FileIndex, IndexOptions, Phase, RootSpec};

/// `SEARCHABLE_EXTENSIONS` of `packages/agent-contracts/src/attachments.ts`, the list the service
/// passes, at the time of writing; refresh it with the format table.
const EXTENSIONS: &str = "\
    txt text log rst adoc tex org nfo md markdown mdx mdc html htm xhtml css scss sass less \
    js mjs cjs jsx ts tsx mts cts vue svelte astro py pyi rb go rs java kt kts scala groovy \
    gradle swift m mm c h cc cpp cxx hpp hh cs fs vb php pl pm lua r dart ex exs erl hs clj \
    elm zig nim jl sol asm s sql sh bash zsh fish ps1 bat cmd proto graphql gql tf hcl cmake \
    mk diff patch nix prisma glsl vert frag wgsl metal erb pbxproj csv tsv json jsonc json5 \
    jsonl ndjson geojson ipynb xcstrings xml xsd xsl xslt rss atom yaml yml plist \
    entitlements ics vcf vtt srt sqlite sqlite3 db toml ini cfg conf properties env lock pdf \
    doc docx rtf odt pages epub xls xlsx xlsm ods numbers ppt pptx odp key png jpg jpeg gif \
    webp heic heif tif tiff bmp avif svg ico mp3 wav m4a aac flac ogg oga opus aif aiff caf \
    mid midi mp4 m4v mov avi mkv webm mpg mpeg 3gp zip tar gz tgz bz2 xz zst 7z rar dmg";
const QUERIES: &[&str] = &[
    "", "a", "readme", "notes", "index", "config", "test", "package", "todo", "plan", "report",
    "main", "doc", "api", "log", "setup", "data", "claude", "resume", "2026",
    // Mid-word, fuzzy, separator-variant, path and CJK queries.
    "eadm", "onfig", "ackag", "sume", "rdme", "pkgjsn", "read_me", "src/main", "docs/", "报告",
    "表",
];
/// The rows the panel shows and the hits the service asks for.
const LIMITS: [usize; 2] = [20, 100];
const WALK_DEADLINE: Duration = Duration::from_secs(540);

fn main() {
    let data = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("usage: home_bench <data dir>"),
    );
    let home = std::env::home_dir().expect("the current user's home directory");
    let extensions: Vec<String> = EXTENSIONS.split(' ').map(str::to_string).collect();

    let started = Instant::now();
    let index = FileIndex::open(&data, IndexOptions::home(&home, extensions.clone())).unwrap();
    index.start().unwrap();
    while index.status().phase != Phase::Watching && started.elapsed() < WALK_DEADLINE {
        std::thread::sleep(Duration::from_millis(100));
    }
    let status = index.status();
    println!(
        "first walk: {:.1?} complete={} files={}",
        started.elapsed(),
        status.phase == Phase::Watching,
        status.scanned_files
    );
    println!(
        "skipped roots: {} error: {:?}",
        status.skipped_roots.len(),
        status.error.is_some()
    );
    report_memory("after walk");

    for limit in LIMITS {
        let mut latencies = Vec::new();
        for _ in 0..20 {
            for query in QUERIES {
                let start = Instant::now();
                let hits = index.query(query, limit).unwrap();
                latencies.push(start.elapsed());
                std::hint::black_box(hits);
            }
        }
        latencies.sort();
        let at = |q: f64| latencies[((latencies.len() - 1) as f64 * q) as usize];
        println!(
            "query latency, limit {limit}, over {}: p50 {:.2?} p95 {:.2?} max {:.2?}",
            latencies.len(),
            at(0.5),
            at(0.95),
            at(1.0)
        );
    }
    report_memory("after queries");
    index.close().unwrap();
    drop(index);

    let reopened = Instant::now();
    let index = FileIndex::open(&data, IndexOptions::home(&home, extensions.clone())).unwrap();
    index.start().unwrap();
    let hits = index.query("readme", 20).unwrap().len();
    println!(
        "reopen+resume: {:.1?} resumed={} readme hits={hits}",
        reopened.elapsed(),
        index.status().resumed
    );
    index.close().unwrap();
    drop(index);
    println!("index size: {} MiB", dir_size(&data) / (1024 * 1024));

    freshness(&extensions);
}

/// Create-to-searchable and rename-to-searchable latency on a temporary folder.
fn freshness(extensions: &[String]) {
    let temp = tempfile::tempdir().unwrap();
    let (home, data) = (temp.path().join("home"), temp.path().join("data"));
    std::fs::create_dir_all(&home).unwrap();
    let options = IndexOptions {
        roots: vec![RootSpec {
            path: home.clone(),
            label: String::new(),
            skips_system_folder: true,
        }],
        extensions: extensions.to_vec(),
    };
    let index = FileIndex::open(&data, options).unwrap();
    index.start().unwrap();
    let started = Instant::now();
    while index.status().phase != Phase::Watching {
        assert!(
            started.elapsed() < WALK_DEADLINE && index.status().error.is_none(),
            "benchmark watcher did not become ready"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    #[cfg(windows)]
    let home = dunce::canonicalize(home).unwrap();
    #[cfg(target_os = "macos")]
    let home = home.canonicalize().unwrap();
    let created = home.join("fresh-bench-file.md");
    let start = Instant::now();
    std::fs::write(&created, "x").unwrap();
    wait_found(&index, "fresh", &created);
    println!("create -> searchable: {:.0?}", start.elapsed());
    let renamed = home.join("renamed-bench-file.md");
    let start = Instant::now();
    std::fs::rename(&created, &renamed).unwrap();
    wait_found(&index, "renamed", &renamed);
    println!("rename -> searchable: {:.0?}", start.elapsed());
    index.close().unwrap();
    drop(index);
}

fn wait_found(index: &FileIndex, query: &str, path: &Path) {
    let started = Instant::now();
    while !index
        .query(query, 20)
        .unwrap()
        .iter()
        .any(|hit| hit.path == path)
    {
        assert!(
            started.elapsed() < WALK_DEADLINE && index.status().error.is_none(),
            "benchmark change was not indexed"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(target_os = "macos")]
fn report_memory(label: &str) {
    println!(
        "rss {label}: {} MiB (peak {} MiB, footprint {} MiB)",
        rss_mib(),
        peak_rss_mib(),
        footprint_mib()
    );
}

#[cfg(windows)]
fn report_memory(label: &str) {
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    let mut memory = PROCESS_MEMORY_COUNTERS_EX {
        cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        ..Default::default()
    };
    // SAFETY: the pseudo-handle denotes this process. The extended structure begins with the
    // base counters and remains writable for the size passed to the API.
    let success = unsafe {
        K32GetProcessMemoryInfo(GetCurrentProcess(), (&raw mut memory).cast(), memory.cb)
    };
    if success == 0 {
        eprintln!(
            "memory counters unavailable: {}",
            std::io::Error::last_os_error()
        );
    } else {
        let mib = 1024 * 1024;
        println!(
            "working set {label}: {} MiB (peak {} MiB, private commit {} MiB)",
            memory.WorkingSetSize / mib,
            memory.PeakWorkingSetSize / mib,
            memory.PrivateUsage / mib
        );
    }
}

#[cfg(target_os = "macos")]
fn rss_mib() -> u64 {
    let pid = std::process::id().to_string();
    let output = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &pid])
        .output()
        .unwrap();
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<u64>()
        .unwrap_or(0)
        / 1024
}

/// Physical footprint, the figure Activity Monitor shows: unlike RSS it leaves out pages malloc
/// has freed but not yet handed back.
#[cfg(target_os = "macos")]
fn footprint_mib() -> u64 {
    // SAFETY: `proc_pid_rusage` fills the zeroed `rusage_info_v2` we own for this process.
    let usage = unsafe {
        let mut usage: libc::rusage_info_v2 = std::mem::zeroed();
        let buffer = (&raw mut usage).cast::<libc::rusage_info_t>();
        libc::proc_pid_rusage(libc::getpid(), libc::RUSAGE_INFO_V2, buffer);
        usage
    };
    usage.ri_phys_footprint / (1024 * 1024)
}

#[cfg(target_os = "macos")]
fn peak_rss_mib() -> u64 {
    // SAFETY: `getrusage` fills the zeroed struct we own.
    let usage = unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &mut usage);
        usage
    };
    // macOS reports bytes.
    usage.ru_maxrss as u64 / (1024 * 1024)
}

fn dir_size(path: &Path) -> u64 {
    std::fs::read_dir(path).map_or(0, |entries| {
        entries
            .flatten()
            .map(|entry| match entry.file_type() {
                Ok(kind) if kind.is_dir() => dir_size(&entry.path()),
                _ => entry.metadata().map_or(0, |meta| meta.len()),
            })
            .sum()
    })
}
