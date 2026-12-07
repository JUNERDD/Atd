/// Audio recognition belongs to a local provider, separate from the encoder and file import.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::capabilities::surfaces) enum Unavailable {
    NoSupportedLocalProvider,
}

/// Audio and media paths stay out of this capability check. The first-party add-on contract
/// (`packages/agent-contracts/src/addons.ts`) requires a matching pinned artifact and a named,
/// verified entry point. The Windows recording consumer has no ASR provider or entry in that
/// contract yet. A file, an unrelated installed add-on, or an OS cloud recognizer is insufficient.
pub(in crate::capabilities::surfaces) const fn local_transcription() -> Unavailable {
    Unavailable::NoSupportedLocalProvider
}
