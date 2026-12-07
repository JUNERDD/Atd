use super::Failure;

const MAX_CHAIN_NODES: usize = 20;

pub(super) fn trace<N>(
    mut node: N,
    root: &N,
    same: impl Fn(&N, &N) -> Result<bool, Failure>,
    inspect: impl Fn(&N) -> Result<(), Failure>,
    parent: impl Fn(&N) -> Result<N, Failure>,
) -> Result<Vec<N>, Failure> {
    let mut visited = Vec::new();
    for _ in 0..MAX_CHAIN_NODES {
        inspect(&node)?;
        for seen in &visited {
            if same(&node, seen)? {
                return Err(Failure::Protected);
            }
        }
        let at_root = same(&node, root)?;
        if at_root {
            visited.push(node);
            return Ok(visited);
        }
        let ancestor = parent(&node)?;
        visited.push(node);
        node = ancestor;
    }
    Err(Failure::Protected)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::capabilities::surfaces::selection) enum TextKind {
    StandardEdit,
    ProviderEdit,
    Other,
}

pub(super) fn classify_edit(edit_type: bool, native_plain_edit: Option<bool>) -> TextKind {
    if !edit_type {
        return TextKind::Other;
    }
    if native_plain_edit == Some(true) {
        return TextKind::StandardEdit;
    }
    if native_plain_edit.is_none() {
        return TextKind::ProviderEdit;
    }
    TextKind::Other
}

impl TextKind {
    pub(in crate::capabilities::surfaces::selection) fn permits_uia(self, et: bool) -> bool {
        !et || self != Self::Other
    }

    pub(in crate::capabilities::surfaces::selection) fn permits_copy(self) -> bool {
        self == Self::StandardEdit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn verified(nodes: &[(usize, u32, Option<bool>)]) -> Result<Vec<usize>, Failure> {
        trace(
            0,
            &2,
            |a, b| Ok(a == b),
            |id| match nodes.get(*id) {
                Some((_, 31, Some(false))) => Ok(()),
                Some((_, 31, _)) => Err(Failure::Protected),
                _ => Err(Failure::TargetChanged),
            },
            |id| nodes.get(*id).map(|node| node.0).ok_or(Failure::Protected),
        )
    }

    #[test]
    fn explicit_nonpassword_leaf_cannot_mask_a_password_or_unknown_parent() {
        assert!(
            verified(&[
                (1, 31, Some(false)),
                (2, 31, Some(false)),
                (2, 31, Some(false))
            ])
            .is_ok()
        );
        for password in [Some(true), None] {
            assert!(matches!(
                verified(&[
                    (1, 31, Some(false)),
                    (2, 31, password),
                    (2, 31, Some(false))
                ]),
                Err(Failure::Protected),
            ));
        }
    }

    #[test]
    fn disconnected_cycles_wrong_process_and_depth_never_reach_the_authorized_root() {
        for paths in [
            vec![
                (1, 31, Some(false)),
                (0, 31, Some(false)),
                (2, 31, Some(false)),
            ],
            vec![
                (1, 31, Some(false)),
                (9, 31, Some(false)),
                (2, 31, Some(false)),
            ],
            vec![
                (1, 31, Some(false)),
                (2, 88, Some(false)),
                (2, 31, Some(false)),
            ],
        ] {
            assert!(verified(&paths).is_err());
        }
        let far = MAX_CHAIN_NODES + 20;
        assert!(trace(0, &far, |a, b| Ok(a == b), |_| Ok(()), |i| Ok(i + 1)).is_err());
    }

    #[test]
    fn reused_window_identity_or_transient_focus_cannot_continue_the_same_proof() {
        let original = (31, 171, 28);
        let observed = std::cell::Cell::new(original);
        let proof = trace(
            0,
            &2,
            |a, b| Ok(a == b),
            |_| {
                if observed.get() == original {
                    Ok(())
                } else {
                    Err(Failure::TargetChanged)
                }
            },
            |node| {
                observed.set((31, 172, 28));
                Ok(node + 1)
            },
        );
        assert!(matches!(proof, Err(Failure::TargetChanged)));
    }

    #[test]
    fn et_grid_is_not_an_edit_and_provider_text_never_allows_copy_injection() {
        let standard = classify_edit(true, Some(true));
        let cell_grid = classify_edit(false, Some(false));
        let virtual_editor = classify_edit(true, None);
        assert!(standard.permits_uia(true) && standard.permits_copy());
        assert!(!cell_grid.permits_uia(true) && !cell_grid.permits_copy());
        assert!(virtual_editor.permits_uia(true) && !virtual_editor.permits_copy());
        assert!(!classify_edit(true, Some(false)).permits_copy());
    }
}
