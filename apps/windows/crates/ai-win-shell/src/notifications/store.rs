use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use windows::{
    Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::{
            BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom, CRYPT_INTEGER_BLOB,
            CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    },
    core::PCWSTR,
};

use super::model::{Answer, Key, Preferences, Request, Target};

const MAX_FILE: usize = 1024 * 1024;
const MAX_TOKENS: usize = 128;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Correlation {
    pub token: String,
    pub service_id: String,
    pub notice_id: String,
    pub target: Target,
    pub answer: Answer,
    pub request: Option<Request>,
    pub key: Key,
    pub expires: u64,
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct State {
    pub prefs: Preferences,
    correlations: Vec<Correlation>,
}

pub(super) struct Store {
    path: PathBuf,
    pub state: State,
}

impl Store {
    pub(super) fn open(dir: &Path) -> Result<Self, String> {
        let path = dir.join("windows-notifications.dpapi");
        let state = match File::open(&path) {
            Ok(file) => {
                let mut bytes = Vec::new();
                file.take((MAX_FILE + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|e| e.to_string())?;
                if bytes.len() > MAX_FILE {
                    return Err("The Windows notification store exceeds its size limit.".into());
                }
                let state: State = serde_json::from_slice(&protect(&bytes, false)?)
                    .map_err(|_| "Could not read the Windows notification store.")?;
                if state.correlations.len() > MAX_TOKENS {
                    return Err("The Windows notification store exceeds its entry limit.".into());
                }
                state
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => State::default(),
            Err(error) => return Err(error.to_string()),
        };
        Ok(Self { path, state })
    }

    pub(super) fn find(&self, token: &str, now: u64) -> Option<&Correlation> {
        self.state
            .correlations
            .iter()
            .find(|entry| entry.token == token && entry.expires > now)
    }

    pub(super) fn delivered(&self, key: &Key, notice_id: &str, service_id: &str) -> bool {
        self.state.correlations.iter().any(|entry| {
            &entry.key == key && entry.notice_id == notice_id && entry.service_id == service_id
        })
    }

    pub(super) fn put(&mut self, next: Correlation) -> Result<(), String> {
        let key = &next.key;
        let threshold = now();
        let mut kept: Vec<_> = self
            .state
            .correlations
            .iter()
            .filter(|entry| &entry.key != key && entry.expires > threshold)
            .cloned()
            .collect();
        if kept.len() >= MAX_TOKENS {
            kept.remove(0);
        }
        kept.push(next);
        self.replace(kept)
    }

    pub(super) fn forget(
        &mut self,
        mut matches: impl FnMut(&Correlation) -> bool,
    ) -> Result<Vec<Key>, String> {
        let mut removed = Vec::new();
        let kept = self
            .state
            .correlations
            .iter()
            .filter(|entry| {
                if matches(entry) {
                    removed.push(entry.key.clone());
                    false
                } else {
                    true
                }
            })
            .cloned()
            .collect();
        if !removed.is_empty() {
            self.replace(kept)?;
        }
        Ok(removed)
    }

    pub(super) fn consume(&mut self, token: &str) -> Result<Option<Key>, String> {
        let mut entries = self.state.correlations.clone();
        let Some(entry) = entries
            .iter_mut()
            .find(|entry| !token.is_empty() && entry.token == token)
        else {
            return Ok(None);
        };
        entry.token.clear();
        entry.answer = Answer::None;
        let key = entry.key.clone();
        self.replace(entries)?;
        Ok(Some(key))
    }

    pub(super) fn options(&mut self, prefs: Preferences) -> Result<(), String> {
        persist(&self.path, prefs, &self.state.correlations)?;
        self.state.prefs = prefs;
        Ok(())
    }

    fn replace(&mut self, correlations: Vec<Correlation>) -> Result<(), String> {
        persist(&self.path, self.state.prefs, &correlations)?;
        self.state.correlations = correlations;
        Ok(())
    }
}

fn persist(path: &Path, prefs: Preferences, entries: &[Correlation]) -> Result<(), String> {
    #[derive(Serialize)]
    struct Stored<'a> {
        prefs: Preferences,
        correlations: &'a [Correlation],
    }
    let json = serde_json::to_vec(&Stored {
        prefs,
        correlations: entries,
    })
    .map_err(|_| "Could not prepare the Windows notification store.")?;
    let bytes = protect(&json, true)?;
    if bytes.len() > MAX_FILE {
        return Err("The Windows notification store exceeds its size limit.".into());
    }
    let dir = path
        .parent()
        .ok_or("The Windows notification data directory is unavailable.")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut temp = NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temp.write_all(&bytes).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn protect(input: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    if input.len() > MAX_FILE {
        return Err("The Windows notification store exceeds its size limit.".into());
    }
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut result = CRYPT_INTEGER_BLOB::default();
    // SAFETY: DPAPI copies/reads the input and returns a LocalAlloc buffer on success.
    unsafe {
        if encrypt {
            CryptProtectData(
                &data,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        } else {
            CryptUnprotectData(
                &data,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        }
        .map_err(|_| "Could not protect the Windows notification store for this user.")?;
        if result.pbData.is_null() {
            return Err("Windows returned an empty notification store.".into());
        }
        let bytes = std::slice::from_raw_parts(result.pbData, result.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(result.pbData.cast())));
        Ok(bytes)
    }
}

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(super) fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    // SAFETY: Use Windows' system-preferred cryptographic RNG with a live output buffer.
    unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }
        .ok()
        .map_err(|_| "Windows could not generate a notification activation token.")?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_activation_round_trips_and_can_be_consumed_only_once() {
        let fixture = tempfile::tempdir().unwrap();
        let mut store = Store::open(fixture.path()).unwrap();
        let token = random_token().unwrap();
        let key = Key {
            tag: "task-tag".into(),
            group: "task-group".into(),
        };
        store
            .put(Correlation {
                token: token.clone(),
                service_id: "service-fixture".into(),
                notice_id: "notice-fixture".into(),
                target: Target::Task("fixture-task-identifier".into()),
                answer: Answer::Input {
                    request: Request {
                        id: "request-fixture".into(),
                        revision: 1,
                    },
                    options: vec!["synthetic private option".into()],
                },
                request: Some(Request {
                    id: "request-fixture".into(),
                    revision: 1,
                }),
                key: key.clone(),
                expires: now() + 100,
            })
            .unwrap();
        let store_file = fixture.path().join("windows-notifications.dpapi");
        let bytes = std::fs::read(store_file).unwrap();
        let private = b"synthetic private option";
        assert!(!bytes.windows(private.len()).any(|row| row == private));
        let mut restarted = Store::open(fixture.path()).unwrap();
        assert!(restarted.find(&token, now()).is_some());
        assert!(restarted.find(&token, now() + 120).is_none());
        assert_eq!(restarted.consume(&token).unwrap(), Some(key.clone()));
        assert!(restarted.consume(&token).unwrap().is_none());
        assert!(restarted.delivered(&key, "notice-fixture", "service-fixture"));
        drop(restarted);
        let restarted = Store::open(fixture.path()).unwrap();
        assert!(restarted.find(&token, now()).is_none());
    }
}
