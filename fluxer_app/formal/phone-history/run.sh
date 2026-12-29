#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks the model of the history on phones, in Veil (Lean 4), and compares recorded runs of the phone app with it
# (README.md). Needs Docker and Python; every step runs in a container with a memory and a time limit.
#
#   run.sh                           proof, questions and examples: about twenty minutes
#   run.sh proof                     do the theorems hold, for any number of messages? five minutes
#   run.sh kernel                    the same, but nothing the solver says is believed: half an hour
#   run.sh questions [name...]       does each rule still matter? (questions.txt) twelve minutes
#   run.sh story name                the steps that led to that question's failure
#   run.sh runs [--without rule]... file...   does the model allow these recorded runs?
#   run.sh examples                  those in recorded/
#
# The first run also builds Veil (tools/formal/veil/, where the steps of this script are too): five minutes and 7 GB.
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not run.
#
# LEAN_WORK      where all that and the results go (default: ~/.cache/tyne-lean), in veil/<versions>/phone/
# FORMAL_LIMIT   seconds for one step (default: 2400)
# FORMAL_CPUS    how many processors to use (default: 8)
# FORMAL_PARTS   in how many parts the kernel checks the proofs (default: 5; in fewer they do not fit into the memory)

set -euo pipefail
: "${FORMAL_PARTS:=5}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
. "$here/../../../tools/formal/veil/model.sh"
model Phone "$@"
