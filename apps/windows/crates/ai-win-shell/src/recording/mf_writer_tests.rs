use super::*;
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

#[test]
#[ignore = "requires native Windows Media Foundation and H.264/AAC transforms"]
fn native_sink_writes_mp4_with_video_and_audio() {
    // SAFETY: This test uses its own native thread and releases the COM writer before teardown.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }.unwrap();
    let out = tempfile::Builder::new()
        .suffix(".mp4")
        .tempfile()
        .unwrap()
        .into_temp_path();
    let writer = Writer::open(&out, 128, 96, true).unwrap();
    let video = vec![0x80; 128 * 96 * 4];
    let audio = vec![0; (RATE / FPS * CHANNELS * 2) as usize];
    for frame in 0..FPS {
        let start = i64::from(frame) * TICKS_PER_SECOND / i64::from(FPS);
        let end = i64::from(frame + 1) * TICKS_PER_SECOND / i64::from(FPS);
        writer.video(&video, start, end - start).unwrap();
        writer.audio(&audio, start, end - start).unwrap();
    }
    writer.finish().unwrap();
    let bytes = std::fs::read(&out).unwrap();
    // SAFETY: This balances the test thread's COM initialization after the sink has finalized.
    unsafe { CoUninitialize() };
    assert_eq!(&bytes[4..8], b"ftyp");
    assert!(
        bytes.windows(4).any(|part| part == b"moov"),
        "container finalized"
    );
    assert!(
        bytes.windows(4).any(|part| part == b"avc1"),
        "H.264 video track"
    );
    assert!(
        bytes.windows(4).any(|part| part == b"mp4a"),
        "AAC audio track"
    );
}
