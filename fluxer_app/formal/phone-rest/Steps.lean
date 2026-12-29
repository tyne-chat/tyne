/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public import Rest

/-! # What one step does

The facts that `Settles.lean` goes by. `Rest.lean` says what each means, and the solver answers all of them. -/

set_option veil.smt.trust true

veil module Rest

set_option maxHeartbeats 20000000   -- `veil module` has set a limit of its own, so here and not above it
set_option Elab.async false         -- one after the other: side by side they need more than 16 GB

-- what Veil's `veil_solve_temporal` does, with three steps more. Without them it stops here at "cannot translate"
local macro "one_step" : tactic => `(tactic| (
  unveil_temporal
  (try veil_cases_type* Or)
  all_goals (
    (try veil_destruct only [And, Exists])
    veil_fol !)
  all_goals (
    (try veil_simp only [eq_iff_iff] at *)
    (veil_dsimp +instances only [↓ reduceStateLabelDomainCodomainDsimproc] at *)
    veil_simp only [↓ Veil.Liveness.temporalBoolEq] at *
    (try simp only [Bool.ite_eq_true_distrib, decide_eq_true_eq] at *)
    __veil_neutralize_decidable_inst at *
    veil_solve)))

prove_temporal_by [quiet_stays] tclear hInit; tmonotone; one_step
prove_temporal_by [still_stays] tclear hInit; tmonotone; one_step
prove_temporal_by [still_rests] tclear hInit; tmonotone; one_step
prove_temporal_by [starts_free] tclear hNext hInv; one_step
prove_temporal_by [takes_two] tclear hInit; tintro f; tmonotone; one_step
prove_temporal_by [changes_two] tclear hInit; tintro w; tmonotone; one_step
prove_temporal_by [none_gets_hard] tclear hInit; tintro h; tmonotone; one_step
prove_temporal_by [free_is_nothing] tclear hInit; tmonotone; one_step
prove_temporal_by [weight_counts] tclear hInit; tmonotone; one_step
prove_temporal_by [left_counts] tclear hInit; tmonotone; one_step
prove_temporal_by [gets_less] tclear hInit; tintro a b w h s m d u d2 u2 g; tmonotone; one_step
prove_temporal_by [idle_keeps] tclear hInit; tintro w h s m d u g; tmonotone; one_step
prove_temporal_by [idle_looks] tclear hInit; tintro sg kd t c; tmonotone; one_step
prove_temporal_by [steps_look] tclear hInit; tintro sg kd t c l n x y z w; tmonotone; tsplit_ands <;> one_step
prove_temporal_by [goes_on] tclear hInit; tmonotone; one_step

end Rest
