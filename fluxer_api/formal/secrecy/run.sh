#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks the model of what somebody can tell about messages that are hidden from them, in Veil (Lean 4; README.md).
# Needs Docker and Python; every step runs in a container with a memory and a time limit.
#
#   run.sh                       proof and questions
#   run.sh proof                 do the theorems hold, for any number of messages, channels and requests?
#   run.sh kernel                the same, but nothing the solver says is believed
#   run.sh questions [name...]   does each rule still matter? (questions.txt)
#   run.sh story name            the steps that led to that question's failure
#
# The first run also builds Veil (tools/formal/veil/, where the steps of this script are too): five minutes and 7 GB.
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not run.
#
# LEAN_WORK      where all that and the results go (default: ~/.cache/tyne-lean), in veil/<versions>/secrecy/
# FORMAL_LIMIT   seconds for one step (default: 2400)
# FORMAL_CPUS    how many processors to use (default: 8)

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
. "$here/../../../tools/formal/veil/model.sh"
model Secrecy "$@"
