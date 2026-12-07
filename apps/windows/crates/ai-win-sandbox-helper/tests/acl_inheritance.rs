#[path = "../src/acl_inheritance.rs"]
mod inheritance;

use inheritance::{CONTAINER, INHERIT_ONLY, INHERITED, NO_PROPAGATE, OBJECT, child_flags};

#[test]
fn integrity_label_inheritance_distinguishes_files_and_directories() {
    assert_eq!(child_flags(0, true), None);
    assert_eq!(child_flags(0, false), None);
    assert_eq!(child_flags(CONTAINER, false), None);
    assert_eq!(child_flags(CONTAINER, true), Some(INHERITED | CONTAINER));
    assert_eq!(
        child_flags(OBJECT | CONTAINER, true),
        Some(INHERITED | OBJECT | CONTAINER)
    );
    let through = child_flags(OBJECT, true).unwrap();
    assert_eq!(through, INHERITED | INHERIT_ONLY | OBJECT);
    assert_eq!(child_flags(through, false), Some(INHERITED));
    assert_eq!(child_flags(OBJECT | NO_PROPAGATE, true), None);
    assert_eq!(child_flags(OBJECT | NO_PROPAGATE, false), Some(INHERITED));
    assert_eq!(child_flags(CONTAINER | NO_PROPAGATE, true), Some(INHERITED));
    assert_eq!(child_flags(INHERITED, true), None);
}
