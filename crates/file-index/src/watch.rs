//! File-system notification backends and the change hints shared with the planner.

use std::path::PathBuf;

#[cfg(target_os = "windows")]
pub(crate) use crate::volume::volume_uuid;
#[cfg(target_os = "macos")]
pub(crate) use crate::watch_macos::{EventStream, current_event_id, volume_uuid};
#[cfg(target_os = "windows")]
pub(crate) use crate::watch_windows::EventStream;

/// FSEvents event flags (`FSEventStreamEventFlags`); `watch_macos.rs` asserts they match the SDK.
pub(crate) mod flags {
    pub const MUST_SCAN_SUB_DIRS: u32 = 0x0000_0001;
    pub const EVENT_IDS_WRAPPED: u32 = 0x0000_0008;
    pub const HISTORY_DONE: u32 = 0x0000_0010;
    pub const ROOT_CHANGED: u32 = 0x0000_0020;
    pub const MOUNT: u32 = 0x0000_0040;
    pub const UNMOUNT: u32 = 0x0000_0080;
    pub const ITEM_CREATED: u32 = 0x0000_0100;
    pub const ITEM_REMOVED: u32 = 0x0000_0200;
    #[cfg(target_os = "windows")]
    pub const ITEM_MODIFIED: u32 = 0x0000_0400;
    #[cfg(target_os = "windows")]
    pub const ITEM_TYPE_UNKNOWN: u32 = 0x8000_0000;
    pub const ITEM_RENAMED: u32 = 0x0000_0800;
    pub const ITEM_IS_DIR: u32 = 0x0002_0000;
}

/// One event as the platform delivered it. A zero id has no durable replay point.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawEvent {
    pub path: PathBuf,
    pub flags: u32,
    pub id: u64,
}
