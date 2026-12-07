use std::{
    cell::{Cell, RefCell},
    fs,
    ops::Deref,
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TryRecvError},
    },
    time::Instant,
};

#[derive(Clone, Debug, PartialEq)]
enum Value {
    Batch { resource: u32, request: u32 },
    File(u32),
}
#[derive(Clone, Copy, Debug)]
enum Issue {
    Import,
    Copy,
    Preview,
    Cancelled(bool),
}

mod model {
    use super::*;

    pub(super) fn submit(size: Option<u64>, enqueue: impl FnOnce() -> bool) -> Result<(), Issue> {
        assert!(size.is_some_and(|size| size > 0));
        enqueue().then_some(()).ok_or(Issue::Import)
    }
    pub(super) fn imported(batch: &Value) -> Result<Value, Issue> {
        match batch {
            Value::Batch { resource, .. } => Ok(Value::File(*resource)),
            _ => Err(Issue::Import),
        }
    }
}

// Each synthetic file has one owner and is deleted when the last frame collection drops.
struct TempPath(PathBuf);
impl TempPath {
    fn fixture(name: &str) -> Self {
        let path = PathBuf::from(std::env::var_os("ATD_PREVIEW_SCRATCH").unwrap()).join(name);
        fs::write(&path, name).unwrap();
        Self(path)
    }
}
impl Deref for TempPath {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempPath {
    fn drop(&mut self) {
        fs::remove_file(&self.0).unwrap();
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Endpoint;
impl Endpoint {
    fn owner_is_current(&self) -> bool {
        true
    }
}
struct Relay;
impl Relay {
    fn endpoint(&self) -> Option<Endpoint> {
        Some(Endpoint)
    }
}
enum Surface {
    Panel,
}
use Surface::Panel;
struct Binding {
    token: u64,
    endpoint: Endpoint,
    relay: Relay,
    live: Arc<AtomicBool>,
}
struct App {
    module_windows: ModuleWindows,
    quitting: Cell<bool>,
}
#[derive(Default)]
struct ModuleWindows {
    card: RefCell<Option<Rc<Card>>>,
    offered: RefCell<Vec<(Value, Value, Weak<Vec<TempPath>>)>>,
}
impl ModuleWindows {
    fn document(&self, _: Surface) -> Option<u64> {
        Some(41)
    }
    fn capture_desktop_active() -> bool {
        true
    }
}

struct Card {
    available: Cell<bool>,
    painted: Cell<bool>,
    frames: Arc<Vec<TempPath>>,
}
impl first_paint::Surface for Card {
    fn available(&self) -> bool {
        self.available.get()
    }
    fn painted(&self) -> bool {
        self.painted.get()
    }
    fn dismiss(&self) {
        self.available.set(false);
    }
}

struct Media;
struct ResultAttachment(Value);
impl ResultAttachment {
    fn new(_: Arc<Binding>, batch: Value) -> Result<Self, String> {
        Ok(Self(batch))
    }
}
impl Media {
    fn link(path: &TempPath, _: ()) -> Result<Self, String> {
        assert_eq!(fs::read_to_string(&path.0).unwrap(), "recording.mp4");
        Ok(Self)
    }
    fn show_imported(
        self,
        windows: &ModuleWindows,
        token: u64,
        _: &Endpoint,
        file: Value,
        attachment: ResultAttachment,
        frames: Arc<Vec<TempPath>>,
    ) -> Result<first_paint::Receipt<Card>, String> {
        assert_eq!(Some(token), windows.document(Panel));
        windows
            .offered
            .borrow_mut()
            .push((file, attachment.0, Arc::downgrade(&frames)));
        let card = Rc::new(Card {
            available: Cell::new(true),
            painted: Cell::new(false),
            frames,
        });
        let (receipt, _) = first_paint::Receipt::new(&card, Instant::now());
        windows.card.replace(Some(card));
        Ok(receipt)
    }
}
enum Destination {
    Recording(Vec<TempPath>),
    Card,
    CopyFailed,
    Save(Option<PathBuf>),
    SaveFromResult { folder: Option<PathBuf> },
}
enum DeliveryOutcome {
    Imported(Value),
}
enum Phase {
    Importing(Receiver<Result<Value, Issue>>),
    Presenting(first_paint::Receipt<Card>, Value),
    Choosing(Issue),
}
enum Next {
    Continue(Phase),
    Finish(Result<DeliveryOutcome, ()>),
}
impl Next {
    fn expired() -> Self {
        Self::Finish(Err(()))
    }
}
struct ImportCapture {
    file: Arc<TempPath>,
    binding: Arc<Binding>,
    live: Arc<AtomicBool>,
    result: SyncSender<Result<Value, Issue>>,
}
struct Delivery {
    file: Arc<TempPath>,
    kind: (),
    binding: Arc<Binding>,
    live: Arc<AtomicBool>,
    destination: Destination,
    preview: Option<preview::Source>,
}
impl Delivery {
    fn configured_name(&self) -> &str {
        unreachable!("Recording card cannot save during an import")
    }
    fn prepare_save(&self, _: &App, _: &ModuleWindows, _: PathBuf, _: Issue) -> Next {
        unreachable!("Recording card cannot save during an import")
    }
    fn prompt(&self, _: &ModuleWindows, issue: Issue) -> Next {
        panic!("Unexpected pre-paint failure: {issue:?}")
    }
}

#[test]
fn first_paint_failure_retries_the_existing_import_and_all_three_frames_until_revoked() {
    for revoked in [false, true] {
        retry_after_failure(revoked);
    }
}

fn retry_after_failure(revoked: bool) {
    let app = App {
        quitting: Cell::default(),
        module_windows: ModuleWindows::default(),
    };
    let windows = &app.module_windows;
    let origin = Arc::new(AtomicBool::new(true));
    let frame_names = ["first.png", "second.png", "third.png"];
    let mut delivery = Delivery {
        file: Arc::new(TempPath::fixture("recording.mp4")),
        kind: (),
        binding: Arc::new(Binding {
            live: origin.clone(),
            relay: Relay,
            endpoint: Endpoint,
            token: 41,
        }),
        live: Arc::new(AtomicBool::new(true)),
        destination: Destination::Recording(frame_names.map(TempPath::fixture).into()),
        preview: None,
    };
    let original = Value::Batch {
        resource: 7,
        request: 123,
    };
    let Next::Continue(Phase::Importing(reply)) = delivery.start(&app, windows, |job| {
        assert!(job.binding.current(&app) && job.live.load(Ordering::Acquire));
        assert!(job.file.exists());
        job.result.send(Ok(original.clone())).unwrap();
        true
    }) else {
        panic!("Expected the first import");
    };
    let Next::Continue(Phase::Presenting(mut failed, file)) =
        delivery.advance_import(&app, windows, reply)
    else {
        panic!("Expected the first presentation receipt");
    };
    assert_eq!(file, Value::File(7));
    assert_eq!(failed.poll(Instant::now()), None);
    windows.card.borrow().as_ref().unwrap().available.set(false);
    assert_eq!(failed.poll(Instant::now()), Some(false));
    windows.card.take();
    drop(failed);

    let resubmit = |_| panic!("Retry must not submit a second import");
    if revoked {
        // The endpoint and document still match. Only the original authorization changed.
        origin.store(false, Ordering::Release);
        assert!(matches!(
            delivery.start(&app, windows, resubmit),
            Next::Finish(Err(()))
        ));
        let offers = windows.offered.borrow();
        assert_eq!(offers.len(), 1);
        assert!(offers[0].2.upgrade().is_some());
        drop(delivery);
        assert!(offers[0].2.upgrade().is_none());
        return;
    }
    let Next::Continue(Phase::Presenting(mut retry, retried)) =
        delivery.start(&app, windows, resubmit)
    else {
        panic!("Expected a replacement card");
    };
    assert_eq!(file, retried);
    let offers = windows.offered.borrow();
    assert_eq!(offers.len(), 2);
    assert_eq!(offers[0].1, original);
    assert_eq!(offers[1].1, original);
    assert!(Weak::ptr_eq(&offers[0].2, &offers[1].2));
    let mut paths = Vec::new();
    {
        let current = windows.card.borrow();
        let card = current.as_ref().unwrap();
        for frame in card.frames.iter() {
            paths.push(frame.0.clone());
        }
        let actual: Vec<_> = paths
            .iter()
            .map(|p| fs::read_to_string(p).unwrap())
            .collect();
        assert_eq!(actual, frame_names);
        card.painted.set(true);
    }
    assert_eq!(retry.poll(Instant::now()), Some(true));

    windows.card.take();
    drop(delivery);
    assert!(offers[0].2.upgrade().is_none());
    assert!(paths.iter().all(|p| !p.exists()));
}
