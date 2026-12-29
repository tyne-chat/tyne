/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public section

/-! # What gets less again and again comes to an end

Ordinary Lean, without Veil and without the chat. `ends` is what `Settles.lean` uses. In it `W k l` is how far the load
`l` is from its end in the state number `k`, and `H k l` whether it is one whose end can ask for more. -/

namespace Descent

/-- only finitely many are not zero -/
def Few {L : Type} (f : L → Nat) : Prop := ∃ xs : List L, xs.Nodup ∧ ∀ l, l ∉ xs → f l = 0

open Classical in
noncomputable def total {L : Type} (f : L → Nat) : Nat := if h : Few f then (h.choose.map f).sum else 0

open Classical in
theorem sum_filter {L : Type} (f : L → Nat) (xs : List L) : ((xs.filter (f · ≠ 0)).map f).sum = (xs.map f).sum := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    by_cases h : f x = 0 <;> simp_all

open Classical in
theorem total_eq {L : Type} {f : L → Nat} {xs : List L} (hn : xs.Nodup) (hx : ∀ l, l ∉ xs → f l = 0) :
    total f = (xs.map f).sum := by
  have h : Few f := ⟨xs, hn, hx⟩
  simp only [total, h, dite_true]
  have hc := h.choose_spec
  rw [← sum_filter f xs, ← sum_filter f h.choose]
  apply List.Perm.sum_nat
  apply List.Perm.map
  rw [List.perm_ext_iff_of_nodup (hc.1.filter _) (hn.filter _)]
  intro l
  have h1 := hc.2 l
  have h2 := hx l
  simp only [List.mem_filter]
  grind

def pair {L : Type} [DecidableEq L] (f : L → Nat) (a b : L) : Nat := if a = b then f a else f a + f b

