use super::{
    media_foundation::Runtime,
    wasapi_audio::{CHANNELS, RATE},
};
use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    Win32::Media::MediaFoundation::*,
    core::{GUID, PCWSTR, Result},
};

pub(super) const FPS: u32 = 30;
pub(super) const TICKS_PER_SECOND: i64 = 10_000_000;

pub(super) struct Writer {
    sink: IMFSinkWriter,
    runtime: Runtime,
    video: u32,
    audio: Option<u32>,
}

impl Writer {
    pub fn open(path: &Path, width: u32, height: u32, audio: bool) -> Result<Self> {
        let runtime = Runtime::load()?;
        let url: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        let open = |hardware| -> Result<(IMFSinkWriter, u32, Option<u32>)> {
            let sink = runtime.writer(PCWSTR(url.as_ptr()), hardware)?;
            // SAFETY: All media types and the writer are local COM interfaces on this MTA.
            unsafe {
                let output = video_type(&runtime, width, height, &MFVideoFormat_H264)?;
                let input = video_type(&runtime, width, height, &MFVideoFormat_RGB32)?;
                let video = sink.AddStream(&output)?;
                sink.SetInputMediaType(video, &input, None)?;
                let audio = if audio {
                    let output = audio_type(&runtime, true)?;
                    let input = audio_type(&runtime, false)?;
                    let stream = sink.AddStream(&output)?;
                    sink.SetInputMediaType(stream, &input, None)?;
                    Some(stream)
                } else {
                    None
                };
                sink.BeginWriting()?;
                Ok((sink, video, audio))
            }
        };
        let (sink, video, audio) = open(true).or_else(|_| open(false))?;
        Ok(Self {
            sink,
            runtime,
            video,
            audio,
        })
    }

    pub fn video(&self, frame: &[u8], pts: i64, duration: i64) -> Result<()> {
        self.write(self.video, frame, pts, duration)
    }

    pub fn audio(&self, pcm: &[u8], pts: i64, duration: i64) -> Result<()> {
        if let Some(stream) = self.audio {
            self.write(stream, pcm, pts, duration)?;
        }
        Ok(())
    }

    pub fn audio_gap(&self, from: i64) -> Result<()> {
        if let Some(stream) = self.audio {
            // SAFETY: Report a discontinuity in the PCM input on its owning MTA.
            unsafe { self.sink.SendStreamTick(stream, from)? };
        }
        Ok(())
    }

    fn write(&self, stream: u32, bytes: &[u8], pts: i64, duration: i64) -> Result<()> {
        let sample = self.runtime.sample(bytes, pts, duration)?;
        // SAFETY: The stream belongs to this writer and the writer retains submitted sample data.
        unsafe { self.sink.WriteSample(stream, &sample) }
    }

    pub fn finish(self) -> Result<()> {
        // SAFETY: This owned sink has completed all writes and runs on its creating MTA.
        unsafe { self.sink.Finalize() }
    }
}

fn video_type(runtime: &Runtime, width: u32, height: u32, subtype: &GUID) -> Result<IMFMediaType> {
    let info = runtime.media_type()?;
    // SAFETY: These SDK attribute keys take the specified values on this local COM type.
    unsafe {
        info.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        info.SetGUID(&MF_MT_SUBTYPE, subtype)?;
        info.SetUINT64(&MF_MT_FRAME_SIZE, pair(width, height))?;
        info.SetUINT64(&MF_MT_FRAME_RATE, pair(FPS, 1))?;
        info.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
        info.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        if subtype == &MFVideoFormat_RGB32 {
            // WGC rows are copied from top to bottom and the input is packed BGRA.
            info.SetUINT32(&MF_MT_DEFAULT_STRIDE, width * 4)?;
        } else {
            let bitrate = (width * height * 4).clamp(500_000, 20_000_000);
            info.SetUINT32(&MF_MT_AVG_BITRATE, bitrate)?;
        }
    }
    Ok(info)
}

fn audio_type(runtime: &Runtime, compressed: bool) -> Result<IMFMediaType> {
    let info = runtime.media_type()?;
    // SAFETY: PCM/AAC stream attributes match the fixed 48 kHz stereo sampler.
    unsafe {
        info.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        info.SetGUID(
            &MF_MT_SUBTYPE,
            if compressed {
                &MFAudioFormat_AAC
            } else {
                &MFAudioFormat_PCM
            },
        )?;
        info.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, CHANNELS)?;
        info.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, RATE)?;
        info.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
        if compressed {
            info.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 16_000)?;
            info.SetUINT32(&MF_MT_AAC_PAYLOAD_TYPE, 0)?;
        } else {
            let align = CHANNELS * 2;
            info.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, align)?;
            info.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, align * RATE)?;
        }
    }
    Ok(info)
}

fn pair(first: u32, second: u32) -> u64 {
    (u64::from(first) << 32) | u64::from(second)
}

#[cfg(test)]
#[path = "mf_writer_tests.rs"]
mod tests;
