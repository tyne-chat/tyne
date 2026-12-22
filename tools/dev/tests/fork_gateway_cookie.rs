// SPDX-License-Identifier: AGPL-3.0-or-later

//! The gateway's vm.args template carries no cookie (docker_entrypoint.sh hands it to erl in a
//! file), so the dev orchestrator, which renders the same template, adds its own.

use fluxer_dev::gateway::write_gateway_config;
use fluxer_dev::paths::GATEWAY_CONFIG_DIR;
use std::fs;

#[test]
fn a_dev_node_gets_its_cookie() {
    let dir = tempfile::tempdir().unwrap();
    write_gateway_config(dir.path(), "gw@127.0.0.1", "dev-cookie", "9001").unwrap();
    let rendered = fs::read_to_string(dir.path().join("vm.args")).unwrap();
    let cookies = rendered
        .lines()
        .filter(|line| line.starts_with("-setcookie"))
        .collect::<Vec<_>>();
    assert_eq!(cookies, ["-setcookie dev-cookie"]);
}

#[test]
fn no_template_carries_the_cookie() {
    for name in ["vm.args.src", "bouncer_vm.args.src"] {
        let template = fs::read_to_string(GATEWAY_CONFIG_DIR.join(name)).unwrap();
        assert!(!template.to_lowercase().contains("cookie"), "{name}");
    }
}
