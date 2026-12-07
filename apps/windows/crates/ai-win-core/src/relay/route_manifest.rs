use serde::Deserialize;

use super::path::NormalizedPath;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RouteManifest {
    epoch: u64,
    routes: Vec<Route>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Route {
    method: String,
    path_pattern: String,
    exposure: Exposure,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Exposure {
    Renderer,
    Shell,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManifestError {
    Epoch,
    Method,
    Pattern,
}

#[derive(Debug)]
enum Segment {
    Literal(String),
    Parameter,
}

#[derive(Debug)]
struct CompiledRoute {
    method: String,
    segments: Vec<Segment>,
    exposure: Exposure,
}

#[derive(Debug)]
pub struct RouteMatcher {
    epoch: u64,
    routes: Vec<CompiledRoute>,
}

impl RouteMatcher {
    pub fn compile(manifest: RouteManifest) -> Result<Self, ManifestError> {
        if manifest.epoch >= 1_000_000_000_000_000 {
            return Err(ManifestError::Epoch);
        }
        let routes = manifest
            .routes
            .into_iter()
            .map(CompiledRoute::compile)
            .collect::<Result<_, _>>()?;
        Ok(Self {
            epoch: manifest.epoch,
            routes,
        })
    }

    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn allows(&self, method: &str, path: &NormalizedPath) -> bool {
        // Descending priority with a shell denial winning equally specific matches.
        self.routes
            .iter()
            .filter(|route| route.method == method && route.matches(path.segments()))
            .max_by(|left, right| {
                left.rank().cmp(right.rank()).then_with(|| {
                    (left.exposure == Exposure::Shell).cmp(&(right.exposure == Exposure::Shell))
                })
            })
            .is_some_and(|route| route.exposure == Exposure::Renderer)
    }
}

impl CompiledRoute {
    fn compile(route: Route) -> Result<Self, ManifestError> {
        if route.method.is_empty() || !route.method.bytes().all(|byte| byte.is_ascii_uppercase()) {
            return Err(ManifestError::Method);
        }
        let path = route
            .path_pattern
            .strip_prefix('/')
            .ok_or(ManifestError::Pattern)?;
        let segments = if path.is_empty() {
            Vec::new()
        } else {
            path.split('/')
                .map(Self::segment)
                .collect::<Result<_, _>>()?
        };
        Ok(Self {
            method: route.method,
            segments,
            exposure: route.exposure,
        })
    }

    fn segment(part: &str) -> Result<Segment, ManifestError> {
        if let Some(name) = part.strip_prefix(':') {
            if !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            {
                return Ok(Segment::Parameter);
            }
            return Err(ManifestError::Pattern);
        }
        if part
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._~".contains(&byte))
        {
            // A declared trailing slash is a separate route and cannot match a normalized path.
            return Ok(Segment::Literal(part.to_owned()));
        }
        Err(ManifestError::Pattern)
    }

    fn rank(&self) -> impl Iterator<Item = bool> + '_ {
        self.segments
            .iter()
            .map(|segment| matches!(segment, Segment::Literal(_)))
    }

    fn matches(&self, path: &[String]) -> bool {
        self.segments.len() == path.len()
            && self
                .segments
                .iter()
                .zip(path)
                .all(|(pattern, actual)| match pattern {
                    Segment::Literal(literal) => literal == actual,
                    Segment::Parameter => true,
                })
    }
}

pub fn stale_epoch(status: u16, current: Option<&str>, replayed: bool) -> bool {
    status == 409
        && !replayed
        && current.is_some_and(|epoch| {
            (1..=15).contains(&epoch.len())
                && (epoch.len() == 1 || !epoch.starts_with('0'))
                && epoch.bytes().all(|byte| byte.is_ascii_digit())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matcher(routes: &str) -> Result<RouteMatcher, ManifestError> {
        RouteMatcher::compile(
            serde_json::from_str(&format!(r#"{{"epoch":7,"routes":{routes}}}"#)).unwrap(),
        )
    }

    #[test]
    fn most_specific_route_and_shell_tie_win() {
        let matcher = matcher(
            r#"[
            {"method":"GET","pathPattern":"/v1/:kind/routes","exposure":"renderer"},
            {"method":"GET","pathPattern":"/v1/admin/:section","exposure":"shell"},
            {"method":"GET","pathPattern":"/v1/task/:other","exposure":"renderer"},
            {"method":"GET","pathPattern":"/v1/task/:id","exposure":"shell"}
        ]"#,
        )
        .unwrap();
        assert!(matcher.allows("GET", &NormalizedPath::parse("/v1/user/routes").unwrap()));
        assert!(!matcher.allows("GET", &NormalizedPath::parse("/v1/admin/routes").unwrap()));
        assert!(!matcher.allows("GET", &NormalizedPath::parse("/v1/task/a").unwrap()));
        assert!(!matcher.allows("POST", &NormalizedPath::parse("/v1/user/routes").unwrap()));
    }

    #[test]
    fn unrecognized_pattern_refuses_entire_manifest() {
        assert!(
            matcher(r#"[{"method":"GET","pathPattern":"/v1/:id.json","exposure":"renderer"}]"#)
                .is_err()
        );
        assert!(serde_json::from_str::<RouteManifest>(
            r#"{"epoch":7,"routes":[{"method":"GET","pathPattern":"/v1/x","exposure":"public"}]}"#
        ).is_err());
    }

    #[test]
    fn only_replays_an_epoch_conflict_once() {
        assert!(stale_epoch(409, Some("0"), false));
        assert!(!stale_epoch(409, Some("7"), true));
        assert!(!stale_epoch(409, Some(" 7"), false));
        assert!(!stale_epoch(409, None, false));
        assert!(!stale_epoch(404, Some("7"), false));
    }
}
