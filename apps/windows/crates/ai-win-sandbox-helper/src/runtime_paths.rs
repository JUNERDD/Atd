use std::{
    ffi::OsString,
    fs::{self, File},
    io,
    path::{Component, Path, PathBuf, Prefix},
};

use crate::{
    acl_object::Id,
    native::equal_path,
    policy::{Mode, Policy, RuntimePath, invalid},
};

#[path = "runtime_path_handle.rs"]
mod handle;
use handle::{final_path, inspect, open_relative, open_volume};

struct Pin {
    file: File,
    path: PathBuf,
    id: Id,
    directory: bool,
}

impl Pin {
    fn new(file: File, path: PathBuf, directory: bool) -> io::Result<Self> {
        let id = inspect(&file, &path, directory)?;
        Ok(Self {
            file,
            path,
            directory,
            id,
        })
    }

    fn verify(&self) -> io::Result<()> {
        if inspect(&self.file, &self.path, self.directory)? == self.id {
            Ok(())
        } else {
            Err(invalid("Windows runtime path identity changed"))
        }
    }
}

pub(crate) struct RuntimeAnchors {
    code: Vec<Pin>,
    entry: Vec<Pin>,
    data: Vec<Pin>,
}

impl RuntimeAnchors {
    pub(crate) fn prepare(policy: &mut Policy) -> io::Result<Option<Self>> {
        let Some(runtime) = &policy.runtime else {
            return Ok(None);
        };
        let code = verbatim_disk_path(&runtime.code.path)?;
        let entry = verbatim_disk_path(&runtime.entry.path)?;
        let data = verbatim_disk_path(&runtime.data.path)?;
        let args = &policy.argv;
        if policy.cwd != runtime.data.path
            || !within(&entry, &code)
            || same(&entry, &code)
            || args.len() < 3
            || Path::new(&args[args.len() - 2]) != runtime.code.path
            || runtime.code.path.join(&args[args.len() - 1]) != runtime.entry.path
        {
            return Err(invalid(
                "runtime policy paths disagree with the worker command",
            ));
        }
        if overlaps(&data, &code) {
            return Err(invalid("Windows runtime code and data paths overlap"));
        }
        if policy.mode == Mode::Appcontainer
            && (!policy.read_roots.contains(&runtime.code.path)
                || policy.write_roots.as_slice() != [runtime.data.path.as_path()])
        {
            return Err(invalid(
                "runtime policy roots disagree with the approved code and data",
            ));
        }
        for read in &policy.read_roots {
            if overlaps(&data, &policy_root(policy, read)?) {
                return Err(invalid("Windows runtime data overlaps a read-only root"));
            }
        }
        // All names and code identities are checked before creating any missing data directories.
        let code = pin_path(Some(&runtime.code), &code, true, false)?;
        let entry = pin_path(Some(&runtime.entry), &entry, false, false)?;
        let data = pin_path(Some(&runtime.data), &data, true, true)?;
        let anchors = Self { code, entry, data };
        anchors.verify()?;
        let [code, data] = anchors.roots();
        policy.cwd = final_path(&data.file)?;
        for root in &mut policy.read_roots {
            if *root == runtime.code.path {
                *root = final_path(&code.file)?;
            }
        }
        for root in &mut policy.write_roots {
            if *root == runtime.data.path {
                *root = policy.cwd.clone();
            }
        }
        Ok(Some(anchors))
    }

    pub(crate) fn verify(&self) -> io::Result<()> {
        self.code
            .iter()
            .chain(&self.entry)
            .chain(&self.data)
            .try_for_each(Pin::verify)
    }

    pub(crate) fn is_acl_root(&self, path: &Path) -> bool {
        self.roots().iter().any(|pin| same(&pin.path, path))
    }

    pub(crate) fn verify_acl_root(&self, path: &Path, id: Id) -> io::Result<()> {
        if self
            .roots()
            .iter()
            .any(|pin| same(&pin.path, path) && pin.id != id)
        {
            return Err(invalid("Windows runtime access root identity changed"));
        }
        Ok(())
    }

