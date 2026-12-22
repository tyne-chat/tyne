// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: runs scripts/docker_entrypoint.sh as the image does, for
// `fluxer_gateway/fork/entrypoint_cookie_test.gleam`. The node it starts runs
// `report` below in place of the gateway and stops.

import gleam/dynamic.{type Dynamic}
import gleam/erlang/atom.{type Atom}
import gleam/erlang/charlist.{type Charlist}
import gleam/int
import gleam/list
import gleam/string

type FileError

@external(erlang, "os", "cmd")
fn os_cmd(command: Charlist) -> Charlist

@external(erlang, "os", "getpid")
fn os_pid() -> Charlist

@external(erlang, "erlang", "unique_integer")
fn unique_integer() -> Int

@external(erlang, "code", "get_path")
fn code_path() -> List(Charlist)

@external(erlang, "filename", "absname")
fn absolute(path: Charlist) -> Charlist

@external(erlang, "file", "read_file")
fn read_file(path: String) -> Result(BitArray, FileError)

@external(erlang, "erlang", "get_cookie")
fn cookie() -> Atom

@external(erlang, "binary", "split")
fn split(
  subject: BitArray,
  pattern: BitArray,
  options: List(Atom),
) -> List(BitArray)

@external(erlang, "io", "put_chars")
fn put_chars(text: String) -> Dynamic

@external(erlang, "erlang", "halt")
fn halt(status: Int) -> Nil

pub fn shell(command: String) -> String {
  charlist.to_string(os_cmd(charlist.from_string(command)))
}

pub fn run_dir() -> String {
  "/tmp/fork_entrypoint_"
  <> charlist.to_string(os_pid())
  <> "_"
  <> int.to_string(int.absolute_value(unique_integer()))
}

/// The output of a start with only `env` (shell assignments) and the settings
/// every start needs: `report`'s two lines, or what the script refused.
pub fn start(run_dir: String, env: String) -> String {
  let paths =
    code_path()
    |> list.map(fn(path) { charlist.to_string(absolute(path)) })
    |> list.filter(string.contains(_, "/build/dev/erlang/"))
    |> list.map(fn(path) { "-pa " <> path })
    |> string.join(" ")
  shell(
    "env -i PATH=\"$PATH\" HOME=/nonexistent FLUXER_GATEWAY_HOME=\"$PWD\""
    <> " FLUXER_GATEWAY_RUN_DIR="
    <> run_dir
    <> " FLUXER_ERLANG_DIST_PORT="
    <> free_port()
    <> " ERL_AFLAGS='"
    <> paths
    <> " -s support@fork_entrypoint report' "
    <> env
    <> " sh scripts/docker_entrypoint.sh 2>&1",
  )
}

/// Runs in the node the entrypoint started, before the gateway would.
pub fn report() -> Nil {
  let assert Ok(command_line) = read_file("/proc/self/cmdline")
  let arguments = split(command_line, <<0>>, [atom.create("global")])
  let secret = <<atom.to_string(cookie()):utf8>>
  let shown =
    list.any(arguments, fn(argument) {
      argument == <<"-setcookie":utf8>> || contains(argument, secret)
    })
  put_chars(
    "cookie="
    <> atom.to_string(cookie())
    <> "\nin arguments="
    <> string.inspect(shown)
    <> "\n",
  )
  halt(0)
}

fn contains(subject: BitArray, pattern: BitArray) -> Bool {
  list.length(split(subject, pattern, [])) > 1
}

type ListenOption {
  Reuseaddr(Bool)
}

type Socket

@external(erlang, "gen_tcp", "listen")
fn listen(port: Int, options: List(ListenOption)) -> Result(Socket, Dynamic)

@external(erlang, "inet", "port")
fn port(socket: Socket) -> Result(Int, Dynamic)

@external(erlang, "gen_tcp", "close")
fn close(socket: Socket) -> Atom

fn free_port() -> String {
  let assert Ok(socket) = listen(0, [Reuseaddr(True)])
  let assert Ok(number) = port(socket)
  close(socket)
  int.to_string(number)
}
