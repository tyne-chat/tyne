/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public import Rest
public import Steps
public import Descent

/-! # It always comes to rest -/

veil module Rest

set_option maxHeartbeats 20000000
set_option synthInstance.maxHeartbeats 1000000

prove_temporal_by [always_comes_to_rest]
  tintro room fair
  texit
  intro e i given
  obtain ⟨init, steps, inv, fair⟩ := given
  have run := And.intro init (And.intro steps inv)
  classical
  -- the run from `i` on, and what is said about its state number k
  let X (k : Nat) : σ := e (i + k)
  let Quiet (k : Nat) : Prop := isQuiet th (X k)
  let Stale (k : Nat) : Prop := isStale th (X k)
  let Scrolling (k : Nat) : Prop := isScrolling th (X k)
  let Unsure (k : Nat) : Prop := unsure th (X k)
  let Busy (k : Nat) : Prop := busy th (X k)
  let Still (k : Nat) : Prop := still th (X k)
  let Free (k : Nat) (l : load) : Prop := isFree l th (X k)
  let Hard (k : Nat) (l : load) : Prop := hard l th (X k)
  let Weight (k : Nat) (l : load) : Int := weight l th (X k)
  let Left (k : Nat) (d u : Bool) : Int := left d u th (X k)
  let Idles (k : Nat) : Prop := (veil_tr% idle) (X k) (X (k + 1))
  have start : ∀ l, Free 0 l := starts_free._proof th hass e i run
  have two : ∀ (f : load → Prop) (k : Nat), (∀ l, f l → Free k l) →
      ∃ a b, ∀ l, l ≠ a → l ≠ b → f l → Free (k + 1) l := takes_two._proof th hass e i run
  have few : ∀ k, ∃ taken : List load, taken.Nodup ∧ ∀ l, l ∉ taken → Free k l :=
    Descent.finitely start fun k => two (Free k) k fun _ hl => hl
  have roomy : ∀ k, (veil_term% hasRoom) (X k) := by
    intro k
    obtain ⟨taken, -, h⟩ := few k
    obtain ⟨n, hn, least⟩ := room (taken.filter fun l => ¬ Free k l)
    simp only [List.mem_filter, decide_not, Bool.not_eq_true', decide_eq_false_iff_not, not_and,
      Classical.not_not] at hn least
    have free : Free k n :=
      Classical.byContradiction fun hf => hf (hn (Classical.byContradiction fun ht => hf (h n ht)))
    exact Exists.intro n (And.intro free fun m hm => least m fun _ => hm)
  intro K quiet
  have calm : ∀ k, K ≤ k → Quiet k := by
    intro k hk
    obtain ⟨d, rfl⟩ := Nat.exists_eq_add_of_le hk
    induction d with
    | zero => exact quiet
    | succ d ih => exact quiet_stays._proof th hass e i run (K + d) (ih (by omega))
  obtain ⟨J, hJ, done⟩ := Descent.ends (W := Weight) (H := Hard) (S := Stale) (M := Scrolling) (D := Unsure) (U := Busy)
    (g := fun k => Left k (decide (Unsure k)) (decide (Busy k))) (moves := fun k => ¬ Idles k) (still := Still) (K := K)
    (fun k => by
      obtain ⟨taken, once, h⟩ := few k
      refine ⟨taken, once, fun l hl => ?_⟩
      have := not_or.mp (free_is_nothing._proof th hass e i run k l (h l hl))
      exact ⟨Classical.not_not.mp this.1, this.2⟩)
    (fun k => ⟨weight_counts._proof th hass e i run k, left_counts._proof th hass e i run k _ _⟩)
    (fun k hk => changes_two._proof th hass e i run (Weight k) k ⟨calm k hk, fun _ => rfl⟩)
    (fun k hk => none_gets_hard._proof th hass e i run (Hard k) k ⟨calm k hk, fun _ hl => hl⟩)
    (fun k _ hm => by
      have same := Classical.not_not.mp (idle_keeps._proof th hass e i run (Weight k) (Hard k) (Stale k) (Scrolling k)
        (decide (Unsure k)) (decide (Busy k)) _ k
        ⟨And.intro (fun _ => rfl) (And.intro (fun _ => Iff.rfl) (And.intro Iff.rfl (And.intro Iff.rfl
          (And.intro decide_eq_true_iff.symm (And.intro decide_eq_true_iff.symm rfl))))), Classical.not_not.mp hm⟩)
      obtain ⟨h1, h2, h3, h4, h5, h6, h7⟩ : (∀ l, Weight (k + 1) l = Weight k l) ∧ (∀ l, Hard (k + 1) l ↔ Hard k l) ∧
        (Stale (k + 1) ↔ Stale k) ∧ (Scrolling (k + 1) ↔ Scrolling k) ∧ (Unsure (k + 1) ↔ decide (Unsure k) = true) ∧
        (Busy (k + 1) ↔ decide (Busy k) = true) ∧ Left (k + 1) (decide (Unsure k)) (decide (Busy k)) =
          Left k (decide (Unsure k)) (decide (Busy k)) := same
      rw [decide_eq_true_iff] at h5 h6
      exact ⟨h1, h2, h3, h4, h5, h6, by simpa only [h5, h6] using h7⟩)
    (fun k hk hm a b others => by
      have := gets_less._proof th hass e i run a b (Weight k) (Hard k) (Stale k) (Scrolling k) (decide (Unsure k))
        (decide (Busy k)) (decide (Unsure (k + 1))) (decide (Busy (k + 1))) _ k
        ⟨⟨calm k hk, And.intro (fun _ => rfl) (And.intro (fun _ => Iff.rfl) (And.intro Iff.rfl (And.intro Iff.rfl
          (And.intro decide_eq_true_iff.symm (And.intro decide_eq_true_iff.symm rfl)))))⟩, hm⟩
        ⟨decide_eq_true_iff.symm, decide_eq_true_iff.symm, others⟩
      simp only [decide_eq_true_eq] at this
      exact this)
    (fun k hk => by
      -- something goes on, or nothing can, and then it is still
      obtain ⟨j, h⟩ := fair k
      rw [Nat.add_assoc] at h
      refine ⟨k + j, by omega, ?_⟩
      rcases h with a | stuck
      · refine .inl fun idles => ?_
        obtain ⟨sg, kd, t, c, hl⟩ : ∃ sg kd t c, looks sg kd t c th (X (k + j)) :=
          ⟨_, _, _, _, And.intro (fun _ => rfl) (And.intro (fun _ => rfl) (And.intro Iff.rfl Iff.rfl))⟩
        have same := Classical.not_not.mp (idle_looks._proof th hass e i run sg kd t c (k + j) ⟨hl, idles⟩)
        have different := fun l n x y z w => steps_look._proof th hass e i run sg kd t c l n x y z w (k + j)
        rcases a with a | a | a | a | a | a | a | a | a | a | a | a | a | a | a
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).1 ⟨hl, a⟩ same
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).2.1 ⟨hl, a⟩ same
        · obtain ⟨l, x, y, z, w, a⟩ := a; exact (different l l x y z w).2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, x, y, a⟩ := a; exact (different l l x y true true).2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, n, x, a⟩ := a; exact (different l n x true true true).2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, n, x, y, z, a⟩ := a; exact (different l n x y z true).2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, x, y, a⟩ := a; exact (different l l x y true true).2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).2.2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).2.2.2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).2.2.2.2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, n, a⟩ := a; exact (different l n true true true true).2.2.2.2.2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).2.2.2.2.2.2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).2.2.2.2.2.2.2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, a⟩ := a; exact (different l l true true true true).2.2.2.2.2.2.2.2.2.2.2.2.2.1 ⟨hl, a⟩ same
        · obtain ⟨l, x, a⟩ := a; exact (different l l x true true true).2.2.2.2.2.2.2.2.2.2.2.2.2.2 ⟨hl, a⟩ same
      · refine .inr (Classical.byContradiction fun more => stuck ?_)
        rcases goes_on._proof th hass e i run (k + j) ⟨calm (k + j) (by omega), roomy (k + j), more⟩ with
          a | a | a | a | a | a | a | a | a | a | a | a | a | a | a
        · obtain ⟨l, s', a⟩ := a; left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, s', a⟩ := a; (iterate 1 right); left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, x, y, z, w, s', a⟩ := a; (iterate 2 right); left
          exact Exists.intro s' (Exists.intro l (Exists.intro x (Exists.intro y (Exists.intro z (Exists.intro w a)))))
        · obtain ⟨l, x, y, s', a⟩ := a; (iterate 3 right); left
          exact Exists.intro s' (Exists.intro l (Exists.intro x (Exists.intro y a)))
        · obtain ⟨l, n, x, s', a⟩ := a; (iterate 4 right); left
          exact Exists.intro s' (Exists.intro l (Exists.intro n (Exists.intro x a)))
        · obtain ⟨l, n, x, y, z, s', a⟩ := a; (iterate 5 right); left
          exact Exists.intro s' (Exists.intro l (Exists.intro n (Exists.intro x (Exists.intro y (Exists.intro z a)))))
        · obtain ⟨l, x, y, s', a⟩ := a; (iterate 6 right); left
          exact Exists.intro s' (Exists.intro l (Exists.intro x (Exists.intro y a)))
        · obtain ⟨l, s', a⟩ := a; (iterate 7 right); left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, s', a⟩ := a; (iterate 8 right); left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, s', a⟩ := a; (iterate 9 right); left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, n, s', a⟩ := a; (iterate 10 right); left; exact Exists.intro s' (Exists.intro l (Exists.intro n a))
        · obtain ⟨l, s', a⟩ := a; (iterate 11 right); left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, s', a⟩ := a; (iterate 12 right); left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, s', a⟩ := a; (iterate 13 right); left; exact Exists.intro s' (Exists.intro l a)
        · obtain ⟨l, x, s', a⟩ := a; (iterate 14 right); exact Exists.intro s' (Exists.intro l (Exists.intro x a)))
  have stays : ∀ d, Still (J + d) := by
    intro d
    induction d with
    | zero => exact done
    | succ d ih =>
      exact Classical.not_not.mp (still_stays._proof th hass e i run (J + d) ⟨calm (J + d) (by omega), ih⟩)
  refine ⟨J - K, fun d => ?_⟩
  rw [show i + K + (J - K) + d = i + (J + d) by omega]
  exact still_rests._proof th hass e i run (J + d) (stays d)

end Rest
