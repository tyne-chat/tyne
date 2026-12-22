// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: scripts/docker_entrypoint.sh hands erl the cookie in a private file and
// not among its arguments. Each test starts a real node through the script.

import gleam/string
import support/fork_entrypoint as entrypoint

fn hidden(cookie: String) -> String {
  "cookie=" <> cookie <> "\nin arguments=False\n"
}

pub fn the_node_gets_the_cookie_outside_its_arguments_test() {
  let dir = entrypoint.run_dir()
  let output = entrypoint.start(dir, "FLUXER_ERLANG_COOKIE=forkcookieone")
  let modes =
    entrypoint.shell(
      "stat -c %a " <> dir <> "/erl_home " <> dir <> "/erl_home/.erlang.cookie",
    )
  entrypoint.shell("rm -rf " <> dir)
  assert output == hidden("forkcookieone")
  assert modes == "700\n600\n"
}

pub fn a_restart_takes_the_new_cookie_test() {
  let dir = entrypoint.run_dir()
  let first = entrypoint.start(dir, "FLUXER_ERLANG_COOKIE=forkcookieone")
  let second = entrypoint.start(dir, "FLUXER_ERLANG_COOKIE=forkcookietwo")
  entrypoint.shell("rm -rf " <> dir)
  assert first == hidden("forkcookieone")
  assert second == hidden("forkcookietwo")
}

pub fn a_cookie_file_setting_works_as_before_test() {
  let dir = entrypoint.run_dir()
  entrypoint.shell(
    "mkdir " <> dir <> " && echo forkcookiefile >" <> dir <> "/secret",
  )
  let output =
    entrypoint.start(dir, "FLUXER_ERLANG_COOKIE_FILE=" <> dir <> "/secret")
  entrypoint.shell("rm -rf " <> dir)
  assert output == hidden("forkcookiefile")
}

pub fn the_bouncer_gets_it_the_same_way_test() {
  let dir = entrypoint.run_dir()
  let output =
    entrypoint.start(
      dir,
      "FLUXER_GATEWAY_ROLE=bouncer HOSTNAME=bouncer-0"
        <> " FLUXER_BOUNCER_DNS_NAME=bouncer.invalid"
        <> " FLUXER_ERLANG_COOKIE=forkcookiebouncer",
    )
  entrypoint.shell("rm -rf " <> dir)
  assert output == hidden("forkcookiebouncer")
}

pub fn no_start_when_the_cookie_cannot_be_written_test() {
  let dir = entrypoint.run_dir()
  // A file where the run folder should be: nothing can be written under it.
  entrypoint.shell("echo taken >" <> dir)
  let output = entrypoint.start(dir, "FLUXER_ERLANG_COOKIE=forkcookieone")
  entrypoint.shell("rm -rf " <> dir)
  assert !string.contains(output, "cookie=")
}
