use super::Modifier;

pub const MOD_ALT: u8 = 1;
pub const MOD_CONTROL: u8 = 2;
pub const MOD_SHIFT: u8 = 4;
pub const MOD_WIN: u8 = 8;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct Chord {
    pub modifiers: u8,
    pub vk: u8,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum Accelerator {
    Chord(Chord),
    DoubleTap(Modifier),
}

impl Accelerator {
    pub fn parse(text: &str) -> Option<Self> {
        if let Some(tap) = text.strip_prefix("DoubleTap+") {
            return match tap {
                "Alt" => Some(Self::DoubleTap(Modifier::Alt)),
                "Control" => Some(Self::DoubleTap(Modifier::Control)),
                "Shift" => Some(Self::DoubleTap(Modifier::Shift)),
                _ => None,
            };
        }
        let (mods, main) = text.rsplit_once('+')?;
        let mut modifiers = 0;
        for modifier in mods.split('+') {
            let bit = match modifier {
                "Alt" => MOD_ALT,
                "Control" | "CommandOrControl" => MOD_CONTROL,
                "Shift" => MOD_SHIFT,
                "Super" | "Command" => MOD_WIN,
                _ => return None,
            };
            if modifiers & bit != 0 {
                return None;
            }
            modifiers |= bit;
        }
        // A globally registered shortcut needs a navigation modifier, like the shared grammar.
        if modifiers & !MOD_SHIFT == 0 {
            return None;
        }
        Some(Self::Chord(Chord {
            modifiers,
            vk: virtual_key(main)?,
        }))
    }
}

fn virtual_key(key: &str) -> Option<u8> {
    Some(match key {
        "Backspace" => 0x08,
        "Tab" => 0x09,
        "Enter" => 0x0d,
        "Space" => 0x20,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "End" => 0x23,
        "Home" => 0x24,
        "Left" => 0x25,
        "Up" => 0x26,
        "Right" => 0x27,
        "Down" => 0x28,
        "Delete" => 0x2e,
        ";" => 0xba,
        "=" => 0xbb,
        "," => 0xbc,
        "-" => 0xbd,
        "." => 0xbe,
        "/" => 0xbf,
        "`" => 0xc0,
        "[" => 0xdb,
        "\\" => 0xdc,
        "]" => 0xdd,
        "'" => 0xde,
        _ => match key.as_bytes() {
            [key @ (b'A'..=b'Z' | b'0'..=b'9')] => *key,
            [b'F', key @ b'1'..=b'9'] => 0x6f + (key - b'0'),
            [b'F', b'1', key @ b'0'..=b'9'] => 0x79 + (key - b'0'),
            [b'F', b'2', key @ b'0'..=b'4'] => 0x83 + (key - b'0'),
            _ => return None,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_canonical_chords_and_high_function_keys() {
        assert_eq!(
            Accelerator::parse("CommandOrControl+Alt+Shift+Space"),
            Some(Accelerator::Chord(Chord {
                modifiers: 7,
                vk: 0x20
            }))
        );
        for (key, vk) in [("F21", 0x84), ("F22", 0x85), ("F23", 0x86), ("F24", 0x87)] {
            assert_eq!(
                Accelerator::parse(&format!("Super+{key}")),
                Some(Accelerator::Chord(Chord {
                    modifiers: MOD_WIN,
                    vk
                }))
            );
        }
        assert_eq!(
            Accelerator::parse("Command+Z"),
            Accelerator::parse("Super+Z")
        );
        assert_eq!(
            Accelerator::parse("Control+\\"),
            Some(Accelerator::Chord(Chord {
                modifiers: MOD_CONTROL,
                vk: 0xdc,
            }))
        );
    }

    #[test]
    fn rejects_ambiguous_or_unsupported_gestures() {
        for text in [
            "CommandOrControl+Control+A",
            "DoubleTap+Command",
            "DoubleTap+Win",
            "Shift+A",
            "A",
            "Alt+F025",
            "Alt+F25",
            "Control+",
            "Alt++A",
        ] {
            assert_eq!(Accelerator::parse(text), None, "{text}");
        }
        for (text, modifier) in [
            ("Alt", Modifier::Alt),
            ("Control", Modifier::Control),
            ("Shift", Modifier::Shift),
        ] {
            assert_eq!(
                Accelerator::parse(&format!("DoubleTap+{text}")),
                Some(Accelerator::DoubleTap(modifier))
            );
        }
    }
}
