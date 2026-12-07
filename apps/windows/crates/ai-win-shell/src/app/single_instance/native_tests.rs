use super::*;
use atd_explorer_ext::protocol::Ticket;
use std::{collections::HashSet, process::Command as Child};

const RUNNER: &str = "ATD_M7_ISOLATED_WINDOWS_TEST";
const CHILD: &str = "ATD_M7_TEST_ACTIVATION_TICKET";
const HELPER: &str = "app::single_instance::native_tests::authenticated_activation_child";

#[test]
#[ignore = "requires an isolated Windows account with no running Atd"]
fn simultaneous_activations_reach_the_background_inbox_while_the_sta_is_busy() {
    assert_eq!(std::env::var(RUNNER).as_deref(), Ok("1"));
    let shell = claim(None)
        .unwrap()
        .expect("the test account has another Atd instance");
    let executable = std::env::current_exe().unwrap();
    let mut children = Vec::new();
    let mut expected = HashSet::new();
    for index in 0..24 {
        let name = format!("{index:023}.json");
        expected.insert(name.clone());
        let child = Child::new(&executable)
            .args(["--ignored", "--exact", HELPER])
            .env(CHILD, name)
            .spawn()
            .unwrap();
        children.push(child);
    }
    // No UI polling or queue draining takes place until all client processes have received ACKs.
    for child in &mut children {
        assert!(child.wait().unwrap().success());
    }
    let mut actual = HashSet::new();
    while let Some(Command::AddFiles { ticket }) = shell.take() {
        assert!(actual.insert(ticket.name().to_owned()));
    }
    assert_eq!(actual, expected);
}

#[test]
#[ignore = "subprocess of the isolated activation test"]
fn authenticated_activation_child() {
    assert_eq!(std::env::var(RUNNER).as_deref(), Ok("1"));
    let ticket =
        Ticket::try_from(std::env::var(CHILD).expect("activation subprocess only")).unwrap();
    let command = Command::AddFiles { ticket };
    assert!(claim(Some(&command)).unwrap().is_none());
}
