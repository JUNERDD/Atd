// Velopack 1.2.161 writes the eight strings before the four DWORDs.
// Only a fully written SDK key can subsequently be converted to the Atd bootstrap.
use std::collections::BTreeMap;

const STRINGS: [&str; 8] = [
    "DisplayIcon",
    "DisplayName",
    "DisplayVersion",
    "InstallDate",
    "InstallLocation",
    "Publisher",
    "QuietUninstallString",
    "UninstallString",
];
const DWORDS: [&str; 4] = ["EstimatedSize", "NoModify", "NoRepair", "Language"];

#[derive(PartialEq, Eq)]
pub(super) enum Value {
    Text(String),
    Dword(u32),
}

#[derive(Default, PartialEq, Eq)]
pub(super) struct Record(BTreeMap<String, Value>);

impl Record {
    pub(super) const CAPACITY: usize = STRINGS.len() + DWORDS.len();

    pub(super) fn insert(&mut self, name: String, value: Value) -> Result<(), String> {
        let valid = match &value {
            Value::Text(_) => STRINGS.contains(&name.as_str()),
            Value::Dword(_) => DWORDS.contains(&name.as_str()),
        };
        if !valid {
            return Err(format!(
                "Unexpected uninstall registration value or type: {name:?}."
            ));
        }
        if self.0.insert(name, value).is_some() {
            return Err("Duplicate uninstall registration value.".into());
        }
        Ok(())
    }

    pub(super) fn complete(&self) -> bool {
        self.0.len() == Self::CAPACITY
    }

    pub(super) fn verify_metadata(
        &self,
        title: &str,
        publisher: &str,
        version: &str,
        installed_size: impl Fn() -> Result<Option<u32>, String>,
    ) -> Result<(), String> {
        for (name, value) in &self.0 {
            let valid = match (name.as_str(), value) {
                ("DisplayName", Value::Text(s)) => s == title,
                ("Publisher", Value::Text(s)) => s == publisher,
                ("DisplayVersion", Value::Text(s)) => s == version,
                ("InstallDate", Value::Text(s)) => valid_date(s),
                ("NoModify" | "NoRepair", Value::Dword(n)) => *n == 1,
                ("Language", Value::Dword(n)) => *n == 0x0409,
                ("EstimatedSize", Value::Dword(n)) => {
                    installed_size()?.is_none_or(|size| size == *n)
                }
                // Names and types were closed in insert. Paths and commands require the Windows caller.
                _ => true,
            };
            if !valid {
                return Err(format!(
                    "Foreign value {name:?} in the uninstall registration."
                ));
            }
        }
        Ok(())
    }

    #[cfg(windows)]
    pub(super) fn set_command(&mut self, name: &str, value: String) {
        self.0.insert(name.into(), Value::Text(value));
    }

    pub(super) fn text(&self, name: &str) -> Option<&str> {
        match self.0.get(name) {
            Some(Value::Text(s)) => Some(s),
            _ => None,
        }
    }
}

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(super) enum Command {
    Sdk,
    Bootstrap,
}

// configure writes UninstallString first, QuietUninstallString second.
pub(super) fn check_commands(
    complete: bool,
    normal: Option<Command>,
    quiet: Option<Command>,
) -> Result<(), String> {
    use Command::{Bootstrap, Sdk};
    let valid = if complete {
        matches!(
            (normal, quiet),
            (Some(Sdk | Bootstrap), Some(Sdk)) | (Some(Bootstrap), Some(Bootstrap))
        )
    } else {
        matches!(
            (normal, quiet),
            (None, None | Some(Sdk)) | (Some(Sdk), Some(Sdk))
        )
    };
    valid
        .then_some(())
        .ok_or_else(|| "Unexpected uninstall command conversion state.".into())
}

fn valid_date(value: &str) -> bool {
    // This SDK value is the local calendar date of the prior attempt, not a manifest field.
    if value.len() != 8 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        value[..4].parse(),
        value[4..6].parse::<u8>(),
        value[6..].parse(),
    ) else {
        return false;
    };
    year > 0
        && time::Month::try_from(month)
            .is_ok_and(|month| time::Date::from_calendar_date(year, month, day).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_twelve_sdk_fields_classify_the_registration() {
        let mut record = Record::default();
        for name in STRINGS {
            record
                .insert(name.into(), Value::Text(name.into()))
                .unwrap();
            assert!(!record.complete());
        }
        assert_eq!(record.text("UninstallString"), Some("UninstallString"));
        for (i, name) in DWORDS.iter().enumerate() {
            record
                .insert((*name).into(), Value::Dword(i as u32))
                .unwrap();
            assert_eq!(record.complete(), i + 1 == DWORDS.len());
        }
        assert!(
            record
                .insert("extra".into(), Value::Text("extra".into()))
                .is_err()
        );
        assert!(
            record
                .insert("EstimatedSize".into(), Value::Text("2".into()))
                .is_err()
        );
    }

    #[test]
    fn publisher_and_late_dwords_follow_the_installation_source_at_every_prefix() {
        for count in 8..=12 {
            let mut good = Record::default();
            let mut foreign = Record::default();
            for (name, value) in STRINGS.into_iter().zip([
                "icon", "Atd", "1.2.3", "20261207", "root", "Atd", "quiet", "normal",
            ]) {
                good.insert(name.into(), Value::Text(value.into())).unwrap();
                foreign
                    .insert(
                        name.into(),
                        Value::Text(if name == "Publisher" { "Other" } else { value }.into()),
                    )
                    .unwrap();
            }
            for (name, n) in DWORDS.into_iter().zip([17, 1, 1, 0x0409]).take(count - 8) {
                good.insert(name.into(), Value::Dword(n)).unwrap();
                foreign.insert(name.into(), Value::Dword(n)).unwrap();
            }
            assert_eq!(good.complete(), count == Record::CAPACITY);
            assert!(
                good.verify_metadata("Atd", "Atd", "1.2.3", || Ok(Some(17)))
                    .is_ok()
            );
            assert!(
                foreign
                    .verify_metadata("Atd", "Atd", "1.2.3", || Ok(Some(17)))
                    .is_err()
            );
            assert_eq!(
                good.verify_metadata("Atd", "Atd", "1.2.3", || Ok(Some(18)))
                    .is_ok(),
                count == 8
            );
        }
    }

    #[test]
    fn bootstrap_conversion_follows_the_two_writes_only_after_the_sdk_finishes() {
        use Command::{Bootstrap, Sdk};
        for (normal, quiet) in [(None, None), (None, Some(Sdk)), (Some(Sdk), Some(Sdk))] {
            assert!(check_commands(false, normal, quiet).is_ok());
        }
        assert!(check_commands(false, Some(Sdk), None).is_err());
        assert!(check_commands(false, Some(Bootstrap), Some(Sdk)).is_err());
        for pair in [(Sdk, Sdk), (Bootstrap, Sdk), (Bootstrap, Bootstrap)] {
            assert!(check_commands(true, Some(pair.0), Some(pair.1)).is_ok());
        }
        assert!(check_commands(true, Some(Sdk), Some(Bootstrap)).is_err());
    }
}
