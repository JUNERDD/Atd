//! Re-exports the canonical single-instance activation and Explorer `add-files` wire schema
//! from `ai_win_core::explorer_protocol`.

pub use ai_win_core::explorer_protocol::*;

const _: () = {
    assert!(RELEASE_CLASS_U128 == 0x3083fff9_d106_4869_85c7_1b93269c07a8);
    assert!(DEVELOPMENT_CLASS_U128 == 0x872d9514_14d4_417b_9cdf_32a319d16892);
};