    fn roots(&self) -> [&Pin; 2] {
        [
            self.code.last().expect("a pinned runtime code root"),
            self.data.last().expect("a pinned runtime data root"),
        ]
    }
}

/// Keep the runtime roots lexical for pre-launch overlap checks, including missing data paths.
pub(crate) fn policy_root(policy: &Policy, path: &Path) -> io::Result<PathBuf> {
    if policy
        .runtime
        .as_ref()
        .is_some_and(|runtime| path == runtime.code.path || path == runtime.data.path)
    {
        return verbatim_disk_path(path);
    }
    fs::canonicalize(path)
}

fn within(path: &Path, root: &Path) -> bool {
    path.ancestors().any(|parent| same(parent, root))
}

fn overlaps(left: &Path, right: &Path) -> bool {
    within(left, right) || within(right, left)
}

fn same(left: &Path, right: &Path) -> bool {
    equal_path(left.as_os_str(), right.as_os_str())
}

fn verbatim_disk_path(path: &Path) -> io::Result<PathBuf> {
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Err(invalid("Windows runtime paths require local drives"));
    };
    let mut result = match prefix.kind() {
        Prefix::Disk(_) => OsString::from(r"\\?\"),
        Prefix::VerbatimDisk(_) => OsString::new(),
        _ => return Err(invalid("Windows runtime paths require local drives")),
    };
    if parts.next() != Some(Component::RootDir)
        || parts.any(|part| {
            !matches!(part, Component::Normal(name)
            if !name.to_string_lossy().contains([':', '\0'])
                && !name.to_string_lossy().ends_with([' ', '.']))
        })
    {
        return Err(invalid("invalid Windows runtime path component"));
    }
    result.push(path);
    Ok(result.into())
}

/// Prepare Windows plugin data for consumers outside the runtime, such as MCP substitution.
pub(crate) fn prepare_data(path: &Path) -> io::Result<()> {
    pin_path(None, &verbatim_disk_path(path)?, true, true).map(drop)
}

fn pin_path(
    source: Option<&RuntimePath>,
    path: &Path,
    directory: bool,
    create: bool,
) -> io::Result<Vec<Pin>> {
    let mut paths = path.ancestors().collect::<Vec<_>>();
    paths.reverse();
    if paths.len() < 2 {
        return Err(invalid("a Windows runtime path cannot be a volume root"));
    }
    let identities = source.map(|source| &source.identities);
    if let Some(identities) = identities
        && (paths.len() != identities.len()
            || identities[0].is_none()
            || (!create && identities.iter().any(Option::is_none))
            || identities
                .iter()
                .skip_while(|item| item.is_some())
                .any(Option::is_some))
    {
        return Err(invalid("missing Windows runtime path observations"));
    }
    let expected = |index: usize| identities.and_then(|ids| ids[index].as_ref());
    let volume = open_volume(paths[0])?;
    let mut pins = vec![Pin::new(volume, paths[0].to_owned(), true)?];
    verify_identity(&pins[0], expected(0))?;
    for (index, path) in paths.iter().enumerate().skip(1) {
        let parent = &pins[index - 1];
        let expected = expected(index);
        let name = path
            .file_name()
            .ok_or_else(|| invalid("missing runtime path component"))?;
        let is_dir = directory || index < paths.len() - 1;
        let file = open_relative(&parent.file, name, is_dir, create && expected.is_none())?;
        let pin = Pin::new(file, path.to_path_buf(), is_dir)?;
        verify_identity(&pin, expected)?;
        pins.push(pin);
    }
    Ok(pins)
}

fn verify_identity(pin: &Pin, expected: Option<&(u32, String)>) -> io::Result<()> {
    if let Some((serial, id)) = expected
        && (pin.id.0 != *serial || id.parse::<u64>().ok() != Some(pin.id.1))
    {
        return Err(invalid(format!(
            "Windows runtime path identity changed: {}",
            pin.path.display()
        )));
    }
    Ok(())
}

#[cfg(test)]
#[path = "runtime_paths_tests.rs"]
mod tests;