theorem sum_le {L : Type} {f f' : L → Nat} (xs : List L) (h : ∀ m ∈ xs, f' m ≤ f m) :
    (xs.map f').sum ≤ (xs.map f).sum := by
  induction xs with
  | nil => simp
  | cons x xs ih =>
    have := h x (by simp)
    have := ih (fun m hm => h m (by simp [hm]))
    simp; omega

open Classical in
/-- Two of them may change, and the rest does not get more. -/
theorem total_change {L : Type} [DecidableEq L] {f f' : L → Nat} (a b : L) (hf : Few f)
    (h : ∀ m, m ≠ a → m ≠ b → f' m ≤ f m) :
    Few f' ∧ ∃ rest rest', rest' ≤ rest ∧ total f = pair f a b + rest ∧ total f' = pair f' a b + rest' := by
  obtain ⟨xs, hn, hx⟩ := hf
  let zs := xs.filter (fun m => m ≠ a ∧ m ≠ b)
  let ys := (if a = b then [a] else [a, b]) ++ zs
  have hz : zs.Nodup := hn.filter _
  have hy : ys.Nodup := by
    show ((if a = b then [a] else [a, b]) ++ zs).Nodup
    have hza : a ∉ zs := by simp [zs]
    have hzb : b ∉ zs := by simp [zs]
    split <;> simp_all
  have hout : ∀ l, l ∉ ys → l ≠ a ∧ l ≠ b ∧ l ∉ xs := by
    intro l hl
    have : l ∉ (if a = b then [a] else [a, b]) ++ zs := hl
    simp only [List.mem_append, zs, List.mem_filter] at this
    split at this <;> simp_all <;> grind
  have hf : ∀ l, l ∉ ys → f l = 0 := fun l hl => hx l (hout l hl).2.2
  have hf' : ∀ l, l ∉ ys → f' l = 0 := fun l hl => by
    have := h l (hout l hl).1 (hout l hl).2.1
    have := hf l hl
    omega
  refine ⟨⟨ys, hy, hf'⟩, (zs.map f).sum, (zs.map f').sum, ?_, ?_, ?_⟩
  · apply sum_le
    intro m hm
    have : m ≠ a ∧ m ≠ b := by simpa [zs] using (List.mem_filter.mp hm).2
    exact h m this.1 this.2
  · rw [total_eq hy hf]
    simp only [ys, pair]
    split <;> simp <;> omega
  · rw [total_eq hy hf']
    simp only [ys, pair]
    split <;> simp <;> omega

/-- What never gets more, and gets less again and again until Q, comes to Q. -/
theorem comes_to {M : Type} {lt : M → M → Prop} (wf : WellFounded lt) (trans : ∀ {a b c}, lt a b → lt b c → lt a c)
    {m : Nat → M} {Q : Nat → Prop} (steps : ∀ k, lt (m (k + 1)) (m k) ∨ m (k + 1) = m k)
    (again : ∀ k, ∃ j, k ≤ j ∧ (lt (m (j + 1)) (m j) ∨ Q j)) (k : Nat) : ∃ j, k ≤ j ∧ Q j := by
  have never : ∀ k d, lt (m (k + d)) (m k) ∨ m (k + d) = m k := by
    intro k d
    induction d with
    | zero => exact .inr rfl
    | succ d ih =>
      rw [← Nat.add_assoc]
      rcases steps (k + d) with h | h <;> rcases ih with i | i
      · exact .inl (trans h i)
      · exact .inl (i ▸ h)
      · exact .inl (h ▸ i)
      · exact .inr (h.trans i)
  generalize hx : m k = x
  induction x using WellFounded.induction wf generalizing k with
  | _ x ih =>
    obtain ⟨j, hj, h | h⟩ := again k
    · have hd := never k (j - k)
      rw [Nat.add_sub_cancel' hj] at hd
      have hl : lt (m (j + 1)) x := by
        subst hx
        rcases hd with i | i
        · exact trans h i
        · exact i ▸ h
      obtain ⟨i, hi, q⟩ := ih _ hl (j + 1) rfl
      exact ⟨i, by omega, q⟩
    · exact ⟨j, hj, h⟩

abbrev Measure := Nat × Nat × Nat × Nat × Nat × Nat

/-- the first that differs decides -/
def Less (a b : Measure) : Prop :=
  a.1 < b.1 ∨ a.1 = b.1 ∧ (a.2.1 < b.2.1 ∨ a.2.1 = b.2.1 ∧ (a.2.2.1 < b.2.2.1 ∨ a.2.2.1 = b.2.2.1 ∧
    (a.2.2.2.1 < b.2.2.2.1 ∨ a.2.2.2.1 = b.2.2.2.1 ∧ (a.2.2.2.2.1 < b.2.2.2.2.1 ∨ a.2.2.2.2.1 = b.2.2.2.2.1 ∧
      a.2.2.2.2.2 < b.2.2.2.2.2))))

theorem Less.trans {a b c : Measure} (h : Less a b) (i : Less b c) : Less a c := by
  unfold Less at *; omega

theorem Less.wf : WellFounded Less := by
  refine Subrelation.wf (r := (inferInstance : WellFoundedRelation Measure).rel) ?_
    (inferInstance : WellFoundedRelation Measure).wf
  rintro ⟨a1, a2, a3, a4, a5, a6⟩ ⟨b1, b2, b3, b4, b5, b6⟩ h
  show Prod.Lex _ _ _ _
  simp only [Less] at h
  rcases h with h | ⟨rfl, h | ⟨rfl, h | ⟨rfl, h | ⟨rfl, h | ⟨rfl, h⟩⟩⟩⟩⟩
  · exact .left _ _ h
  · exact .right _ (.left _ _ h)
  · exact .right _ (.right _ (.left _ _ h))
  · exact .right _ (.right _ (.right _ (.left _ _ h)))
  · exact .right _ (.right _ (.right _ (.right _ (.left _ _ h))))
  · exact .right _ (.right _ (.right _ (.right _ (.right _ h))))

theorem level {S S' : Prop} [Decidable S] [Decidable S'] {P Q : Prop} (h : (S ∧ ¬ S') ∨ ((S' → S) ∧ P))
    (i : P → Q) :
    (if S' then 1 else 0) < (if S then 1 else 0) ∨ (if S' then 1 else 0) = (if S then 1 else 0) ∧ Q := by
  by_cases S <;> by_cases S' <;> simp_all

theorem pair_toNat {L : Type} [DecidableEq L] (f : L → Int) (a b : L) (ha : 0 ≤ f a) (hb : 0 ≤ f b) :
    ((pair (fun l => (f l).toNat) a b : Nat) : Int) = if a = b then f a else f a + f b := by
  unfold pair; dsimp only; split <;> omega

open Classical in
/-- From `K` on, every step that moves makes the measure less, of which two loads and the rest of the state are what
changes. So if for ever something moves or nothing is left to do, nothing is left to do one day. -/
theorem ends {L : Type} [DecidableEq L] {W : Nat → L → Int} {H : Nat → L → Prop} {S M D U : Nat → Prop} {g : Nat → Int}
    {moves still : Nat → Prop} {K : Nat}
    (few : ∀ k, ∃ xs : List L, xs.Nodup ∧ ∀ l, l ∉ xs → W k l = 0 ∧ ¬ H k l)
    (pos : ∀ k, (∀ l, 0 ≤ W k l) ∧ 0 ≤ g k)
    (two : ∀ k, K ≤ k → ∃ a b, ∀ l, l ≠ a → l ≠ b → W (k + 1) l = W k l)
    (hards : ∀ k, K ≤ k → ∀ l, H (k + 1) l → H k l)
    (same : ∀ k, K ≤ k → ¬ moves k → (∀ l, W (k + 1) l = W k l) ∧ (∀ l, H (k + 1) l ↔ H k l) ∧ (S (k + 1) ↔ S k) ∧
      (M (k + 1) ↔ M k) ∧ (D (k + 1) ↔ D k) ∧ (U (k + 1) ↔ U k) ∧ g (k + 1) = g k)
    (less : ∀ k, K ≤ k → moves k → ∀ a b, (∀ l, l ≠ a → l ≠ b → W (k + 1) l = W k l) →
      ((S k ∧ ¬ S (k + 1)) ∨ ((S (k + 1) → S k) ∧ ((M k ∧ ¬ M (k + 1)) ∨ ((M (k + 1) → M k) ∧
        ((∃ l, H k l ∧ ¬ H (k + 1) l) ∨
        ((D k ∧ ¬ D (k + 1)) ∨ ((D (k + 1) → D k) ∧ ((U k ∧ ¬ U (k + 1)) ∨ ((U (k + 1) → U k) ∧
          (if a = b then W (k + 1) a else W (k + 1) a + W (k + 1) b) + g (k + 1) <
            (if a = b then W k a else W k a + W k b) + g k))))))))))
    (again : ∀ k, K ≤ k → ∃ j, k ≤ j ∧ (moves j ∨ still j)) : ∃ j, K ≤ j ∧ still j := by
  let w (k : Nat) (l : L) : Nat := (W k l).toNat
  let h (k : Nat) (l : L) : Nat := if H k l then 1 else 0
  let μ (k : Nat) : Measure :=
    (if S k then 1 else 0, if M k then 1 else 0, total (h k), if D k then 1 else 0, if U k then 1 else 0,
      total (w k) + (g k).toNat)
  have fw : ∀ k, Few (w k) := fun k => by
    obtain ⟨xs, hn, hx⟩ := few k
    exact ⟨xs, hn, fun l hl => by simp [w, (hx l hl).1]⟩
  have fh : ∀ k, Few (h k) := fun k => by
    obtain ⟨xs, hn, hx⟩ := few k
    exact ⟨xs, hn, fun l hl => by simp [h, (hx l hl).2]⟩
  have stays : ∀ k, K ≤ k → ¬ moves k → μ (k + 1) = μ k := by
    intro k hK hk
    obtain ⟨h1, h2, h3, h4, h5, h6, h7⟩ := same k hK hk
    have e1 : w (k + 1) = w k := funext fun l => by simp [w, h1]
    have e2 : h (k + 1) = h k := funext fun l => by simp [h, h2]
    simp only [μ, e1, e2, h3, h4, h5, h6, h7]
  have drops : ∀ k, K ≤ k → moves k → Less (μ (k + 1)) (μ k) := by
    intro k hK hk
    obtain ⟨a, b, hab⟩ := two k hK
    have hl := less k hK hk a b hab
    obtain ⟨-, r1, r1', c1, t1, t1'⟩ := total_change (f' := w (k + 1)) a b (fw k)
      (fun l ha hb => by simp [w, hab l ha hb])
    have hle : ∀ l, h (k + 1) l ≤ h k l := fun l => by
      have := hards k hK l
      by_cases H (k + 1) l <;> simp_all [h]
    have hold : ∀ l, ∃ r r', r' ≤ r ∧ total (h k) = h k l + r ∧ total (h (k + 1)) = h (k + 1) l + r' := fun l => by
      obtain ⟨-, r, r', c, t, t'⟩ := total_change (f' := h (k + 1)) l l (fh k) (fun m _ _ => hle m)
      exact ⟨r, r', c, by simpa [pair] using t, by simpa [pair] using t'⟩
    obtain ⟨p, p1⟩ := pos k
    obtain ⟨q, q1⟩ := pos (k + 1)
    have i1 := pair_toNat (W k) a b (p a) (p b)
    have i1' := pair_toNat (W (k + 1)) a b (q a) (q b)
    rw [← i1, ← i1'] at hl
    show Less (_, _, _, _, _, _) (_, _, _, _, _, _)
    simp only [Less, t1, t1', w]
    refine level hl fun hl => ?_
    refine level hl fun hl => ?_
    rcases hl with ⟨l, h1, h2⟩ | hl
    · obtain ⟨r, r', c, t, t'⟩ := hold l
      have e : h k l = 1 := by simp [h, h1]
      have e' : h (k + 1) l = 0 := by simp [h, h2]
      exact .inl (by omega)
    · obtain ⟨r, r', c, t, t'⟩ := hold a
      have := hle a
      rcases Nat.lt_or_eq_of_le (show total (h (k + 1)) ≤ total (h k) by omega) with e | e
      · exact .inl e
      refine .inr ⟨e, ?_⟩
      refine level hl fun hl => ?_
      refine level hl fun hl => ?_
      omega
  obtain ⟨j, -, hj⟩ := comes_to (m := fun k => μ (K + k)) (Q := fun k => still (K + k)) Less.wf Less.trans
    (fun k => by
      by_cases hk : moves (K + k)
      · exact .inl (drops (K + k) (Nat.le_add_right K k) hk)
      · exact .inr (stays (K + k) (Nat.le_add_right K k) hk))
    (fun k => by
      obtain ⟨j, hj, h⟩ := again (K + k) (by omega)
      refine ⟨j - K, by omega, ?_⟩
      have e : K + (j - K) = j := by omega
      rcases h with h | h
      · refine .inl ?_
        show Less (μ (K + (j - K + 1))) (μ (K + (j - K)))
        rw [← Nat.add_assoc, e]
        exact drops j (by omega) h
      · exact .inr (by rw [e]; exact h)) 0
  exact ⟨K + j, by omega, hj⟩

/-- Each step takes at most two places more, so at any time only finitely many are taken. -/
theorem finitely {L : Type} {free : Nat → L → Prop} (start : ∀ l, free 0 l)
    (step : ∀ k, ∃ a b, ∀ l, l ≠ a → l ≠ b → free k l → free (k + 1) l) (k : Nat) :
    ∃ xs : List L, xs.Nodup ∧ ∀ l, l ∉ xs → free k l := by
  classical
  suffices h : ∃ xs : List L, ∀ l, l ∉ xs → free k l by
    obtain ⟨xs, hx⟩ := h
    have once : ∀ xs : List L, ∃ ys : List L, ys.Nodup ∧ ∀ l, l ∈ xs → l ∈ ys := by
      intro xs
      induction xs with
      | nil => exact ⟨[], .nil, by simp⟩
      | cons x xs ih =>
        obtain ⟨ys, hn, hy⟩ := ih
        by_cases hm : x ∈ ys
        · exact ⟨ys, hn, by simp_all⟩
        · exact ⟨x :: ys, by simp_all, by simp_all⟩
    obtain ⟨ys, hn, hy⟩ := once xs
    exact ⟨ys, hn, fun l hl => hx l fun hm => hl (hy l hm)⟩
  induction k with
  | zero => exact ⟨[], fun l _ => start l⟩
  | succ k ih =>
    obtain ⟨xs, hx⟩ := ih
    obtain ⟨a, b, h⟩ := step k
    refine ⟨a :: b :: xs, fun l hl => ?_⟩
    simp only [List.mem_cons, not_or] at hl
    exact h l hl.1 hl.2.1 (hx l hl.2.2)

/-- What `Settles.lean` takes for granted of the names of the loads. Numbers have it. -/
theorem room (taken : List Nat) : ∃ n, n ∉ taken ∧ ∀ m, m ∉ taken → n ≤ m := by
  have bound : ∃ b, ∀ n ∈ taken, n < b := by
    induction taken with
    | nil => exact ⟨0, by simp⟩
    | cons x xs ih =>
      obtain ⟨b, h⟩ := ih
      refine ⟨x + 1 + b, fun n hn => ?_⟩
      rcases List.mem_cons.mp hn with rfl | hn
      · omega
      · have := h n hn
        omega
  obtain ⟨n, hn⟩ : ∃ n, n ∉ taken := bound.imp fun b h hb => Nat.lt_irrefl b (h b hb)
  induction n using Nat.strongRecOn with
  | ind n ih =>
    by_cases h : ∃ m, m < n ∧ m ∉ taken
    · obtain ⟨m, l, hm⟩ := h
      exact ih m l hm
    · exact ⟨n, hn, fun m hm => Nat.le_of_not_lt fun l => h ⟨m, l, hm⟩⟩

end Descent
