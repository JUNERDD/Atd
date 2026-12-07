#[path = "../src/uia/snapshot_scope.rs"]
mod scope;

use scope::*;

fn virtual_node() -> Metadata {
    Metadata {
        pid: 89,
        owner_path: vec![],
        kind: 7,
        editable: false,
        offscreen: false,
        control: true,
    }
}

fn root(tree: &mut ScopeTree) -> usize {
    tree.record(
        vec![1],
        None,
        Metadata {
            owner_path: vec![100],
            ..virtual_node()
        },
    )
}

fn node(tree: &mut ScopeTree, id: i32, parent: usize) -> usize {
    tree.record(vec![id], Some(parent), virtual_node())
}

#[test]
fn stable_raw_paths_deliver_descriptors_even_if_sibling_order_changes() {
    let mut first = ScopeTree::default();
    let r = root(&mut first);
    let a = node(&mut first, 2, r);
    node(&mut first, 3, a);
    node(&mut first, 4, r);

    let mut second = ScopeTree::default();
    let r = root(&mut second);
    node(&mut second, 4, r);
    let a = node(&mut second, 2, r);
    node(&mut second, 3, a);

    assert_eq!(first.confirmed_by(&second), [true, true, true, true]);
}

#[test]
fn same_process_windowless_leaf_cannot_deliver_text_after_raw_reparenting() {
    let mut first = ScopeTree::default();
    let r = root(&mut first);
    let a = node(&mut first, 2, r);
    let observed = node(&mut first, 3, a);
    node(&mut first, 4, r);
    let staged_name = "descriptor received between metadata samples";

    let mut second = ScopeTree::default();
    let r = root(&mut second);
    node(&mut second, 2, r);
    let b = node(&mut second, 4, r);
    node(&mut second, 3, b);

    let confirmed = first.confirmed_by(&second);
    assert_eq!(confirmed, [true, true, false, true]);
    assert_eq!(confirmed[observed].then_some(staged_name), None);
}

#[test]
fn protected_ancestor_pruned_by_rescan_withholds_its_whole_branch() {
    let mut first = ScopeTree::default();
    let r = root(&mut first);
    let a = node(&mut first, 2, r);
    node(&mut first, 3, a);
    node(&mut first, 4, r);

    let mut second = ScopeTree::default();
    let r = root(&mut second);
    // The Windows scanner never records a protected or unknown ancestor or its children.
    node(&mut second, 4, r);

    assert_eq!(first.confirmed_by(&second), [true, false, false, true]);
}

#[test]
fn edited_scope_visibility_or_process_changes_invalidate_descendants() {
    for changed in [
        Metadata {
            editable: true,
            ..virtual_node()
        },
        Metadata {
            offscreen: true,
            ..virtual_node()
        },
        Metadata {
            pid: 90,
            ..virtual_node()
        },
    ] {
        let mut first = ScopeTree::default();
        let r = root(&mut first);
        let a = node(&mut first, 2, r);
        node(&mut first, 3, a);

        let mut second = ScopeTree::default();
        let r = root(&mut second);
        let a = second.record(vec![2], Some(r), changed);
        node(&mut second, 3, a);

        assert_eq!(first.confirmed_by(&second), [true, false, false]);
    }
}

#[test]
fn ambiguous_runtime_ids_in_either_sample_cannot_confirm_a_branch() {
    let mut unique = ScopeTree::default();
    let r = root(&mut unique);
    let a = node(&mut unique, 2, r);
    node(&mut unique, 3, a);

    let mut duplicate = ScopeTree::default();
    let r = root(&mut duplicate);
    let a = node(&mut duplicate, 2, r);
    node(&mut duplicate, 3, a);
    node(&mut duplicate, 2, r);

    assert_eq!(unique.confirmed_by(&duplicate), [true, false, false]);
    assert_eq!(duplicate.confirmed_by(&unique), [true, false, false, false]);
}
