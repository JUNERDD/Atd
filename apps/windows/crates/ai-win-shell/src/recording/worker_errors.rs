use super::{wasapi_audio::Failure as AudioFailure, worker::Failure};
use windows::{
    Win32::Foundation::{E_ABORT, E_ACCESSDENIED},
    core::Error,
};

pub(super) fn screen_error(error: Error) -> Failure {
    match error.code() {
        E_ACCESSDENIED => Failure::ScreenPermission,
        E_ABORT => Failure::SourceLost,
        _ => Failure::Encoder,
    }
}
pub(super) fn audio_error(error: AudioFailure) -> Failure {
    match error {
        AudioFailure::MicrophonePermission => Failure::MicrophonePermission,
        AudioFailure::SystemPermission => Failure::SystemPermission,
        AudioFailure::AudioUnavailable => Failure::AudioUnavailable,
    }
}
