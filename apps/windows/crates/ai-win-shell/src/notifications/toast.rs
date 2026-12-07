use ai_win_core::localization::Locale;
use windows::{
    Data::Xml::Dom::XmlDocument,
    Foundation::{DateTime, IReference, PropertyValue},
    UI::Notifications::{
        NotificationSetting, ToastNotification, ToastNotificationHistory, ToastNotificationManager,
        ToastNotifier,
    },
    core::HSTRING,
};

use super::model::{Answer, Key, MAX_OPTIONS, Toast};

pub(super) struct Center {
    aumid: HSTRING,
    notifier: ToastNotifier,
    history: ToastNotificationHistory,
}

impl Center {
    pub(super) fn open(aumid: &str) -> windows::core::Result<Self> {
        let aumid = HSTRING::from(aumid);
        Ok(Self {
            notifier: ToastNotificationManager::CreateToastNotifierWithId(&aumid)?,
            history: ToastNotificationManager::History()?,
            aumid,
        })
    }

    pub(super) fn allowed(&self) -> bool {
        self.notifier.Setting() == Ok(NotificationSetting::Enabled)
    }

    pub(super) fn send(
        &self,
        item: &Toast,
        token: &str,
        locale: Locale,
        sound: bool,
        expires: u64,
    ) -> windows::core::Result<()> {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(make_xml(item, token, locale, sound)))?;
        let native = ToastNotification::CreateToastNotification(&xml)?;
        native.SetTag(&HSTRING::from(&item.key.tag))?;
        native.SetGroup(&HSTRING::from(&item.key.group))?;
        // WinRT DateTime counts 100ns since 1601-01-01 UTC.
        let expires = (expires as i64 + 11_644_473_600) * 10_000_000;
        let timestamp = PropertyValue::CreateDateTime(DateTime {
            UniversalTime: expires,
        })?;
        use windows::core::Interface;
        native.SetExpirationTime(&timestamp.cast::<IReference<DateTime>>()?)?;
        self.notifier.Show(&native)
    }

    pub(super) fn remove(&self, key: &Key) -> windows::core::Result<()> {
        self.history.RemoveGroupedTagWithId(
            &HSTRING::from(&key.tag),
            &HSTRING::from(&key.group),
            &self.aumid,
        )
    }

    pub(super) fn clear(&self) -> windows::core::Result<()> {
        self.history.ClearWithId(&self.aumid)
    }
}

fn make_xml(item: &Toast, token: &str, locale: Locale, sound: bool) -> String {
    let mut xml = format!(
        "<toast launch=\"{token}:open\"><visual><binding template=\"ToastGeneric\">\
         <text>{}</text><text>{}</text></binding></visual>",
        escaped(&item.title),
        escaped(&item.body)
    );
    let localized = |key| escaped(locale.text(key).unwrap_or(""));
    match &item.answer {
        Answer::None => {}
        Answer::Input { options, .. } => {
            xml.push_str("<actions>");
            // Windows permits five buttons in total. With five suggested answers, use the
            // whole allowance for choices. The default click opens the full task and composer.
            if options.len() < MAX_OPTIONS {
                let title = localized("notification.action.reply.placeholder");
                let send = localized("notification.action.reply.send");
                xml.push_str(&format!(
                    "<input id=\"reply\" type=\"text\" placeHolderContent=\"{title}\"/>\
                     <action content=\"{send}\" arguments=\"{token}:reply\" hint-inputId=\"reply\"/>"
                ));
            }
            for (index, option) in options.iter().enumerate() {
                let line = option.split_whitespace().collect::<Vec<_>>().join(" ");
                let label = if line.chars().count() > 40 {
                    line.chars().take(39).collect::<String>() + "…"
                } else {
                    line
                };
                xml.push_str(&format!(
                    "<action content=\"{}\" arguments=\"{token}:option{index}\"/>",
                    escaped(&label)
                ));
            }
            xml.push_str("</actions>");
        }
        Answer::Decline(_) => {
            let deny = localized("notification.action.deny");
            xml.push_str(&format!(
                "<actions><action content=\"{deny}\" arguments=\"{token}:decline\"/></actions>"
            ));
        }
    }
    if !sound {
        xml.push_str("<audio silent=\"true\"/>");
    }
    xml.push_str("</toast>");
    xml
}

fn escaped(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            '\'' => output.push_str("&apos;"),
            '\t' | '\n' | '\r' => output.push(ch),
            ch if !ch.is_control() && !matches!(ch, '\u{fffe}' | '\u{ffff}') => output.push(ch),
            _ => {}
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capabilities::surfaces::notifications::model::{Change, Feed, Preferences, notice};
    use serde_json::json;

    fn xml(choices: usize, previews: bool, locale: Locale) -> String {
        let value = json!({"kind":"needsInput","taskId":"task","preview":"a</text>&b",
            "request":{"id":"request","revision":1},"options":vec!["option <x>"; choices]});
        let Change::Publish(item) = notice(
            Feed::Task,
            &value,
            "notice",
            Preferences {
                previews,
                ..Default::default()
            },
            locale,
            None,
        ) else {
            panic!("expected task notification")
        };
        make_xml(&item, "token", locale, false)
    }

    #[test]
    fn escapes_untrusted_runtime_text_and_keeps_actions_within_platform_limit() {
        let english = xml(4, true, Locale::English);
        assert!(english.contains("a&lt;/text&gt;&amp;b"));
        assert!(english.contains("<input id=\"reply\" type=\"text\""));
        assert!(english.contains("<audio silent=\"true\"/>"));
        assert_eq!(english.matches("<action ").count(), 5);
        let chinese = xml(5, true, Locale::SimplifiedChinese);
        assert!(!chinese.contains("<input"));
        assert_eq!(chinese.matches("<action ").count(), 5);
        assert!(!xml(6, true, Locale::English).contains("<action "));
    }

    #[test]
    fn hidden_preview_replaces_runtime_copy_and_omits_all_inline_actions() {
        let xml = xml(2, false, Locale::English);
        assert!(!xml.contains("a&lt;"));
        assert!(!xml.contains("<action "));
        assert!(xml.contains("Waiting for your answer"));
    }
}

#[cfg(test)]
mod native_tests {
    use super::*;
    use crate::capabilities::surfaces::notifications::model::{Change, Feed, Preferences, notice};
    use serde_json::json;

    #[test]
    fn winrt_xml_loads_the_production_toast_template() {
        let _apartment = crate::app::platform::Apartment::open().unwrap();
        let value = json!({"kind":"needsInput","taskId":"fixture-task","preview":"write <answer> here",
            "request":{"id":"fixture-request","revision":1},"options":["one","two"]});
        let Change::Publish(item) = notice(
            Feed::Task,
            &value,
            "fixture-notice",
            Preferences::default(),
            Locale::English,
            None,
        ) else {
            panic!("expected notification")
        };
        let xml = XmlDocument::new().unwrap();
        xml.LoadXml(&HSTRING::from(make_xml(
            &item,
            "fixture-token",
            Locale::English,
            true,
        )))
        .unwrap();
        let toast = ToastNotification::CreateToastNotification(&xml).unwrap();
        toast.SetTag(&HSTRING::from(&item.key.tag)).unwrap();
        toast.SetGroup(&HSTRING::from(&item.key.group)).unwrap();
        assert_eq!(toast.Tag().unwrap(), item.key.tag);
        assert_eq!(toast.Group().unwrap(), item.key.group);
    }
}
