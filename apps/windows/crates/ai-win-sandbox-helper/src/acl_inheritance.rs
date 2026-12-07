// WinNT ACE_HEADER.AceFlags bits. For a file only object inheritance applies. For a
// directory an object-only ACE passes through as inherit-only for its file descendants.
pub(crate) const OBJECT: u32 = 1;
pub(crate) const CONTAINER: u32 = 2;
pub(crate) const NO_PROPAGATE: u32 = 4;
pub(crate) const INHERIT_ONLY: u32 = 8;
pub(crate) const INHERITED: u32 = 16;

pub(crate) fn child_flags(flags: u32, directory: bool) -> Option<u32> {
    let objects = flags & OBJECT != 0;
    let containers = flags & CONTAINER != 0;
    let propagate = flags & NO_PROPAGATE == 0;
    if (!directory && !objects) || (directory && !(containers || (objects && propagate))) {
        return None;
    }
    let mut child = INHERITED;
    if directory && propagate {
        child |= flags & (OBJECT | CONTAINER);
        if !containers {
            child |= INHERIT_ONLY;
        }
    }
    Some(child)
}
