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

#[test]
#[ignore = "requires native Windows Media Foundation and H.264/AAC transforms"]
fn native_sink_preserves_the_long_pcm_gap_in_mp4_timestamps() {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: The last MF interface was released before this MTA guard.
            unsafe { CoUninitialize() };
        }
    }
    // SAFETY: This fixture uses its own Windows test thread for the sink and source reader.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }.unwrap();
    let _apartment = Apartment;
    let runtime = Runtime::load().unwrap();
    let output = tempfile::Builder::new()
        .suffix(".mp4")
        .tempfile()
        .unwrap()
        .into_temp_path();
    let writer = Writer::open(&output, 128, 96, true).unwrap();
    let frame = vec![0x80; 128 * 96 * 4];
    let block = vec![0; (RATE / 100 * CHANNELS * 2) as usize];
    let ten_ms = TICKS_PER_SECOND / 100;
    let resume = 120 * ten_ms;
    writer
        .video(&frame, 0, TICKS_PER_SECOND / i64::from(FPS))
        .unwrap();
    for i in 0..12 {
        writer.audio(&block, i * ten_ms, ten_ms).unwrap();
    }
    writer.audio_gap(12 * ten_ms).unwrap();
    for i in 0..22 {
        writer.audio(&block, resume + i * ten_ms, ten_ms).unwrap();
    }
    for i in 0..8 {
        let duration = TICKS_PER_SECOND / i64::from(FPS);
        writer
            .video(&frame, resume + i * duration, duration)
            .unwrap();
    }
    writer.finish().unwrap();

    let path: Vec<_> = output.as_os_str().encode_wide().chain([0]).collect();
    let mut times = Vec::new();
    // SAFETY: The path is terminated; the reader runs on the initialized MTA and owns
    // reconstituted samples only from the synthetic file created above.
    unsafe {
        let reader = runtime.source_reader(PCWSTR(path.as_ptr())).unwrap();
        reader
            .SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
            .unwrap();
        let track = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
        reader.SetStreamSelection(track, true).unwrap();
        for _ in 0..200 {
            let (mut flags, mut pts, mut sample) = (0, 0, None);
            reader
                .ReadSample(
                    track,
                    0,
                    None,
                    Some(&mut flags),
                    Some(&mut pts),
                    Some(&mut sample),
                )
                .unwrap();
            if sample.is_some() {
                times.push(pts);
            }
            if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                break;
            }
        }
    }
    assert!(times.iter().any(|&pts| pts < 15 * ten_ms), "{times:?}");
    assert!(
        times.iter().any(|&pts| pts >= resume - 4 * ten_ms),
        "{times:?}"
    );
    assert!(
        times
            .windows(2)
            .any(|step| step[1] - step[0] >= 90 * ten_ms),
        "{times:?}"
    );
}
