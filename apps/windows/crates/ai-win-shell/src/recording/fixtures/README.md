# Windows recording audio timeline verification

Run the host fixture from the workspace root.

```sh
node apps/windows/crates/ai-win-shell/src/recording/fixtures/timeline.mjs
node apps/windows/crates/ai-win-shell/src/recording/fixtures/worker_timeline.mjs
```

It uses the production recording encoder, segment clock, command mailbox, and bounded PCM queue. Device frames and the sink are captured as synthetic inputs and outputs. At 30 fps, the worker records at 100 ms, stalls through 1200 ms, and receives independent 10 ms microphone and loopback packets. The microphone marker sampled at 1210 ms must be encoded at 1210 ms. The second endpoint begins at 1215 ms and mixes only with the corresponding microphone frames. Backlog recovery is capped at 16 blocks and emits a Media Foundation stream tick. The tests also cover paused wall time, rapid pause and resume, stale generations, PCM sharing across a packet overlap, pre-roll, and stopping before a pending sample.

The worker fixture uses the real `Worker::start`, recording command clock, and encoder with synthetic devices and sink. It holds the first video write while the user pauses and resumes, then checks that the first new frame uses the accumulated active time and that the old PCM stays in the first segment. It also covers resuming after the worker has observed the pause, stopping before a blocked sink returns, and the existing English and Chinese Pause, Resume, and Stop controls.

On native Windows with the Media Foundation H.264 and AAC transforms installed, run both commands on the active architecture. Use `$target = 'x86_64-pc-windows-msvc'` on x64 or `$target = 'aarch64-pc-windows-msvc'` on arm64.

```powershell
cargo test --locked --offline -p ai-win-shell --target $target native_sink_writes_mp4_with_video_and_audio -- --ignored
cargo test --locked --offline -p ai-win-shell --target $target native_sink_preserves_the_long_pcm_gap_in_mp4_timestamps -- --ignored
```

The second fixture writes an MP4 with an input stream tick and reads back its AAC timestamps. It requires audio before and after the gap and at least 900 ms between adjacent packets. Neither command uses a physical endpoint. On Windows 10 21H2+ and Windows 11 22H2+ for both architectures, also verify a user-selected source with live microphone and loopback, pause and resume, and removal and return of the selected endpoint. Check that endpoint removal becomes visible, resumption uses the selected input, and the two live sources stay in time with the video.
