use std::{
    collections::{BTreeMap, HashSet},
    fmt,
    hash::Hash,
    sync::OnceLock,
};

use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(super) fn length(actual: usize, min: usize, max: usize) -> Result<(), &'static str> {
    (min..=max)
        .contains(&actual)
        .then_some(())
        .ok_or("length outside the allowed range")
}

pub(super) fn range<T: PartialOrd>(actual: T, min: T, max: T) -> Result<(), &'static str> {
    (min..=max)
        .contains(&actual)
        .then_some(())
        .ok_or("number outside the allowed range")
}

pub(super) fn unique<T: Eq + Hash>(items: &[T]) -> Result<(), &'static str> {
    let mut seen = HashSet::with_capacity(items.len());
    items
        .iter()
        .all(|item| seen.insert(item))
        .then_some(())
        .ok_or("items must be unique")
}

pub(super) fn pattern(
    value: &str,
    source: &str,
    compiled: &OnceLock<Option<Regex>>,
) -> Result<(), &'static str> {
    compiled
        .get_or_init(|| Regex::new(source).ok())
        .as_ref()
        .is_some_and(|regex| regex.is_match(value))
        .then_some(())
        .ok_or("value does not match the required pattern")
}

pub(super) fn keys<T>(
    value: &BTreeMap<String, T>,
    source: &str,
    compiled: &OnceLock<Option<Regex>>,
) -> Result<(), &'static str> {
    value
        .keys()
        .try_for_each(|key| pattern(key, source, compiled))
}

pub(super) fn date_time(value: &str) -> Result<(), &'static str> {
    OffsetDateTime::parse(value, &Rfc3339)
        .map(|_| ())
        .map_err(|_| "expected an ISO 8601 date-time")
}

pub(super) fn optional<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

// A custom field deserializer makes Serde reject an absent field instead of supplying None.
pub(super) fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    Option::deserialize(deserializer)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ConstBool<const EXPECTED: bool>;

impl<'de, const EXPECTED: bool> Deserialize<'de> for ConstBool<EXPECTED> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = bool::deserialize(deserializer)?;
        if value != EXPECTED {
            return Err(de::Error::custom(format_args!("expected {EXPECTED}")));
        }
        Ok(Self)
    }
}

impl<const EXPECTED: bool> Serialize for ConstBool<EXPECTED> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bool(EXPECTED)
    }
}

/// JSON Schema integers include integral JSON numbers written with a fraction or exponent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Integer(pub i64);

impl<'de> Deserialize<'de> for Integer {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;

        impl de::Visitor<'_> for Visitor {
            type Value = Integer;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON integer in the i64 range")
            }

            fn visit_i64<E: de::Error>(self, value: i64) -> Result<Integer, E> {
                Ok(Integer(value))
            }

            fn visit_u64<E: de::Error>(self, value: u64) -> Result<Integer, E> {
                i64::try_from(value).map(Integer).map_err(E::custom)
            }

            fn visit_f64<E: de::Error>(self, value: f64) -> Result<Integer, E> {
                if value.fract() == 0.0 && value >= i64::MIN as f64 && value < -(i64::MIN as f64) {
                    Ok(Integer(value as i64))
                } else {
                    Err(E::invalid_value(de::Unexpected::Float(value), &self))
                }
            }
        }

        deserializer.deserialize_any(Visitor)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NativeEmpty {}

pub(super) trait ObjectModel: Sized {
    fn from_map<'de, A: de::MapAccess<'de>>(map: A) -> Result<Self, A::Error>;
}

pub(super) fn object<'de, D: Deserializer<'de>, T: ObjectModel>(
    deserializer: D,
) -> Result<T, D::Error> {
    struct Visitor<T>(std::marker::PhantomData<fn() -> T>);

    impl<'de, T: ObjectModel> de::Visitor<'de> for Visitor<T> {
        type Value = T;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a JSON object")
        }

        fn visit_map<A: de::MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::from_map(map)
        }
    }

    deserializer.deserialize_map(Visitor(std::marker::PhantomData))
}

/// Serde's derived struct decoder also accepts positional JSON arrays. The remote decoder lets
/// us retain its keyed checks while requiring a map first.
macro_rules! strict_object {
    ($type:ty) => {
        impl crate::bridge::constraints::ObjectModel for $type {
            fn from_map<'de, A: serde::de::MapAccess<'de>>(map: A) -> Result<Self, A::Error> {
                Self::deserialize(serde::de::value::MapAccessDeserializer::new(map))
            }
        }

        impl<'de> serde::Deserialize<'de> for $type {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                crate::bridge::constraints::object(deserializer)
            }
        }

        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                Self::serialize(self, serializer)
            }
        }
    };
}

pub(super) use strict_object;
strict_object!(NativeEmpty);
