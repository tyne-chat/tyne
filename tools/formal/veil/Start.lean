/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public import Veil

-- The solver is believed. `veil.sh kernel` switches this off, and Lean checks the solver's proofs too.
set_option veil.smt.trust true

/-! # What this is a model of, and what it says

A lock, to begin with: any number of devices, and never two that hold it. Say here what the model leaves out. -/

veil module NAME

type device

relation holds : device → Bool      -- a set: the devices that hold the lock
individual free : Bool              -- a variable: what the lock itself says

#gen_state

after_init {
  holds D := false                  -- a capital letter stands for all
  free := true
}

-- An action is a step that can happen whenever its `require` allows it. Its lines come one after the other.
action take (d : device) {
  require free
  holds d := true
  free := false
}

action release (d : device) {
  require holds d
  holds d := false
  free := true
}

/-! ## What we want to know -/
safety [one_holder] holds A ∧ holds B → A = B

/-! ## Why it holds: what else is always so -/
invariant [free_means_nobody] free → ¬ holds D

#gen_spec

#check_invariants

-- the model as a program, for recorded runs of the code
#gen_executable

end NAME
