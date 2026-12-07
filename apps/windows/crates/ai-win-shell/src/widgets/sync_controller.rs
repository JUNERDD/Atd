use super::widget_files::read_bytes;
use super::widget_files::{Generation, MAX_SYNC_BYTES, WidgetFiles};
use crate::capabilities::client::Service;
use ai_win_core::bridge::generated::widgets::{
    IMAGE_MAX_BYTES, LAUNCHER_ICON_MAX_BYTES, WidgetCatalogAppAppId, WidgetInstancesRequest,
    WidgetNode, WidgetSync,
};
use ai_win_relay::Endpoint;
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc,
        mpsc::{self, Receiver, SyncSender},
    },
};

pub struct WidgetSyncController {
    jobs: SyncSender<Work>,
    results: Receiver<Outcome>,
}

#[derive(Clone, Debug)]
pub struct Data {
    pub dir: Generation,
    pub sync: WidgetSync,
    apps: BTreeMap<String, Value>,
}

impl Data {
    pub fn load(dir: Generation) -> std::io::Result<Self> {
        let (sync, list) = dir.load()?;
        Self::new(dir, sync, &list)
    }

    fn new(dir: Generation, sync: WidgetSync, list: &Value) -> std::io::Result<Self> {
        let apps = list["apps"]
            .as_array()
            .ok_or_else(|| std::io::Error::other("Missing app list"))?;
        let apps = apps
            .iter()
            .filter_map(|app| {
                let id = app["id"].as_str()?;
                WidgetCatalogAppAppId::try_from(id.to_owned()).ok()?;
                Some((id.to_owned(), app.clone()))
            })
            .collect();
        Ok(Self { dir, sync, apps })
    }

    pub fn app(&self, key: &str) -> Option<&Value> {
        self.apps.get(key)
    }
}

pub struct Work {
    pub endpoint: Endpoint,
    pub instances: Option<WidgetInstancesRequest>,
    pub pull: bool,
    pub pinned_icons: Vec<WidgetCatalogAppAppId>,
}

pub struct Outcome {
    pub endpoint: Endpoint,
    pub instances: Option<(WidgetInstancesRequest, Result<(), String>)>,
    pub pull: Option<Result<Data, String>>,
}

