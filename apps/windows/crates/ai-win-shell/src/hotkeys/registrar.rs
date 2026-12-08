use super::low_level_hook::INPUT;
use ai_win_core::hotkeys::{Accelerator, Chord};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    HOT_KEY_MODIFIERS, MOD_NOREPEAT, RegisterHotKey, UnregisterHotKey,
};

const LAST_APPLICATION_ID: u16 = 0xbfff;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Registration {
    pub id: String,
    pub accelerator: Option<Accelerator>,
    pub available: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct Installed {
    numeric_id: u16,
    id: String,
}

#[derive(Default)]
pub(super) struct Registrar {
    requested: Vec<Registration>,
    installed: BTreeMap<Accelerator, Installed>,
    paused: bool,
    next_id: u16,
}

impl Registrar {
    pub fn replace(&mut self, requested: Vec<Registration>) -> Value {
        if self.requested != requested {
            self.requested = requested;
            self.apply();
        } else if !self.paused {
            // A registration that previously collided can now be available.
            self.apply();
        }
        self.report()
    }

    pub fn pause(&mut self, paused: bool) {
        if self.paused != paused {
            self.paused = paused;
            self.apply();
        }
    }

    pub fn name(&self, numeric_id: u16) -> Option<&str> {
        self.installed
            .values()
            .find(|item| item.numeric_id == numeric_id)
            .map(|item| item.id.as_str())
    }

    pub fn chord_name(&self, numeric_id: u16, chord: Chord) -> Option<&str> {
        self.installed
            .get(&Accelerator::Chord(chord))
            .filter(|item| item.numeric_id == numeric_id)
            .map(|item| item.id.as_str())
    }

    pub fn reset_input(&self) {
        INPUT.with_borrow_mut(|state| {
            if let Some(input) = state {
                input.configure(
                    self.installed
                        .iter()
                        .map(|(&key, item)| (item.numeric_id, key)),
                );
            }
        });
    }

    fn apply(&mut self) {
        let mut desired = BTreeMap::new();
        let mut ids = BTreeSet::new();
        if !self.paused {
            for item in &self.requested {
                if ids.insert(item.id.as_str())
                    && item.available
                    && let Some(accelerator) = item.accelerator
                {
                    desired.entry(accelerator).or_insert(item.id.as_str());
                }
            }
        }
        let mut changed = false;
        self.installed.retain(|accelerator, item| {
            if desired.get(accelerator).copied() == Some(item.id.as_str()) {
                return true;
            }
            changed = true;
            unregister(*accelerator, item.numeric_id);
            false
        });
        for (accelerator, id) in desired {
            if self.installed.contains_key(&accelerator) {
                continue;
            }
            let Some(numeric_id) = take_id(&mut self.next_id, &self.installed) else {
                break;
            };
            if register(accelerator, numeric_id) {
                changed = true;
                self.installed.insert(
                    accelerator,
                    Installed {
                        numeric_id,
                        id: id.to_owned(),
                    },
                );
            }
        }
        if changed {
            self.reset_input();
        }
    }

    fn report(&self) -> Value {
        let mut ids = BTreeSet::new();
        let results = self
            .requested
            .iter()
            .map(|item| {
                if !ids.insert(item.id.as_str()) {
                    return rejection(item, "invalid");
                }
                match item.accelerator {
                    Some(key) if self.installed.get(&key).is_some_and(|v| v.id == item.id) => {
                        json!({"id": item.id, "registered": true})
                    }
                    Some(_) => rejection(item, "unavailable"),
                    None => rejection(item, "invalid"),
                }
            })
            .collect::<Vec<_>>();
        json!({"results": results})
    }
}

impl Drop for Registrar {
    fn drop(&mut self) {
        self.pause(true);
    }
}

pub(super) fn rejection(item: &Registration, reason: &'static str) -> Value {
    json!({"id": item.id, "registered": false, "reason": reason})
}

fn take_id(next: &mut u16, installed: &BTreeMap<Accelerator, Installed>) -> Option<u16> {
    // At most 256 ids can be in use. Reuse after wrap without touching an installed binding.
    for _ in 0..=installed.len() {
        *next = if *next == LAST_APPLICATION_ID {
            1
        } else {
            *next + 1
        };
        if installed.values().all(|item| item.numeric_id != *next) {
            return Some(*next);
        }
    }
    None
}

fn register(accelerator: Accelerator, id: u16) -> bool {
    let Accelerator::Chord(chord) = accelerator else {
        return true;
    };
    // SAFETY: With no HWND the registration belongs to this worker's initialized message queue.
    unsafe {
        RegisterHotKey(
            None,
            i32::from(id),
            HOT_KEY_MODIFIERS(u32::from(chord.modifiers)) | MOD_NOREPEAT,
            u32::from(chord.vk),
        )
        .is_ok()
    }
}

fn unregister(accelerator: Accelerator, id: u16) {
    if matches!(accelerator, Accelerator::Chord(_)) {
        // SAFETY: This thread made the corresponding RegisterHotKey call.
        let _ = unsafe { UnregisterHotKey(None, i32::from(id)) };
    }
}
