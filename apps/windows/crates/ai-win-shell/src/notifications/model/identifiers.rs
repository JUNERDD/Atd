use ai_win_core::bridge::generated::native::PluginSurfaceOpenParamsPluginId;
use serde_json::Value;

pub(in crate::capabilities::surfaces::notifications) fn plugin_id(value: &Value) -> Option<&str> {
    let id = value.as_str()?;
    PluginSurfaceOpenParamsPluginId::try_from(id.to_owned())
        .ok()
        .map(|_| id)
}

pub(in crate::capabilities::surfaces::notifications) fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    })
}