impl WidgetSyncController {
    pub fn new(
        service: Service,
        files: WidgetFiles,
        wake: Arc<dyn Fn() + Send + Sync>,
    ) -> Result<Self, String> {
        let (jobs, requests) = mpsc::sync_channel::<Work>(1);
        let (responses, results) = mpsc::channel();
        std::thread::Builder::new()
            .name("windows-widget-sync".into())
            .spawn(move || {
                for job in requests {
                    let instances = job.instances.map(|list| {
                        let result = report(&service, &job.endpoint, &list);
                        (list, result)
                    });
                    let pull = job
                        .pull
                        .then(|| fetch(&service, &job.endpoint, &files, &job.pinned_icons));
                    if responses
                        .send(Outcome {
                            endpoint: job.endpoint,
                            instances,
                            pull,
                        })
                        .is_err()
                    {
                        break;
                    }
                    wake();
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self { jobs, results })
    }

    pub fn start(&self, work: Work) -> bool {
        self.jobs.try_send(work).is_ok()
    }

    pub fn take(&self) -> Option<Outcome> {
        self.results.try_recv().ok()
    }
}

fn report(
    service: &Service,
    ep: &Endpoint,
    instances: &WidgetInstancesRequest,
) -> Result<(), String> {
    let payload = serde_json::to_value(instances).map_err(|error| error.to_string())?;
    let response = service.request(ep, Method::POST, "/v1/widgets/instances", Some(&payload))?;
    response
        .error_for_status()
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn get<T: DeserializeOwned>(
    api: &Service,
    ep: &Endpoint,
    uri: &str,
    limit: u64,
) -> Result<T, String> {
    let response = api
        .request(ep, Method::GET, uri, None)?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let mut buffer = Vec::new();
    response
        .take(limit + 1)
        .read_to_end(&mut buffer)
        .map_err(|error| error.to_string())?;
    if buffer.len() as u64 > limit {
        return Err("Widget response exceeded its byte limit.".into());
    }
    serde_json::from_slice(&buffer).map_err(|error| error.to_string())
}

fn fetch(
    api: &Service,
    endpoint: &Endpoint,
    files: &WidgetFiles,
    pinned: &[WidgetCatalogAppAppId],
) -> Result<Data, String> {
    let sync = get::<WidgetSync>(api, endpoint, "/v1/widgets/snapshots", MAX_SYNC_BYTES)?;
    let apps = get::<Value>(api, endpoint, "/v1/apps", MAX_SYNC_BYTES)?;
    if !apps["apps"].is_array() {
        return Err("The service returned an invalid app list.".into());
    }
    let dir = files
        .replace(&sync, &apps, |dir| {
            copy_assets(api, endpoint, &sync, pinned, dir)
        })
        .map_err(|error| error.to_string())?;
    Data::new(dir, sync, &apps).map_err(|error| error.to_string())
}

fn copy_assets(
    api: &Service,
    ep: &Endpoint,
    sync: &WidgetSync,
    pinned: &[WidgetCatalogAppAppId],
    dir: &Generation,
) -> std::io::Result<()> {
    let mut assets: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for (key, snapshot) in &sync.snapshots.0 {
        if let Some((app, _)) = key.split_once('/') {
            for entry in &snapshot.timeline.entries.0 {
                images(&entry.view, assets.entry(app).or_default());
            }
        }
    }
    let launcher: BTreeSet<_> = sync
        .launcher
        .0
        .iter()
        .map(|app| app.app_id.0.as_str())
        .chain(pinned.iter().map(|app| app.0.as_str()))
        .collect();
    for id in &launcher {
        assets.entry(id).or_default();
    }
    let mut budget = MAX_SYNC_BYTES;
    for (id, images) in assets {
        if WidgetCatalogAppAppId::try_from(id.to_owned()).is_err() {
            continue;
        }
        let path = format!("/v1/apps/{id}/runtime");
        let Ok(runtime) = get::<Value>(api, ep, &path, 64 * 1024) else {
            continue;
        };
        if runtime["appId"] != id {
            continue;
        }
        let Some(root) = runtime["webRoot"]
            .as_str()
            .and_then(|path| Path::new(path).canonicalize().ok())
        else {
            continue;
        };
        if launcher.contains(id) {
            let icon = dir.icon(&WidgetCatalogAppAppId(id.into()));
            copy(
                &root,
                "icon.svg",
                icon,
                LAUNCHER_ICON_MAX_BYTES,
                &mut budget,
                false,
            )?;
        }
        for source in images {
            copy(
                &root,
                source,
                dir.image(id, source),
                IMAGE_MAX_BYTES,
                &mut budget,
                true,
            )?;
        }
    }
    Ok(())
}

fn copy(
    root: &Path,
    source: &str,
    destination: PathBuf,
    limit: usize,
    budget: &mut u64,
    image: bool,
) -> std::io::Result<()> {
    let Ok(path) = root.join(source).canonicalize() else {
        return Ok(());
    };
    if !path.starts_with(root) || *budget == 0 {
        return Ok(());
    }
    let Ok(bytes) = read_bytes(&path, (*budget).min(limit as u64)) else {
        return Ok(());
    };
    if image && image_mime(&bytes).is_none() {
        return Ok(());
    }
    *budget -= bytes.len() as u64;
    fs::write(destination, bytes)
}

pub fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else {
        None
    }
}

fn images<'a>(node: &'a WidgetNode, output: &mut BTreeSet<&'a str>) {
    let children = match node {
        WidgetNode::Vstack(node) => &node.children.0,
        WidgetNode::Hstack(node) => &node.children.0,
        WidgetNode::Zstack(node) => &node.children.0,
        WidgetNode::Image(node) => {
            output.insert(&node.src.0);
            return;
        }
        WidgetNode::Link(node) => {
            images(&node.child, output);
            return;
        }
        _ => return,
    };
    for child in children {
        images(child, output);
    }
}
