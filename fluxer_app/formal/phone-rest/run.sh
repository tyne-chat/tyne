#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks the model of how the phone's chat comes to rest, in Veil (Lean 4; README.md). Needs Docker and Python; every
# step runs in a container with a memory and a time limit.
#
#   run.sh                       all of this but `kernel`
#   run.sh proof                 every theorem, for any number of loads
#   run.sh kernel                what always holds (Rest.lean), but nothing the solver says is believed
#   run.sh questions [name...]   every order of what can happen, with two loads at once (questions.txt)
#   run.sh story name            the steps that led to that question's failure
#
# The first run also builds Veil (tools/formal/veil/, where the steps of this script are too): five minutes and 7 GB.
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not run.
#
# LEAN_WORK      where all that and the results go (default: ~/.cache/tyne-lean), in veil/<versions>/rest/
# FORMAL_LIMIT   seconds for one step (default: 3600)
# FORMAL_CPUS    how many processors to use (default: 8)
# FORMAL_PARTS   in how many parts the kernel checks that (default: 3)

set -euo pipefail
: "${FORMAL_LIMIT:=3600}" "${FORMAL_PARTS:=3}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
. "$here/../../../tools/formal/veil/model.sh"
model Rest "$@"
