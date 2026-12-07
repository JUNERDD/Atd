use super::{CHANNELS, RATE, abort};
use crate::capabilities::surfaces::recording::{
    endpoint_permit::Permit,
    pcm::{FRAME_BYTES, MAX_PACKET_FRAMES, Packet},
    qpc::Reference,
};
use std::time::Instant;
use wasapi::{
    AudioCaptureClient, AudioClient, Direction, Handle, SampleType, StreamMode, WasapiError,
    WaveFormat,
};

pub(super) struct Stream {
    client: AudioClient,
    capture: AudioCaptureClient,
    event: Handle,
    packet: Vec<u8>,
    _permit: Permit<'static>,
}

impl Stream {
    pub(super) fn open(
        mut client: AudioClient,
        permit: Permit<'static>,
        allowed: &impl Fn() -> bool,
    ) -> Result<Self, WasapiError> {
        if !allowed() {
            return Err(abort());
        }
        let format = WaveFormat::new(
            16,
            16,
            SampleType::Int,
            RATE as usize,
            CHANNELS as usize,
            Some(3),
        );
        client.initialize_client(
            &format,
            Direction::Capture,
            StreamMode::EventsShared {
                autoconvert: true,
                buffer_duration_hns: 1_000_000,
            },
            None,
        )?;
        if !allowed() {
            return Err(abort());
        }
        let event = client.set_get_eventhandle()?;
        let capture = client.get_audiocaptureclient()?;
        if !allowed() {
            return Err(abort());
        }
        let stream = Self {
            client,
            capture,
            event,
            packet: Vec::new(),
            _permit: permit,
        };
        stream.client.start_stream()?;
        if !allowed() {
            return Err(abort());
        }
        Ok(stream)
    }

    pub(super) fn collect(
        &mut self,
        clock: &Reference,
        allowed: &impl Fn() -> bool,
        emit: &mut impl FnMut(Packet),
    ) -> Result<(), WasapiError> {
        if !allowed() {
            return Err(abort());
        }
        if self.event.wait_for_event(0).is_err() {
            return Ok(());
        }
        for _ in 0..64 {
            if !allowed() {
                return Err(abort());
            }
            let frames = self.capture.get_next_packet_size()?.unwrap_or_default() as usize;
            if frames == 0 {
                break;
            }
            if frames > MAX_PACKET_FRAMES {
                return Err(windows::core::Error::from(windows::Win32::Foundation::E_FAIL).into());
            }
            self.packet.resize(frames * FRAME_BYTES, 0);
            let (count, info) = self.capture.read_from_device(&mut self.packet)?;
            if !allowed() {
                return Err(abort());
            }
            if count != 0
                && !info.flags.timestamp_error
                && let Some(start) = clock.instant(info.timestamp, Instant::now())
            {
                // Device indexes aid duplicate rejection. The actual times, including
                // discontinuous and newly activated endpoints, come from the shared QPC.
                emit(Packet {
                    start,
                    device_frame: info.index,
                    pcm: self.packet[..count as usize * FRAME_BYTES].to_vec(),
                });
            }
        }
        Ok(())
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        let _ = self.client.stop_stream();
    }
}
