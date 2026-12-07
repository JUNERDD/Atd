#[path = "../../packaging/sparse-msix/pe-identity.rs"]
mod pe_identity;

fn main() {
    println!("cargo:rerun-if-changed=../../packaging/sparse-msix/Process.manifest");
    let identity = pe_identity::attributes("ComputerDriver");
    pe_identity::link(
        "atd-computer-driver",
        "com.junerdd.ai.atd-computer-driver",
        include_str!("../../packaging/sparse-msix/Process.manifest"),
        &identity,
    );
}
