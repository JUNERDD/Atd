#[path = "../../packaging/sparse-msix/pe-identity.rs"]
mod pe_identity;

fn main() {
    println!("cargo:rerun-if-changed=../../packaging/sparse-msix/Process.manifest");
    let identity = pe_identity::attributes("SandboxHelper");
    pe_identity::link(
        "atd-sandbox-helper",
        "com.junerdd.ai.atd-sandbox-helper",
        include_str!("../../packaging/sparse-msix/Process.manifest"),
        &identity,
    );
}
