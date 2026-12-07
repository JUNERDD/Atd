use serde_json::{Value, json};
use url::Url;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Scope {
    pub label: String,
    pub profile: String,
    pub origins: Vec<String>,
    pub start: Url,
    rule: Url,
}

impl Scope {
    pub(super) fn prepared(
        label: &str,
        profile: String,
        url: &str,
        origins: &Value,
    ) -> Option<Self> {
        if !valid_id(&profile)
            || label.trim().is_empty()
            || label.chars().count() > 120
            || label.chars().any(|c| {
                c.is_control() || matches!(c, '\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
        {
            return None;
        }
        let start = checked_url(url)?;
        let mut sites = Vec::new();
        for candidate in origins.as_array()?.iter().take(21) {
            let origin = checked_url(candidate.as_str()?)?;
            if origin.path() != "/" || origin.query().is_some() || origin.fragment().is_some() {
                return None;
            }
            let origin = origin.origin().ascii_serialization();
            if !sites.contains(&origin) {
                sites.push(origin);
            }
        }
        if sites.len() > 20
            || origins.as_array()?.len() > 20
            || !sites.contains(&start.origin().ascii_serialization())
        {
            return None;
        }
        let mut rule = start.clone();
        rule.set_query(None);
        rule.set_fragment(None);
        Some(Self {
            label: label.into(),
            profile,
            origins: sites,
            start,
            rule,
        })
    }

    pub(super) fn binding(binding: &Value) -> Option<Self> {
        if binding["kind"] != "browser" || !binding["channel"].is_null() {
            return None;
        }
        let mut result = Self::prepared(
            binding["label"].as_str()?,
            binding["profileId"].as_str()?.into(),
            binding["startUrl"].as_str()?,
            &binding["allowedOrigins"],
        )?;
        let rule = checked_url(binding["pageRule"]["urlPrefix"].as_str()?)?;
        if !result.allows(&rule) || rule.query().is_some() || rule.fragment().is_some() {
            return None;
        }
        result.rule = rule;
        Some(result)
    }

    pub(super) fn content(&self) -> Value {
        json!({"kind":"browser","label":self.label,"profileId":self.profile,
            "allowedOrigins":self.origins,"startUrl":self.start.as_str(),
            "pageRule":{"urlPrefix":self.rule.as_str()}})
    }

    pub(super) fn allows(&self, url: &Url) -> bool {
        self.origins.contains(&url.origin().ascii_serialization())
    }

    pub(super) fn matches(&self, url: &Url) -> bool {
        let prefix = self.rule.path();
        url.origin() == self.rule.origin()
            && self.allows(url)
            && (url.path() == prefix
                || url
                    .path()
                    .strip_prefix(prefix)
                    .is_some_and(|rest| prefix.ends_with('/') || rest.starts_with('/')))
    }
}

pub(super) fn checked_url(value: &str) -> Option<Url> {
    if value.len() > 2048
        || value.chars().any(|c| {
            c.is_whitespace()
                || c.is_control()
                || matches!(c, '\\'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    let url = Url::parse(value).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && !url.query_pairs().any(|(key, _)| {
            sensitive_name(&key)
                || matches!(
                    key.to_ascii_lowercase().as_str(),
                    "code" | "session" | "state" | "auth" | "jwt" | "samlresponse"
                )
        })
        && url
            .fragment()
            .is_none_or(|fragment| !fragment.contains('=') && !sensitive_name(fragment)))
    .then_some(url)
}

pub(super) fn safe_url(mut url: Url) -> String {
    url.set_query(None);
    url.set_fragment(None);
    url.into()
}

fn sensitive_name(value: &str) -> bool {
    let compact: String = value
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .flat_map(char::to_lowercase)
        .collect();
    [
        "password",
        "passcode",
        "secret",
        "token",
        "apikey",
        "authorization",
        "credential",
        "cookie",
        "otp",
        "signin",
        "login",
        "payment",
        "cardnumber",
        "securitycode",
    ]
    .iter()
    .any(|word| compact.contains(word))
}

pub(super) fn protected_element(element: &Value) -> bool {
    element["value"].as_str() == Some("[masked]")
        || element["value"].as_str() == Some("•••")
        || element["role"].as_str().is_some_and(sensitive_name)
        || element["name"].as_str().is_some_and(sensitive_name)
        || element["name"].as_str().is_some_and(|name| {
            ["密码", "令牌", "验证码", "口令", "登录"]
                .iter()
                .any(|word| name.contains(word))
        })
        || element["value"].as_str().is_some_and(|value| {
            !value.is_empty() && value.chars().all(|ch| matches!(ch, '•' | '●' | '*'))
        })
}

pub(super) fn valid_id(id: &str) -> bool {
    id.strip_prefix("w-").is_some_and(|value| {
        value.len() == 32
            && value
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_rejects_url_credentials_and_cross_origin_or_prefix_confusion() {
        let id = "w-aabbccddaabbccddaabbccddaabbccdd";
        let scope = Scope::prepared(
            "Fixture",
            id.into(),
            "https://example.test/section",
            &json!(["https://example.test"]),
        )
        .unwrap();
        assert!(scope.matches(&checked_url("https://example.test/section/child").unwrap()));
        assert!(!scope.matches(&checked_url("https://example.test/section-extra").unwrap()));
        assert!(!scope.matches(&checked_url("https://other.test/section").unwrap()));
        assert!(checked_url("https://someone:pass@example.test/section").is_none());
        assert!(checked_url("https://example.test/section?access_token=x").is_none());
        assert!(checked_url("https://example.test/section#access_token=x").is_none());
    }

    #[test]
    fn binding_round_trip_does_not_accept_extension_or_personal_profile() {
        let id = "w-aabbccddaabbccddaabbccddaabbccdd";
        let scope = Scope::prepared(
            "Fixture",
            id.into(),
            "https://example.test/section?q=sample",
            &json!(["https://example.test"]),
        )
        .unwrap();
        let mut binding = scope.content();
        assert_eq!(Scope::binding(&binding).as_ref(), Some(&scope));
        assert_eq!(
            safe_url(scope.start.clone()),
            "https://example.test/section"
        );
        binding["channel"] = json!("chrome");
        assert!(Scope::binding(&binding).is_none());
        binding.as_object_mut().unwrap().remove("channel");
        binding["profileId"] = json!("Default");
        assert!(Scope::binding(&binding).is_none());
        assert!(checked_url("https://example.test/auth?code=known-token").is_none());
    }

    #[test]
    fn protected_fields_are_not_actionable() {
        assert!(protected_element(
            &json!({"role":"textbox","name":"Password"})
        ));
        assert!(protected_element(&json!({"role":"textbox","name":"口令"})));
        assert!(protected_element(
            &json!({"role":"textbox","value":"•••••"})
        ));
        assert!(!protected_element(&json!({"role":"button","name":"Next"})));
    }
}
