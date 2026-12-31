// SPDX-License-Identifier: AGPL-3.0-or-later
// The gateway's rule for who may do what in a channel, and its proof. proof.py puts the gateway's own code where a line says `//=`.
use core::cmp::Ordering;
use core::iter::Peekable;
use core::slice::Iter;
use std::collections::{BTreeMap, BTreeSet};
use vstd::std_specs::btree::*;
use vstd::prelude::*;
use vstd::std_specs::{cmp::PartialEqSpec, slice::*};

verus! {

broadcast use {vstd::map_lib::lemma_submap_of_trans, vstd::seq::Seq::lemma_filter_index, vstd::std_specs::btree::lemma_btree_set_insert_ensures_if_obeys_cmp_concrete_eq};

type Permissions = u64;
/// Sets of flags and small numbers are plain numbers here; these are the methods the gateway calls on them.
trait Flags: Sized { spec fn holds(self, x: Self) -> bool; fn contains(self, x: Self) -> (r: bool) ensures r == self.holds(x); }
impl Flags for u64 { spec fn holds(self, x: u64) -> bool { self & x == x } fn contains(self, x: u64) -> (r: bool) { self & x == x } }
impl Flags for u8 { spec fn holds(self, x: u8) -> bool { self & x == x } fn contains(self, x: u8) -> (r: bool) { self & x == x } }
trait Dense: Sized {
    spec fn place(self) -> int;
    fn index(self) -> (r: usize) ensures r == self.place();
    fn from_index(i: usize) -> (r: Option<Self>) ensures match r { Some(x) => x.place() == i, None => i > u32::MAX };
}
impl Dense for u32 {
    spec fn place(self) -> int { self as int }
    fn index(self) -> (r: usize) { self as usize }
    fn from_index(i: usize) -> (r: Option<u32>) { if i <= u32::MAX as usize { Some(i as u32) } else { None } }
}
type RoleIdx = u32;
type RoleSetId = u32;
type RoleId = u64;
type UserId = u64;
type GuildId = u64;
type MemberFlags = u8;
//= flags.rs: ADMINISTRATOR Permissions
//= flags.rs: QUARANTINED MemberFlags
//= flags.rs: VIEW_CHANNEL Permissions
//= flags.rs: VIEW_CHANNEL_MEMBERS Permissions
//= flags.rs: READ_MESSAGE_HISTORY Permissions

// ================================================================ 1. What is taken for granted

/// What is still to come from an iterator, and that it keeps to the rules of iterators. (Verus' own words for it. Its trait isn't
/// brought in by name, as it has a `peek` too, which would hide the real one.)
#[verifier::prophetic]
pub open spec fn left<I: Iterator>(it: I) -> Seq<I::Item> { vstd::std_specs::iter::IteratorSpec::remaining(&it) }
pub open spec fn lawful<I: Iterator>(it: I) -> bool { vstd::std_specs::iter::IteratorSpec::obeys_prophetic_iter_laws(&it) }

#[verifier::external_type_specification]
#[verifier::external_body]
#[verifier::reject_recursive_types(I)]
pub struct ExPeekable<I: Iterator>(Peekable<I>);

/// `it.peekable()`: the same elements are to come.
#[verifier::external_body]
fn peekable<'a, T>(it: Iter<'a, T>) -> (r: Peekable<Iter<'a, T>>)
    ensures lawful(r), left(r) == left(it),
{ it.peekable() }

/// `peek` shows the first of them and takes none.
pub assume_specification<I: Iterator>[ Peekable::<I>::peek ](p: &mut Peekable<I>) -> (r: Option<&I::Item>)
    ensures
        lawful(*final(p)) == lawful(*old(p)),
        left(*final(p)) == left(*old(p)),
        lawful(*old(p)) ==> match r {
            Some(x) => left(*old(p)).len() > 0 && *x == left(*old(p))[0],
            None => left(*old(p)).len() == 0,
        },
;

trait Key: Ord + Copy { spec fn rank(self) -> int; }
impl Key for u32 { spec fn rank(self) -> int { self as int } }
impl Key for u64 { spec fn rank(self) -> int { self as int } }

/// `s.binary_search_by_key(k, |(a, _)| *a)`: in a list that rises it finds the place of `k`, or the place where it belongs.
#[verifier::external_body]
fn search<K: Key, V>(s: &[(K, V)], k: &K) -> (r: Result<usize, usize>)
    requires forall|a: int, b: int| 0 <= a < b < s@.len() ==> (#[trigger] s@[a]).0.rank() < (#[trigger] s@[b]).0.rank(),
    ensures match r {
        Ok(i) => i < s@.len() && s@[i as int].0 == *k,
        Err(i) => i <= s@.len() && (forall|a: int| 0 <= a < i ==> (#[trigger] s@[a]).0.rank() < k.rank()) && (forall|b: int| i <= b < s@.len() ==> k.rank() < (#[trigger] s@[b]).0.rank()),
    },
{ s.binary_search_by_key(k, |(a, _)| *a) }

/// `s.binary_search(k)`: in a list that rises it finds `k` if it is there.
#[verifier::external_body]
fn find_in(s: &[u32], k: &u32) -> (r: Result<usize, usize>) requires rising(s@), ensures r is Ok == s@.contains(*k), { s.binary_search(k) }

pub assume_specification<T, U, F: FnOnce(T) -> U>[ Option::<T>::map_or ](o: Option<T>, default: U, f: F) -> (r: U)
    requires o is Some ==> f.requires((o->0,)),
    ensures match o { Some(x) => f.ensures((x,), r), None => r == default },
;

pub assume_specification<T, F: FnOnce(T) -> bool>[ Option::<T>::is_some_and ](o: Option<T>, f: F) -> (r: bool)
    requires o is Some ==> f.requires((o->0,)),
    ensures match o { Some(x) => f.ensures((x,), r), None => !r },
;

pub assume_specification[ usize::div_ceil ](a: usize, b: usize) -> (r: usize)
    requires b > 0,
    ensures r == (a + b - 1) / (b as int),
;

pub assume_specification[ usize::div_euclid ](a: usize, b: usize) -> (r: usize) requires b > 0, ensures r == a / b, ;
pub assume_specification[ usize::rem_euclid ](a: usize, b: usize) -> (r: usize) requires b > 0, ensures r == a % b, ;

/// `SmallVec::from_slice(s)`
#[verifier::external_body]
fn copy_of(s: &[u32]) -> (r: Vec<u32>) ensures r@ == s@, { s.to_vec() }

/// `v.dedup()`, for things where alike means the same: of neighbours that are the same it keeps one, and nothing else changes.
pub assume_specification<T: PartialEq, A: core::alloc::Allocator>[ Vec::<T, A>::dedup ](v: &mut Vec<T, A>)
    ensures
        <T as PartialEqSpec>::obeys_eq_spec() && (forall|a: T, b: T| #[trigger] PartialEqSpec::eq_spec(&a, &b) == (a == b)) ==> final(v)@ == without_repeats(old(v)@),
;
pub open spec fn without_repeats<T>(s: Seq<T>) -> Seq<T>
    decreases s.len(),
{
    if s.len() < 2 { s } else if s[s.len() - 1] == s[s.len() - 2] { without_repeats(s.drop_last()) } else { without_repeats(s.drop_last()).push(s.last()) }
}

/// The hash table (`hashbrown`), as far as it is used here. Assumed of it: `find` gives an entry for which `eq` says yes, and `None` only
/// if there is no such entry under this hash. It may ask for the hash of any entry again, and has to get the same answer.
#[verifier::external_body]
#[verifier::reject_recursive_types(T)]
struct HashTable<T> { t: core::marker::PhantomData<T> }
impl<T> HashTable<T> {
    uninterp spec fn has(self, hash: u64, x: T) -> bool;
    #[verifier::external_body]
    fn new() -> (r: HashTable<T>) ensures forall|h: u64, x: T| !r.has(h, x), { unimplemented!() }
    #[verifier::external_body]
    fn find<F: Fn(&T) -> bool>(&self, hash: u64, eq: F) -> (r: Option<&T>)
        requires forall|x: &T| eq.requires((x,)),
        ensures match r { Some(x) => eq.ensures((x,), true), None => forall|x: T| #[trigger] self.has(hash, x) ==> eq.ensures((&x,), false) },
    { unimplemented!() }
    #[verifier::external_body]
    fn insert_unique<F: Fn(&T) -> u64>(&mut self, hash: u64, x: T, hasher: F)
        requires
            forall|y: &T| hasher.requires((y,)), forall|g: u64| hasher.ensures((&x,), g) ==> g == hash,
            forall|h: u64, y: T, g: u64| #[trigger] old(self).has(h, y) && #[trigger] hasher.ensures((&y,), g) ==> g == h,
        ensures forall|h: u64, y: T| #[trigger] final(self).has(h, y) == (old(self).has(h, y) || h == hash && y == x),
    { unimplemented!() }
}
/// `Seeded`: the same table gives the same content the same hash.
#[verifier::external_body]
struct Seeded { s: () }
trait Hashed { spec fn content(&self) -> Seq<int>; }
impl Hashed for u64 { spec fn content(&self) -> Seq<int> { seq![*self as int] } }
impl Hashed for [u32] { spec fn content(&self) -> Seq<int> { self@.map_values(|x: u32| x as int) } }
uninterp spec fn hash_of(s: Seeded, content: Seq<int>) -> u64;
impl Seeded {
    #[verifier::external_body]
    fn default() -> Seeded { unimplemented!() }
    #[verifier::external_body]
    fn hash<T: Hashed + ?Sized>(&self, x: &T) -> (r: u64) ensures r == hash_of(*self, x.content()) { unimplemented!() }
}

/// `plan.changed_roles.iter().copied().collect()`: what is in a set, from the smallest on.
#[verifier::external_body]
fn listed(s: &BTreeSet<u32>) -> (r: Vec<u32>) ensures rising(r@), r@.to_set() == s@, { s.iter().copied().collect() }
fn extend(v: &mut Vec<u32>, more: Vec<u32>) ensures final(v)@ == old(v)@ + more@, { let mut more = more; v.append(&mut more); }

/// An iterator that gives everything that is in a list, each with its number. ("Produces" is Verus' word for: it does get that far.)
#[verifier::prophetic]
pub open spec fn all_in_turn<'a, T: 'a, I: Iterator<Item = (u32, &'a T)>>(it: I, s: Seq<T>) -> bool {
    &&& lawful(it) && vstd::std_specs::iter::IteratorSpec::decrease(&it) is Some
    &&& left(it).len() == s.len() && vstd::std_specs::iter::IteratorSpec::produces(&it).len() == s.len()
    &&& forall|k: int| 0 <= k < s.len() && vstd::std_specs::iter::IteratorSpec::produces(&it)[k] ==> (#[trigger] left(it)[k]).0 == k && *left(it)[k].1 == s[k]
}
proof fn nothing_left_out<T>()
    ensures forall|s: Seq<T>, keep: spec_fn(int) -> bool| (forall|j: int| 0 <= j < s.len() ==> #[trigger] keep(j)) ==> #[trigger] s.filter_index(keep) == s,
{
    assert forall|s: Seq<T>, keep: spec_fn(int) -> bool| (forall|j: int| 0 <= j < s.len() ==> #[trigger] keep(j)) implies #[trigger] s.filter_index(keep) == s by { none_dropped(s, keep); }
}
/// Whatever is kept has a place in what is kept.
proof fn in_the_range<T>()
    ensures forall|s: Seq<T>, p: spec_fn(int) -> bool, q: spec_fn(int) -> bool, j: int| 0 <= j < s.len() && (forall|i: int| 0 <= i < s.len() ==> #[trigger] p(i) == q(i)) && p(j) ==> #[trigger] s.subrange(0, j).filter_index(q).len() < #[trigger] s.filter_index(p).len(),
{
    assert forall|s: Seq<T>, p: spec_fn(int) -> bool, q: spec_fn(int) -> bool, j: int| 0 <= j < s.len() && (forall|i: int| 0 <= i < s.len() ==> #[trigger] p(i) == q(i)) && p(j) implies #[trigger] s.subrange(0, j).filter_index(q).len() < #[trigger] s.filter_index(p).len() by { s.filter_index_ext(p, q); fewer_before(s, q, j); }
}
/// What a filter keeps comes out of it, if it gets to its end.
proof fn still_there<I: Iterator, F: FnMut(&I::Item) -> bool>(i: I, r: core::iter::Filter<I, F>, n: int)
    requires
        0 <= n < left(i).len(), vstd::std_specs::iter::filter_post(i, vstd::std_specs::iter::filter_fun(r), r), vstd::std_specs::iter::filter_keep(r)[n],
        forall|k: int| 0 <= k < left(r).len() ==> #[trigger] vstd::std_specs::iter::IteratorSpec::produces(&r)[k],
    ensures left(r).contains(left(i)[n]), vstd::std_specs::iter::IteratorSpec::produces(&i)[n],
{
    in_the_range::<I::Item>();
    let keep = vstd::std_specs::iter::filter_keep(r);
    let (p, q) = (|j: int| keep[j], |idx: int| keep[idx]);
    assert(left(i).filter_index(p).contains(left(i)[n]));
    assert(left(i).subrange(0, n).filter_index(q).len() < left(i).filter_index(p).len());
}
proof fn fewer_before<T>(s: Seq<T>, p: spec_fn(int) -> bool, j: int)
    requires 0 <= j < s.len(), p(j),
    ensures s.subrange(0, j).filter_index(p).len() < s.filter_index(p).len(),
    decreases s.len(),
{
    reveal(Seq::filter_index);
    let t = s.drop_last();
    if j < t.len() { fewer_before(t, p, j); assert(t.subrange(0, j) =~= s.subrange(0, j)); } else { assert(s.subrange(0, j) =~= t); }
}
proof fn none_dropped<T>(s: Seq<T>, keep: spec_fn(int) -> bool)
    requires forall|j: int| 0 <= j < s.len() ==> #[trigger] keep(j),
    ensures s.filter_index(keep) == s,
    decreases s.len(),
{ reveal(Seq::filter_index); if s.len() > 0 { none_dropped(s.drop_last(), keep); assert(s.drop_last().push(s.last()) =~= s); } }

// ================================================================ The table that gives every role its number

#[derive(Clone, Copy)]
//= roles.rs: pub enum RankPos {
#[derive(Clone, Copy)]
//= roles.rs: pub enum Hoist {
#[derive(Clone, Copy)]
//= roles.rs: pub struct RoleSpec {
//= roles.rs: pub struct Role {
//= roles.rs: pub struct RoleTable {

/// The role at place `n` has the number `n`.
spec fn numbers_of(roles: Seq<Role>) -> Map<RoleId, RoleIdx>
    decreases roles.len(),
{ if roles.len() == 0 { Map::empty() } else { numbers_of(roles.drop_last()).insert(roles.last().id, (roles.len() - 1) as RoleIdx) } }
spec fn differ(roles: Seq<Role>) -> bool { forall|a: int, b: int| 0 <= a < b < roles.len() ==> (#[trigger] roles[a]).id != (#[trigger] roles[b]).id }

impl RoleTable {
    spec fn numbers(self) -> Map<RoleId, RoleIdx> { numbers_of(self.roles@) }
    /// What the role with this number allows in the whole guild. (Nothing, if there is no such role.)
    spec fn allows(self, idx: RoleIdx) -> Permissions { if idx < self.roles@.len() { self.roles@[idx as int].permissions } else { 0 } }
    /// No role is there twice, and the hash table knows them all.
    spec fn fine(self) -> bool {
        &&& differ(self.roles@) && self.roles@.len() <= u32::MAX + 1
        &&& forall|n: int| 0 <= n < self.roles@.len() ==> self.index.has(hash_of(self.seeded, (#[trigger] self.roles@[n]).id.content()), n as RoleIdx)
        &&& forall|h: u64, x: RoleIdx| #[trigger] self.index.has(h, x) ==> x < self.roles@.len() && h == hash_of(self.seeded, self.roles@[x as int].id.content())
    }
}
proof fn numbered(roles: Seq<Role>)
    requires differ(roles), roles.len() <= u32::MAX + 1,
    ensures
        forall|n: int| 0 <= n < roles.len() ==> numbers_of(roles).dom().contains((#[trigger] roles[n]).id) && numbers_of(roles)[roles[n].id] == n,
        forall|id: RoleId| #[trigger] numbers_of(roles).dom().contains(id) ==> numbers_of(roles)[id] < roles.len() && roles[numbers_of(roles)[id] as int].id == id,
    decreases roles.len(),
{
    if roles.len() > 0 {
        let t = roles.drop_last();
        assert forall|a: int, b: int| 0 <= a < b < t.len() implies (#[trigger] t[a]).id != (#[trigger] t[b]).id by { assert(t[a] == roles[a] && t[b] == roles[b]); }
        numbered(t);
        assert forall|n: int| 0 <= n < roles.len() implies numbers_of(roles).dom().contains((#[trigger] roles[n]).id) && numbers_of(roles)[roles[n].id] == n by { if n < t.len() { assert(t[n] == roles[n]); } }
        assert forall|id: RoleId| #[trigger] numbers_of(roles).dom().contains(id) implies numbers_of(roles)[id] < roles.len() && roles[numbers_of(roles)[id] as int].id == id by {
            if id != roles.last().id { assert(numbers_of(t).dom().contains(id)); assert(t[numbers_of(t)[id] as int] == roles[numbers_of(t)[id] as int]); }
        }
    }
}
/// Every role may do in one what it may do in the other.
spec fn same_rights(a: RoleTable, b: RoleTable) -> bool { forall|x: RoleIdx| #[trigger] a.allows(x) == b.allows(x) }
proof fn same_ids(a: Seq<Role>, b: Seq<Role>)
    requires a.len() == b.len(), forall|k: int| 0 <= k < a.len() ==> (#[trigger] a[k]).id == b[k].id,
    ensures numbers_of(a) == numbers_of(b),
    decreases a.len(),
{ if a.len() > 0 { same_ids(a.drop_last(), b.drop_last()); } }

/// What a list of roles says that a role may do. (If it is there twice, the last one counts; if it isn't there, nothing.)
spec fn said(specs: Seq<RoleSpec>, n: int, id: RoleId) -> Permissions
    decreases n,
{ if n <= 0 { 0 } else if specs[n - 1].id == id { specs[n - 1].permissions } else { said(specs, n - 1, id) } }
spec fn named(specs: Seq<RoleSpec>, n: int, id: RoleId) -> bool { exists|k: int| 0 <= k < n && (#[trigger] specs[k]).id == id }
spec fn as_said(roles: Seq<Role>, specs: Seq<RoleSpec>) -> bool { forall|k: int| 0 <= k < roles.len() ==> (#[trigger] roles[k]).permissions == said(specs, specs.len() as int, roles[k].id) }
spec fn said_so_far(roles: Seq<Role>, specs: Seq<RoleSpec>, n: int) -> bool {
    forall|k: int| 0 <= k < roles.len() ==> (#[trigger] roles[k]).present == named(specs, n, roles[k].id) && (roles[k].present ==> roles[k].permissions == said(specs, n, roles[k].id))
}
spec fn all_known(t: RoleTable, specs: Seq<RoleSpec>, n: int) -> bool { forall|k: int| 0 <= k < n ==> t.numbers().dom().contains((#[trigger] specs[k]).id) }
proof fn not_named(specs: Seq<RoleSpec>, n: int, id: RoleId)
    requires !named(specs, n, id), n <= specs.len(),
    ensures said(specs, n, id) == 0,
    decreases n,
{ if n > 0 { assert(specs[n - 1].id != id); assert(!named(specs, n - 1, id)); not_named(specs, n - 1, id); } }
/// One more of them has been written into the table, at `idx`.
proof fn one_more_said(a: RoleTable, b: RoleTable, specs: Seq<RoleSpec>, n: int, idx: RoleIdx)
    requires
        0 <= n < specs.len(), a.fine(), said_so_far(a.roles@, specs, n), all_known(a, specs, n), a.numbers().submap_of(b.numbers()), differ(b.roles@), idx < b.roles@.len(),
        a.roles@.len() <= b.roles@.len(), b.roles@[idx as int].id == specs[n].id, b.roles@[idx as int].present, b.roles@[idx as int].permissions == specs[n].permissions,
        forall|k: int| 0 <= k < a.roles@.len() && k != idx ==> #[trigger] b.roles@[k] == a.roles@[k], b.roles@.len() > a.roles@.len() ==> b.roles@.len() == a.roles@.len() + 1 && idx == a.roles@.len(), b.numbers().dom().contains(specs[n].id),
    ensures said_so_far(b.roles@, specs, n + 1), all_known(b, specs, n + 1),
{
    assert forall|k: int| 0 <= k < b.roles@.len() implies (#[trigger] b.roles@[k]).present == named(specs, n + 1, b.roles@[k].id) && (b.roles@[k].present ==> b.roles@[k].permissions == said(specs, n + 1, b.roles@[k].id)) by {
        let id = b.roles@[k].id;
        if k != idx {
            assert(b.roles@[k] == a.roles@[k]); assert(specs[n].id != id);
            assert(named(specs, n + 1, id) == named(specs, n, id)) by { if named(specs, n + 1, id) { let j = choose|j: int| 0 <= j < n + 1 && (#[trigger] specs[j]).id == id; assert(j != n); } else if named(specs, n, id) { let j = choose|j: int| 0 <= j < n && (#[trigger] specs[j]).id == id; assert(specs[j].id == id); } }
        } else { assert(specs[n].id == id); }
    }
}
proof fn all_said(a: Seq<Role>, b: Seq<Role>, specs: Seq<RoleSpec>)
    requires a.len() == b.len(), said_so_far(a, specs, specs.len() as int), forall|k: int| 0 <= k < a.len() ==> (#[trigger] b[k]).id == a[k].id && b[k].permissions == (if a[k].present { a[k].permissions } else { 0 }),
    ensures as_said(b, specs),
{
    assert forall|k: int| 0 <= k < b.len() implies (#[trigger] b[k]).permissions == said(specs, specs.len() as int, b[k].id) by { assert(a[k].present == named(specs, specs.len() as int, a[k].id)); if !a[k].present { not_named(specs, specs.len() as int, a[k].id); } }
}

/// No two roles have the same number.
proof fn numbers_differ(t: RoleTable, x: RoleId, y: RoleId)
    requires t.fine(), t.numbers().dom().contains(x), t.numbers().dom().contains(y), t.numbers()[x] == t.numbers()[y],
    ensures x == y,
{ numbered(t.roles@); }

impl Role {
    //= roles.rs: fn ghost(
    //= roles.rs: impl Role { >> pub fn permissions(
}
impl RoleTable {
    //= roles.rs: impl RoleTable { >> pub fn len(
    //= roles.rs: impl RoleTable { >> pub fn new(
    //= roles.rs: impl RoleTable { >> pub fn get(
    //= roles.rs: impl RoleTable { >> pub fn resolve(
    //= roles.rs: impl RoleTable { >> pub fn permissions(
    //= roles.rs: impl RoleTable { >> pub fn everyone_permissions(
    //= roles.rs: impl RoleTable { >> pub(crate) fn intern(
    //= roles.rs: impl RoleTable { >> pub fn iter(
    //= roles.rs: impl RoleTable { >> pub(crate) fn replace(
}
/// The order in which roles are shown has no part in any answer, so nothing is said of it.
#[verifier::external_body]
fn any_order() -> Vec<RoleIdx> { unimplemented!() }
/// Another `Arc` of the same table: `replace` works on a copy of its own (`Arc::make_mut`), and this one stays as it is.
#[verifier::external_body]
fn as_it_is(t: &RoleTable) -> (r: RoleTable) ensures r == *t, { unimplemented!() }
#[verifier::external_body]
fn looks_alike(a: &RoleTable, b: &RoleTable) -> bool { unimplemented!() }

// ================================================================ 2. The rule, to be read

#[derive(Clone, Copy)]
//= stage.rs: pub struct Grant {
#[derive(Clone, Copy)]
//= stage.rs: pub struct Stage {
#[derive(Clone, Copy)]
//= rolesets.rs: pub enum Base {
#[derive(Clone, Copy)]
//= channels.rs: pub enum OverwriteTarget {
#[derive(Clone, Copy)]
//= channels.rs: pub struct OverwriteSpec {
//= channels.rs: pub struct Rules {
//= rolesets.rs: pub struct RoleSet {
//= rolesets.rs: pub struct RoleSets {
impl RoleSets {
    /// The first set is the empty one, and what the hash table knows is there.
    spec fn fine(self) -> bool {
        &&& 1 <= self.sets@.len() <= u32::MAX + 1 && self.sets@[0].roles@.len() == 0
        &&& forall|h: u64, x: RoleSetId| #[trigger] self.lookup.has(h, x) ==> x < self.sets@.len() && h == hash_of(self.seeded, self.sets@[x as int].roles@.map_values(|x: RoleIdx| x as int))
    }
}
#[derive(Clone, Copy)]
//= members.rs: pub struct MemberEntry {
#[derive(Clone, Copy)]
//= eval.rs: pub(crate) enum Who<'a> {
struct Channel { rules: Rules }

spec fn nothing() -> Grant { Grant { allow: 0, deny: 0 } }

/// First take away what is denied, then give what is allowed.
spec fn applied(allow: Permissions, deny: Permissions, to: Permissions) -> Permissions { (to & !deny) | allow }

/// Two rules taken together: what one of them allows is allowed.
spec fn both(a: Grant, b: Grant) -> Grant { Grant { allow: a.allow | b.allow, deny: a.deny | b.deny } }

/// The rules from place `i` on that are about one of my roles, taken together.
spec fn mine(grants: Seq<(u32, Grant)>, set: Seq<u32>, i: int) -> Grant
    decreases grants.len() - i,
{
    if i >= grants.len() || i < 0 { Grant { allow: 0, deny: 0 } }
    else if set.contains(grants[i].0) { both(grants[i].1, mine(grants, set, i + 1)) }
    else { mine(grants, set, i + 1) }
}

/// First the rule for everyone, then those of the member's roles together, then the member's own. An administrator may do everything.
spec fn channel(base: Base, held: Seq<RoleIdx>, everyone: Stage, rules: Seq<(RoleIdx, Grant)>, member: Stage) -> Permissions {
    match base {
        Base::All => u64::MAX,
        Base::Bits(bits) => {
            let roles = mine(rules, held, 0);
            applied(member.allow, member.deny, applied(roles.allow, roles.deny, applied(everyone.allow, everyone.deny, bits)))
        },
    }
}


/// One rule after the other: the later one wins.
spec fn then(a: Stage, b: Stage) -> Stage { Stage { allow: (a.allow & !b.deny) | b.allow, deny: a.deny | b.deny } }
spec fn stage_of(o: OverwriteSpec) -> Stage { Stage { allow: o.allow, deny: o.deny } }
spec fn grant_from(o: OverwriteSpec) -> Grant { Grant { allow: o.allow, deny: o.deny } }

/// The first `n` rules of a channel that are for `who`, one after the other.
spec fn for_target(list: Seq<OverwriteSpec>, n: int, who: OverwriteTarget) -> Stage
    decreases n,
{
    if n <= 0 { Stage { allow: 0, deny: 0 } }
    else if list[n - 1].target == who { then(for_target(list, n - 1, who), stage_of(list[n - 1])) }
    else { for_target(list, n - 1, who) }
}

/// Rule `k` is for a role whose number is in `held`.
spec fn for_my_role(list: Seq<OverwriteSpec>, numbers: Map<RoleId, RoleIdx>, held: Seq<RoleIdx>, k: int) -> bool {
    list[k].target matches OverwriteTarget::Role(id) && numbers.dom().contains(id) && held.contains(numbers[id])
}
/// The first `n` rules that are for one of my roles, taken together.
spec fn for_my_roles(list: Seq<OverwriteSpec>, n: int, numbers: Map<RoleId, RoleIdx>, held: Seq<RoleIdx>) -> Grant
    decreases n,
{
    if n <= 0 { nothing() }
    else if for_my_role(list, numbers, held, n - 1) { both(for_my_roles(list, n - 1, numbers, held), grant_from(list[n - 1])) }
    else { for_my_roles(list, n - 1, numbers, held) }
}

/// What a finished list says of one member.
spec fn own(members: Seq<(UserId, Stage)>, user: UserId) -> Stage {
    if exists|i: int| 0 <= i < members.len() && (#[trigger] members[i]).0 == user { members[choose|i: int| 0 <= i < members.len() && (#[trigger] members[i]).0 == user].1 }
    else { Stage { allow: 0, deny: 0 } }
}
spec fn base_for(p: Permissions) -> Base { if p & ADMINISTRATOR == ADMINISTRATOR { Base::All } else { Base::Bits(p) } }

/// What everyone and these roles may do in the guild, together.
spec fn together(t: RoleTable, held: Seq<RoleIdx>) -> Permissions
    decreases held.len(),
{
    if held.len() == 0 { t.allows(0) } else { together(t, held.drop_last()) | t.allows(held.last()) }
}

/// The set still says what its roles may do in the whole guild.
spec fn up_to_date(t: RoleTable, set: RoleSet) -> bool { set.base == base_for(together(t, set.roles@)) }
spec fn touches(held: Seq<RoleIdx>, roles: Set<RoleIdx>) -> bool { exists|x: RoleIdx| #[trigger] held.contains(x) && roles.contains(x) }
spec fn same_roles(a: Seq<RoleSet>, b: Seq<RoleSet>) -> bool { a.len() == b.len() && forall|n: int| 0 <= n < a.len() ==> (#[trigger] b[n]).roles == a[n].roles }

/// Who somebody is in this guild: the owner, a stranger, somebody kept out, or a member with roles.
spec fn is_who(w: Who, owner: Option<UserId>, sets: Seq<RoleSet>, user: UserId, entry: Option<&MemberEntry>) -> bool {
    if owner == Some(user) { w == (Who::Owner { member: entry is Some }) }
    else {
        match entry {
            None => w is Stranger,
            Some(e) => if e.flags & QUARANTINED == QUARANTINED || e.roleset >= sets.len() { w is Quarantined }
                else { w is Member && w->base == sets[e.roleset as int].base && w->roles@ == sets[e.roleset as int].roles@ },
        }
    }
}
/// What somebody may do in a channel with these rules.
spec fn bits_for(w: Who, user: UserId, rules: Rules) -> Permissions {
    match w {
        Who::Owner { .. } => u64::MAX,
        Who::Member { base, roles, .. } => channel(base, roles@, rules.everyone, rules.roles@, own(rules.members@, user)),
        _ => 0,
    }
}

/// These two lists and this stage say the same as the first `n` rules, and both lists rise.
spec fn built(everyone: Stage, roles: Seq<(RoleIdx, Grant)>, members: Seq<(UserId, Stage)>, guild: GuildId, list: Seq<OverwriteSpec>, n: int, numbers: Map<RoleId, RoleIdx>) -> bool {
    &&& rules_rising(roles) && users_rising(members)
    &&& forall|k: int| 0 <= k < n ==> ((#[trigger] list[k]).target matches OverwriteTarget::Role(id) ==> numbers.dom().contains(id))
    &&& everyone == for_target(list, n, OverwriteTarget::Role(guild))
    &&& forall|held: Seq<RoleIdx>| #[trigger] mine(roles, held, 0) == for_my_roles(list, n, numbers, held)
    &&& forall|user: UserId| #[trigger] own(members, user) == for_target(list, n, OverwriteTarget::Member(user))
}
spec fn compiled(r: Rules, guild: GuildId, list: Seq<OverwriteSpec>, numbers: Map<RoleId, RoleIdx>) -> bool { built(r.everyone, r.roles@, r.members@, guild, list, list.len() as int, numbers) }

spec fn on(p: Permissions, i: u64) -> bool { p & (1u64 << i) != 0 }

/// The rule at `k` is about one of my roles.
spec fn about_me(rules: Seq<(RoleIdx, Grant)>, held: Seq<RoleIdx>, k: int) -> bool { 0 <= k < rules.len() && held.contains(rules[k].0) }

/// **What a member may do**, as the seven questions of the flowchart.
proof fn may_do(bits: Permissions, held: Seq<RoleIdx>, everyone: Stage, rules: Seq<(RoleIdx, Grant)>, member: Stage, i: u64)
    requires i < 64,
    ensures
        on(channel(Base::Bits(bits), held, everyone, rules, member), i) == (
            if on(member.allow, i) { true }
            else if on(member.deny, i) { false }
            else if exists|k: int| #[trigger] about_me(rules, held, k) && on(rules[k].1.allow, i) { true }
            else if exists|k: int| #[trigger] about_me(rules, held, k) && on(rules[k].1.deny, i) { false }
            else if on(everyone.allow, i) { true }
            else if on(everyone.deny, i) { false }
            else { on(bits, i) }
        ),
{
    let r = mine(rules, held, 0);
    found(rules, held, 0, i);
    one_bit(member.allow, member.deny, applied(r.allow, r.deny, applied(everyone.allow, everyone.deny, bits)), i);
    one_bit(r.allow, r.deny, applied(everyone.allow, everyone.deny, bits), i);
    one_bit(everyone.allow, everyone.deny, bits, i);
}

proof fn one_bit(allow: u64, deny: u64, to: u64, i: u64)
    requires i < 64,
    ensures on(applied(allow, deny, to), i) == (on(allow, i) || (!on(deny, i) && on(to, i))),
{
    assert(i < 64 ==> ((((to & !deny) | allow) & (1u64 << i) != 0) == ((allow & (1u64 << i) != 0) || (!(deny & (1u64 << i) != 0) && (to & (1u64 << i) != 0))))) by (bit_vector);
}

/// Taken together they allow what one of them allows, and deny what one of them denies.
proof fn found(rules: Seq<(RoleIdx, Grant)>, held: Seq<RoleIdx>, from: int, i: u64)
    requires 0 <= from <= rules.len(), i < 64,
    ensures
        on(mine(rules, held, from).allow, i) == exists|k: int| from <= k && #[trigger] about_me(rules, held, k) && on(rules[k].1.allow, i),
        on(mine(rules, held, from).deny, i) == exists|k: int| from <= k && #[trigger] about_me(rules, held, k) && on(rules[k].1.deny, i),
    decreases rules.len() - from,
{
    if from >= rules.len() {
        assert(i < 64 ==> 0u64 & (1u64 << i) == 0) by (bit_vector);
    } else {
        found(rules, held, from + 1, i);
        let (g, r) = (rules[from].1, mine(rules, held, from + 1));
        let (x, y) = (g.allow, r.allow);
        assert(i < 64 ==> (((x | y) & (1u64 << i) != 0) == ((x & (1u64 << i) != 0) || (y & (1u64 << i) != 0)))) by (bit_vector);
        let (x, y) = (g.deny, r.deny);
        assert(i < 64 ==> (((x | y) & (1u64 << i) != 0) == ((x & (1u64 << i) != 0) || (y & (1u64 << i) != 0)))) by (bit_vector);
        assert(about_me(rules, held, from) == held.contains(rules[from].0));
    }
}


// ================================================================ 3. What the proofs need


spec fn rising(s: Seq<u32>) -> bool { forall|a: int, b: int| 0 <= a < b < s.len() ==> s[a] < s[b] }
spec fn rules_rising(s: Seq<(u32, Grant)>) -> bool { forall|a: int, b: int| 0 <= a < b < s.len() ==> (#[trigger] s[a]).0 < (#[trigger] s[b]).0 }

proof fn both_assoc(a: Grant, b: Grant, c: Grant)
    ensures both(both(a, b), c) == both(a, both(b, c)),
{
    let (x, y, z) = (a.allow, b.allow, c.allow);
    assert((x | y) | z == x | (y | z)) by (bit_vector);
    let (x, y, z) = (a.deny, b.deny, c.deny);
    assert((x | y) | z == x | (y | z)) by (bit_vector);
}

proof fn both_none(a: Grant)
    ensures both(Grant { allow: 0, deny: 0 }, a) == a, both(a, Grant { allow: 0, deny: 0 }) == a,
{
    let (x, y) = (a.allow, a.deny);
    assert(0 | x == x && x | 0 == x && 0 | y == y && y | 0 == y) by (bit_vector);
}

/// At the end of either list no rule that is left is about me.
proof fn nothing_left(grants: Seq<(u32, Grant)>, set: Seq<u32>, i: int, j: int)
    requires
        0 <= i <= grants.len(), i >= grants.len() || j >= set.len(),
        forall|a: int, b: int| 0 <= a < j && i <= b < grants.len() ==> (#[trigger] set[a]) < (#[trigger] grants[b]).0,
    ensures mine(grants, set, i) == (Grant { allow: 0, deny: 0 }),
    decreases grants.len() - i,
{
    if i < grants.len() { nothing_left(grants, set, i + 1, j); }
}

spec fn users_rising(s: Seq<(UserId, Stage)>) -> bool { forall|a: int, b: int| 0 <= a < b < s.len() ==> (#[trigger] s[a]).0 < (#[trigger] s[b]).0 }

proof fn both_swap(a: Grant, b: Grant) ensures both(a, b) == both(b, a) {
    let (x, y) = (a.allow, b.allow); assert(x | y == y | x) by (bit_vector);
    let (x, y) = (a.deny, b.deny); assert(x | y == y | x) by (bit_vector);
}
spec fn if_mine(held: Seq<RoleIdx>, e: (RoleIdx, Grant)) -> Grant { if held.contains(e.0) { e.1 } else { nothing() } }

/// Everything after the new entry only moves by one place.
proof fn moved(s: Seq<(RoleIdx, Grant)>, held: Seq<RoleIdx>, i: int, e: (RoleIdx, Grant), k: int)
    requires 0 <= i <= k <= s.len(),
    ensures mine(s.insert(i, e), held, k + 1) == mine(s, held, k),
    decreases s.len() - k,
{
    if k < s.len() { moved(s, held, i, e, k + 1); assert(s.insert(i, e)[k + 1] == s[k]); }
}
/// A new entry counts once, wherever it stands.
proof fn inserted(s: Seq<(RoleIdx, Grant)>, held: Seq<RoleIdx>, i: int, e: (RoleIdx, Grant), k: int)
    requires 0 <= k <= i <= s.len(),
    ensures mine(s.insert(i, e), held, k) == both(mine(s, held, k), if_mine(held, e)),
    decreases i - k,
{
    let t = s.insert(i, e);
    both_none(mine(s, held, k));
    if k == i {
        moved(s, held, i, e, k); assert(t[k] == e); both_swap(e.1, mine(s, held, k));
    } else {
        inserted(s, held, i, e, k + 1); assert(t[k] == s[k]);
        both_assoc(s[k].1, mine(s, held, k + 1), if_mine(held, e));
    }
}
/// An entry that gets more counts for that much more.
proof fn grown(s: Seq<(RoleIdx, Grant)>, held: Seq<RoleIdx>, i: int, g: Grant, k: int)
    requires 0 <= k <= s.len(), 0 <= i < s.len(),
    ensures mine(s.update(i, (s[i].0, both(s[i].1, g))), held, k) == both(mine(s, held, k), if k <= i { if_mine(held, (s[i].0, g)) } else { nothing() }),
    decreases s.len() - k,
{
    let t = s.update(i, (s[i].0, both(s[i].1, g)));
    both_none(mine(s, held, k));
    if k < s.len() {
        grown(s, held, i, g, k + 1);
        let rest = mine(s, held, k + 1);
        both_none(rest);
        if k == i { both_assoc(s[k].1, g, rest); both_swap(g, rest); both_assoc(s[k].1, rest, g); }
        else { both_assoc(s[k].1, rest, if_mine(held, (s[i].0, g))); }
    }
}


/// The same table with more roles in it says the same of the rules so far.
proof fn same_later(list: Seq<OverwriteSpec>, n: int, a: Map<RoleId, RoleIdx>, b: Map<RoleId, RoleIdx>, held: Seq<RoleIdx>)
    requires 0 <= n <= list.len(), a.submap_of(b), forall|k: int| 0 <= k < n ==> ((#[trigger] list[k]).target matches OverwriteTarget::Role(id) ==> a.dom().contains(id)),
    ensures for_my_roles(list, n, a, held) == for_my_roles(list, n, b, held),
    decreases n,
{
    if n > 0 { same_later(list, n - 1, a, b, held); assert(list[n - 1].target matches OverwriteTarget::Role(id) ==> a.dom().contains(id)); }
}

/// Rules that were compiled earlier stay right while the table grows.
proof fn still_right(r: Rules, guild: GuildId, list: Seq<OverwriteSpec>, a: Map<RoleId, RoleIdx>, b: Map<RoleId, RoleIdx>)
    requires compiled(r, guild, list, a), a.submap_of(b),
    ensures compiled(r, guild, list, b),
{
    assert forall|held: Seq<RoleIdx>| #[trigger] mine(r.roles@, held, 0) == for_my_roles(list, list.len() as int, b, held) by { same_later(list, list.len() as int, a, b, held); }
}

/// One more rule for a role: the list has one more entry, or one entry has more in it.
proof fn role_added(guild: GuildId, list: Seq<OverwriteSpec>, k: int, before: Map<RoleId, RoleIdx>, now: Map<RoleId, RoleIdx>, was: (Stage, Seq<(RoleIdx, Grant)>, Seq<(UserId, Stage)>), everyone: Stage, roles: Seq<(RoleIdx, Grant)>, id: RoleId)
    requires
        0 <= k < list.len(), built(was.0, was.1, was.2, guild, list, k, before), before.submap_of(now), list[k].target == OverwriteTarget::Role(id), now.dom().contains(id),
        everyone == if id == guild { then(was.0, stage_of(list[k])) } else { was.0 },
        rules_rising(roles),
        (exists|i: int| 0 <= i < was.1.len() && (#[trigger] was.1[i]).0 == now[id] && roles == was.1.update(i, (now[id], both(was.1[i].1, grant_from(list[k])))))
            || (exists|i: int| 0 <= i <= was.1.len() && roles == #[trigger] was.1.insert(i, (now[id], grant_from(list[k])))),
    ensures built(everyone, roles, was.2, guild, list, k + 1, now),
{
    let (had, idx, g) = (was.1, now[id], grant_from(list[k]));
    assert forall|user: UserId| #[trigger] own(was.2, user) == for_target(list, k + 1, OverwriteTarget::Member(user)) by {}
    assert forall|held: Seq<RoleIdx>| #[trigger] mine(roles, held, 0) == for_my_roles(list, k + 1, now, held) by {
        assert(mine(had, held, 0) == for_my_roles(list, k, before, held));
        same_later(list, k, before, now, held);
        both_none(mine(had, held, 0));
        if exists|i: int| 0 <= i < had.len() && (#[trigger] had[i]).0 == idx && roles == had.update(i, (idx, both(had[i].1, g))) {
            grown(had, held, choose|i: int| 0 <= i < had.len() && (#[trigger] had[i]).0 == idx && roles == had.update(i, (idx, both(had[i].1, g))), g, 0);
        } else {
            inserted(had, held, choose|i: int| 0 <= i <= had.len() && roles == #[trigger] had.insert(i, (idx, g)), (idx, g), 0);
        }
    }
}

/// In a list that rises a member is found in one place only.
proof fn own_is(s: Seq<(UserId, Stage)>, i: int)
    requires users_rising(s), 0 <= i < s.len(),
    ensures own(s, s[i].0) == s[i].1,
{
    let j = choose|j: int| 0 <= j < s.len() && (#[trigger] s[j]).0 == s[i].0;
    assert(j == i) by { if j < i { assert(s[j].0 < s[i].0); } else if i < j { assert(s[i].0 < s[j].0); } }
}

/// One more rule for a member.
proof fn member_added(guild: GuildId, list: Seq<OverwriteSpec>, k: int, numbers: Map<RoleId, RoleIdx>, was: (Stage, Seq<(RoleIdx, Grant)>, Seq<(UserId, Stage)>), members: Seq<(UserId, Stage)>, user: UserId)
    requires
        0 <= k < list.len(), built(was.0, was.1, was.2, guild, list, k, numbers), list[k].target == OverwriteTarget::Member(user),
        users_rising(members),
        (exists|i: int| 0 <= i < was.2.len() && (#[trigger] was.2[i]).0 == user && members == was.2.update(i, (user, then(was.2[i].1, stage_of(list[k])))))
            || ((forall|i: int| 0 <= i < was.2.len() ==> (#[trigger] was.2[i]).0 != user) && exists|i: int| 0 <= i <= was.2.len() && members == #[trigger] was.2.insert(i, (user, stage_of(list[k])))),
    ensures built(was.0, was.1, members, guild, list, k + 1, numbers),
{
    let (had, stage) = (was.2, stage_of(list[k]));
    assert forall|held: Seq<RoleIdx>| #[trigger] mine(was.1, held, 0) == for_my_roles(list, k + 1, numbers, held) by {}
    assert forall|u: UserId| #[trigger] own(members, u) == for_target(list, k + 1, OverwriteTarget::Member(u)) by {
        assert(own(had, u) == for_target(list, k, OverwriteTarget::Member(u)));
        if exists|i: int| 0 <= i < had.len() && (#[trigger] had[i]).0 == user && members == had.update(i, (user, then(had[i].1, stage))) {
            let i = choose|i: int| 0 <= i < had.len() && (#[trigger] had[i]).0 == user && members == had.update(i, (user, then(had[i].1, stage)));
            own_is(had, i); own_is(members, i);
            if u != user {
                if exists|j: int| 0 <= j < had.len() && (#[trigger] had[j]).0 == u { let j = choose|j: int| 0 <= j < had.len() && (#[trigger] had[j]).0 == u; assert(members[j] == had[j]); own_is(had, j); own_is(members, j); }
                else { assert forall|j: int| 0 <= j < members.len() implies (#[trigger] members[j]).0 != u by { if j != i { assert(members[j] == had[j]); } } }
            }
        } else {
            let i = choose|i: int| 0 <= i <= had.len() && members == #[trigger] had.insert(i, (user, stage));
            assert(members[i] == (user, stage)); own_is(members, i);
            if u == user {
                let (a, d) = (stage.allow, stage.deny);
                assert((0u64 & !d) | a == a && 0u64 | d == d) by (bit_vector);
            } else if exists|j: int| 0 <= j < had.len() && (#[trigger] had[j]).0 == u {
                let j = choose|j: int| 0 <= j < had.len() && (#[trigger] had[j]).0 == u; let n = if j < i { j } else { j + 1 };
                assert(members[n] == had[j]); own_is(had, j); own_is(members, n);
            } else { assert forall|j: int| 0 <= j < members.len() implies (#[trigger] members[j]).0 != u by { if j < i { assert(members[j] == had[j]); } else if j > i { assert(members[j] == had[j - 1]); } } }
        }
    }
}

spec fn never_falls(s: Seq<RoleIdx>) -> bool { forall|a: int, b: int| 0 <= a < b < s.len() ==> (#[trigger] s[a]) <= (#[trigger] s[b]) }

/// Without its repeats, a list that never falls rises, and nothing is missing.
proof fn once_each(s: Seq<RoleIdx>)
    requires never_falls(s),
    ensures rising(without_repeats(s)), forall|x: RoleIdx| #[trigger] without_repeats(s).contains(x) == s.contains(x), s.len() > 0 ==> without_repeats(s).len() > 0 && without_repeats(s).last() == s.last(),
    decreases s.len(),
{
    if s.len() >= 2 {
        let t = s.drop_last();
        once_each(t);
        assert(t.last() == s[s.len() - 2]);
        let w = without_repeats(t);
        assert forall|x: RoleIdx| #[trigger] without_repeats(s).contains(x) == s.contains(x) by {
            assert(w.contains(x) == t.contains(x));
            if s.contains(x) { let i = choose|i: int| 0 <= i < s.len() && s[i] == x; if i < t.len() { assert(t[i] == x); } }
            if t.contains(x) { let i = choose|i: int| 0 <= i < t.len() && t[i] == x; assert(s[i] == x); }
            if s.last() != t.last() {
                assert(without_repeats(s) == w.push(s.last()));
                if w.contains(x) { let i = choose|i: int| 0 <= i < w.len() && w[i] == x; assert(w.push(s.last())[i] == x); }
                assert(w.push(s.last())[w.len() as int] == s.last());
            } else { assert(s[s.len() - 2] == s.last()); }
        }
        if s.last() != t.last() {
            assert(w.last() == t.last());
            assert forall|a: int, b: int| 0 <= a < b < w.push(s.last()).len() implies w.push(s.last())[a] < w.push(s.last())[b] by { if b == w.len() { assert(w[a] <= w.last()); } }
        }
    }
}
/// Sorting changes the order only.
proof fn same_elements(a: Seq<RoleIdx>, b: Seq<RoleIdx>)
    requires a.to_multiset() == b.to_multiset(), sorted_by_le(b, |x: RoleIdx, y: RoleIdx| cmp_le(x, y)),
    ensures forall|x: RoleIdx| #[trigger] b.contains(x) == a.contains(x), rising(without_repeats(b)), forall|x: RoleIdx| #[trigger] without_repeats(b).contains(x) == b.contains(x),
{
    a.to_multiset_ensures(); b.to_multiset_ensures();
    assert forall|x: RoleIdx| #[trigger] b.contains(x) == a.contains(x) by { assert(b.contains(x) == (b.to_multiset().count(x) > 0)); assert(a.contains(x) == (a.to_multiset().count(x) > 0)); }
    assert(never_falls(b));
    once_each(b);
}

/// `fold` over a list is the same as adding one after the other.
proof fn folded(t: RoleTable, held: Seq<RoleIdx>, r: Permissions)
    requires exists|bs: Seq<Permissions>| #![trigger bs.len()] bs.len() == held.len() + 1 && bs[0] == t.allows(0) && r == bs.last() && forall|j: int| 0 <= j < held.len() ==> bs[j + 1] == bs[j] | t.allows(#[trigger] held[j]),
    ensures r == together(t, held),
{
    let bs = choose|bs: Seq<Permissions>| #![trigger bs.len()] bs.len() == held.len() + 1 && bs[0] == t.allows(0) && r == bs.last() && forall|j: int| 0 <= j < held.len() ==> bs[j + 1] == bs[j] | t.allows(#[trigger] held[j]);
    up_to(t, held, bs, held.len() as int);
    assert(held.take(held.len() as int) =~= held);
}
proof fn up_to(t: RoleTable, held: Seq<RoleIdx>, bs: Seq<Permissions>, n: int)
    requires 0 <= n <= held.len(), bs.len() == held.len() + 1, bs[0] == t.allows(0), forall|j: int| 0 <= j < held.len() ==> bs[j + 1] == bs[j] | t.allows(#[trigger] held[j]),
    ensures bs[n] == together(t, held.take(n)),
    decreases n,
{
    if n > 0 { up_to(t, held, bs, n - 1); assert(held.take(n).drop_last() =~= held.take(n - 1)); assert(held.take(n).last() == held[n - 1]); }
}

// ================================================================ 4. The gateway's code

/// Holds for every `Rules` there is: the fields are private to channels.rs, and whoever makes one has to show it.
impl Rules {
    #[verifier::type_invariant]
    spec fn in_order(self) -> bool { rules_rising(self.roles@) && users_rising(self.members@) }

    //= channels.rs: pub fn everyone(
    //= channels.rs: pub fn roles(
    //= channels.rs: pub fn member_stage(
    //= channels.rs: pub(crate) fn compile(\n        guild: GuildId,\n        overwrites
}

/// The same for every set of roles. (`intern` puts one together from its argument: rolesets.rs is where that is `rising`.)
impl RoleSet {
    #[verifier::type_invariant]
    spec fn in_order(self) -> bool { rising(self.roles@) }

    //= rolesets.rs: pub fn roles(
    //= rolesets.rs: pub fn base(&self) -> Base {
}
impl Base {
    //= rolesets.rs: pub fn of(
}
//= rolesets.rs: pub(crate) fn normalize(
//= rolesets.rs: fn base_of(
impl RoleSets {
    //= rolesets.rs: pub fn get(
    //= rolesets.rs: impl RoleSets { >> pub fn new(
    //= rolesets.rs: impl RoleSets { >> pub fn find(
    //= rolesets.rs: impl RoleSets { >> pub(crate) fn intern(
}
impl MemberEntry {
    //= members.rs: pub fn roleset(&self) -> RoleSetId {
    //= members.rs: pub fn is_quarantined(
}

impl Grant {
    //= stage.rs: pub const NONE: Grant
    //= stage.rs: pub const fn new(allow: Permissions, deny: Permissions) -> Grant {
    //= stage.rs: impl Grant { >> pub const fn allow(
    //= stage.rs: impl Grant { >> pub const fn deny(
    //= stage.rs: pub fn merge(
    //= stage.rs: pub const fn as_stage(
}
impl Stage {
    //= stage.rs: pub const IDENTITY: Stage
    //= stage.rs: pub const fn new(allow: Permissions, deny: Permissions) -> Stage {
    //= stage.rs: impl Stage { >> pub const fn allow(
    //= stage.rs: impl Stage { >> pub const fn deny(
    //= stage.rs: pub fn apply(
    //= stage.rs: pub fn then(
}

//= eval.rs: pub(crate) fn grant_of(
//= eval.rs: pub(crate) fn evaluate(
//= eval.rs: pub(crate) fn channel_permissions(
impl Channel {
    //= channels.rs: pub fn rules(
}
/// A member's roles rise, whoever made this value.
impl<'a> Who<'a> {
    #[verifier::type_invariant]
    spec fn in_order(self) -> bool { self matches Who::Member { roles, .. } ==> rising(roles@) }

    //= eval.rs: pub(crate) fn of(
    //= eval.rs: pub(crate) fn channel_bits(
}

// ================================================================ 5. From the raw data to the answer

/// Rule `k` of the channel is for one of these roles.
spec fn for_me(list: Seq<OverwriteSpec>, ids: Seq<RoleId>, k: int) -> bool { 0 <= k < list.len() && (list[k].target matches OverwriteTarget::Role(id) && ids.contains(id)) }

/// **May this member do it in this channel?** The flowchart, on the data as it is stored: `list` are the channel's rules, `ids` the member's
/// roles, `bits` what they may do in the whole guild. "The member's own" and "everyone's" are for_target: if there is one rule for them, that rule.
spec fn may(bits: Permissions, guild: GuildId, list: Seq<OverwriteSpec>, ids: Seq<RoleId>, user: UserId, i: u64) -> bool {
    let my_own = for_target(list, list.len() as int, OverwriteTarget::Member(user));
    let everyones = for_target(list, list.len() as int, OverwriteTarget::Role(guild));
    if on(my_own.allow, i) { true }
    else if on(my_own.deny, i) { false }
    else if exists|k: int| #[trigger] for_me(list, ids, k) && on(list[k].allow, i) { true }
    else if exists|k: int| #[trigger] for_me(list, ids, k) && on(list[k].deny, i) { false }
    else if on(everyones.allow, i) { true }
    else if on(everyones.deny, i) { false }
    else { on(bits, i) }
}

/// If there is one rule for somebody, `for_target` is that rule; if there is none, it says nothing.
proof fn only_rule(list: Seq<OverwriteSpec>, n: int, who: OverwriteTarget)
    requires 0 <= n <= list.len(), forall|a: int, b: int| 0 <= a < n && 0 <= b < n && (#[trigger] list[a]).target == who && (#[trigger] list[b]).target == who ==> a == b,
    ensures
        forall|k: int| 0 <= k < n && (#[trigger] list[k]).target == who ==> for_target(list, n, who) == stage_of(list[k]),
        (forall|k: int| 0 <= k < n ==> (#[trigger] list[k]).target != who) ==> for_target(list, n, who) == (Stage { allow: 0, deny: 0 }),
    decreases n,
{
    if n > 0 {
        only_rule(list, n - 1, who);
        if list[n - 1].target == who {
            assert forall|k: int| 0 <= k < n - 1 implies (#[trigger] list[k]).target != who by {}
            let (a, d) = (list[n - 1].allow, list[n - 1].deny);
            assert((0u64 & !d) | a == a && 0u64 | d == d) by (bit_vector);
        }
    }
}

/// `held` are the numbers of these roles, and of no others.
spec fn holds(held: Seq<RoleIdx>, ids: Seq<RoleId>, numbers: Map<RoleId, RoleIdx>) -> bool {
    &&& forall|id: RoleId| #[trigger] ids.contains(id) ==> numbers.dom().contains(id) && held.contains(numbers[id])
    &&& forall|n: RoleIdx| #[trigger] held.contains(n) ==> exists|id: RoleId| #[trigger] ids.contains(id) && numbers[id] == n
}

/// Roles keep their numbers while the table grows.
proof fn still_holds(held: Seq<RoleIdx>, ids: Seq<RoleId>, a: Map<RoleId, RoleIdx>, b: Map<RoleId, RoleIdx>)
    requires holds(held, ids, a), a.submap_of(b),
    ensures holds(held, ids, b),
{
    assert forall|n: RoleIdx| #[trigger] held.contains(n) implies exists|id: RoleId| #[trigger] ids.contains(id) && b[id] == n by {
        let id = choose|id: RoleId| #[trigger] ids.contains(id) && a[id] == n;
        assert(ids.contains(id)); assert(a[id] == n); assert(a.dom().contains(id)); assert(b.dom().contains(id)); assert(b[id] == a[id]);
    }
    assert forall|id: RoleId| #[trigger] ids.contains(id) implies b.dom().contains(id) && held.contains(b[id]) by { assert(a.dom().contains(id)); }
}

proof fn roles_found(list: Seq<OverwriteSpec>, n: int, t: RoleTable, held: Seq<RoleIdx>, ids: Seq<RoleId>, i: u64)
    requires t.fine(), 0 <= n <= list.len(), i < 64, holds(held, ids, t.numbers()), forall|k: int| 0 <= k < n ==> ((#[trigger] list[k]).target matches OverwriteTarget::Role(id) ==> t.numbers().dom().contains(id)),
    ensures
        on(for_my_roles(list, n, t.numbers(), held).allow, i) == exists|k: int| k < n && #[trigger] for_me(list, ids, k) && on(list[k].allow, i),
        on(for_my_roles(list, n, t.numbers(), held).deny, i) == exists|k: int| k < n && #[trigger] for_me(list, ids, k) && on(list[k].deny, i),
    decreases n,
{
    if n <= 0 {
        assert(i < 64 ==> 0u64 & (1u64 << i) == 0) by (bit_vector);
    } else {
        roles_found(list, n - 1, t, held, ids, i);
        let (o, r) = (list[n - 1], for_my_roles(list, n - 1, t.numbers(), held));
        assert(for_my_role(list, t.numbers(), held, n - 1) == for_me(list, ids, n - 1)) by {
            if let OverwriteTarget::Role(id) = o.target {
                if held.contains(t.numbers()[id]) { let x = choose|x: RoleId| #[trigger] ids.contains(x) && t.numbers()[x] == t.numbers()[id]; numbers_differ(t, x, id); }
            }
        }
        let (x, y) = (r.allow, o.allow);
        assert(i < 64 ==> (((x | y) & (1u64 << i) != 0) == ((x & (1u64 << i) != 0) || (y & (1u64 << i) != 0)))) by (bit_vector);
        let (x, y) = (r.deny, o.deny);
        assert(i < 64 ==> (((x | y) & (1u64 << i) != 0) == ((x & (1u64 << i) != 0) || (y & (1u64 << i) != 0)))) by (bit_vector);
    }
}

/// The permissions that the finished rules give are, one by one, the flowchart's answers.
proof fn whole(bits: Permissions, r: Rules, guild: GuildId, list: Seq<OverwriteSpec>, t: RoleTable, held: Seq<RoleIdx>, ids: Seq<RoleId>, user: UserId, i: u64)
    requires t.fine(), i < 64, compiled(r, guild, list, t.numbers()), holds(held, ids, t.numbers()),
    ensures on(channel(Base::Bits(bits), held, r.everyone, r.roles@, own(r.members@, user)), i) == may(bits, guild, list, ids, user, i),
{
    let n = list.len() as int;
    let (e, m, g) = (r.everyone, own(r.members@, user), mine(r.roles@, held, 0));
    assert(g == for_my_roles(list, n, t.numbers(), held));
    roles_found(list, n, t, held, ids, i);
    one_bit(m.allow, m.deny, applied(g.allow, g.deny, applied(e.allow, e.deny, bits)), i);
    one_bit(g.allow, g.deny, applied(e.allow, e.deny, bits), i);
    one_bit(e.allow, e.deny, bits, i);
}

// ================================================================ 6. Sixty-four sets of roles at once

/// Bit `s` of a row of words: what it says about the set of roles with the number `s`.
spec fn at(row: Seq<u64>, s: int) -> bool { 0 <= s && s / 64 < row.len() && on(row[s / 64], (s % 64) as u64) }
spec fn word_of(row: Seq<u64>, w: int) -> u64 { if 0 <= w < row.len() { row[w] } else { 0 } }
spec fn words_for_(len: int) -> int { (len + 63) / 64 }
spec fn gives(p: Permissions, flag: Permissions) -> bool { p & flag == flag }

/// Which of the sets in word `w` have this role.
spec fn holding(holders: Seq<Vec<u64>>, role: RoleIdx, w: int) -> u64 { if role < holders.len() { word_of(holders[role as int]@, w) } else { 0 } }

/// After `n` rules: for which sets one of them allows, and for which one denies.
spec fn gathered(rules: Seq<(RoleIdx, Grant)>, n: int, holders: Seq<Vec<u64>>, w: int, flag: Permissions) -> (u64, u64)
    decreases n,
{
    if n <= 0 { (0, 0) } else {
        let (a, d) = gathered(rules, n - 1, holders, w, flag);
        let (g, h) = (rules[n - 1].1, holding(holders, rules[n - 1].0, w));
        (if gives(g.allow, flag) { a | h } else { a }, if gives(g.deny, flag) { d | h } else { d })
    }
}
/// Ones for the sets that exist.
spec fn tail_of(len: int, w: int) -> u64 { if len >= w * 64 + 64 { u64::MAX } else if len <= w * 64 { 0 } else { ((1u64 << ((len - w * 64) as u64)) - 1) as u64 } }

/// Word `w` of the answer for one permission.
spec fn lane_word(s: Slicer, base: Seq<u64>, flag: Permissions, everyone: Stage, rules: Seq<(RoleIdx, Grant)>, w: int) -> u64 {
    let x = if gives(everyone.allow, flag) { u64::MAX } else if gives(everyone.deny, flag) { 0 } else { word_of(base, w) };
    let (a, d) = gathered(rules, rules.len() as int, s.holders@, w, flag);
    (((x & !d) | a) | word_of(s.admin@, w)) & tail_of(s.len as int, w)
}
spec fn plane(s: Slicer, base: Seq<u64>, flag: Permissions, everyone: Stage, rules: Seq<(RoleIdx, Grant)>) -> Seq<u64> { Seq::new(s.words as nat, |w: int| lane_word(s, base, flag, everyone, rules, w)) }

proof fn or_none() ensures forall|x: u64| #[trigger] (x | 0) == x, { assert(forall|x: u64| #[trigger] (x | 0) == x) by (bit_vector); }
proof fn tail_ones(k: u32) requires 0 < k < 64, ensures 1u64 << k == 1u64 << (k as u64), 1u64 << k > 0, { assert(k < 64 ==> 1u64 << k == 1u64 << (k as u64) && 1u64 << k > 0) by (bit_vector); }
proof fn shifts(k: u32) requires k < 64, ensures 1u64 << k == 1u64 << (k as u64), { assert(k < 64 ==> 1u64 << k == 1u64 << (k as u64)) by (bit_vector); }

/// Setting a bit changes that bit only; so does clearing it.
proof fn one_more(row: Seq<u64>, s: int)
    requires 0 <= s,
    ensures s / 64 < row.len() ==> forall|t: int| #[trigger] at(row.update(s / 64, row[s / 64] | (1u64 << ((s % 64) as u64))), t) == (at(row, t) || t == s),
{
    if s / 64 < row.len() {
        assert forall|t: int| #[trigger] at(row.update(s / 64, row[s / 64] | (1u64 << ((s % 64) as u64))), t) == (at(row, t) || t == s) by {
            if 0 <= t && t / 64 == s / 64 {
                let (x, i, j) = (row[s / 64], (s % 64) as u64, (t % 64) as u64);
                assert(i < 64 && j < 64 ==> (((x | (1u64 << i)) & (1u64 << j) != 0) == ((x & (1u64 << j) != 0) || i == j))) by (bit_vector);
            }
        }
    }
}
proof fn one_less(row: Seq<u64>, s: int)
    requires 0 <= s,
    ensures s / 64 < row.len() ==> forall|t: int| #[trigger] at(row.update(s / 64, row[s / 64] & !(1u64 << ((s % 64) as u64))), t) == (at(row, t) && t != s),
{
    if s / 64 < row.len() {
        assert forall|t: int| #[trigger] at(row.update(s / 64, row[s / 64] & !(1u64 << ((s % 64) as u64))), t) == (at(row, t) && t != s) by {
            if 0 <= t && t / 64 == s / 64 {
                let (x, i, j) = (row[s / 64], (s % 64) as u64, (t % 64) as u64);
                assert(i < 64 && j < 64 ==> (((x & !(1u64 << i)) & (1u64 << j) != 0) == ((x & (1u64 << j) != 0) && i != j))) by (bit_vector);
            }
        }
    }
}

/// This set has that role, says the row of the role.
spec fn has_role(holders: Seq<Vec<u64>>, role: RoleIdx, k: int) -> bool { role < holders.len() && at(holders[role as int]@, k) }
spec fn sized(holders: Seq<Vec<u64>>, words: int) -> bool { forall|r: int| 0 <= r < holders.len() ==> (#[trigger] holders[r])@.len() == 0 || holders[r]@.len() == words }
spec fn base_gives(b: Base, flag: Permissions) -> bool { b matches Base::Bits(p) && gives(p, flag) }

/// The rows say of the first `n` sets what is in the sets, and nothing of the others.
spec fn sliced(s: Slicer, sets: Seq<RoleSet>, n: int, roles: int) -> bool {
    &&& s.len == sets.len() && s.words == words_for_(sets.len() as int)
    &&& s.view@.len() == s.words && s.view_members@.len() == s.words && s.history@.len() == s.words && s.admin@.len() == s.words
    &&& s.holders@.len() == roles && sized(s.holders@, s.words as int)
    &&& forall|k: int| 0 <= k ==> #[trigger] at(s.admin@, k) == (k < n && sets[k].base is All)
    &&& forall|k: int| 0 <= k ==> #[trigger] at(s.view@, k) == (k < n && base_gives(sets[k].base, VIEW_CHANNEL))
    &&& forall|k: int| 0 <= k ==> #[trigger] at(s.view_members@, k) == (k < n && base_gives(sets[k].base, VIEW_CHANNEL_MEMBERS))
    &&& forall|k: int| 0 <= k ==> #[trigger] at(s.history@, k) == (k < n && base_gives(sets[k].base, READ_MESSAGE_HISTORY))
    &&& forall|r: RoleIdx, k: int| 0 <= k && r < roles ==> #[trigger] has_role(s.holders@, r, k) == (k < n && sets[k].roles@.contains(r))
}
proof fn no_bits() ensures forall|k: u64| k < 64 ==> !#[trigger] on(0, k), { assert forall|k: u64| k < 64 implies !#[trigger] on(0, k) by { assert(k < 64 ==> 0u64 & (1u64 << k) == 0) by (bit_vector); } }
spec fn empty(row: Seq<u64>) -> bool { forall|w: int| 0 <= w < row.len() ==> #[trigger] row[w] == 0 }
proof fn one_role_more(s: Seq<RoleIdx>, i: int)
    requires 0 <= i < s.len(),
    ensures forall|r: RoleIdx| #[trigger] s.take(i + 1).contains(r) == (s.take(i).contains(r) || r == s[i]),
{
    assert forall|r: RoleIdx| #[trigger] s.take(i + 1).contains(r) == (s.take(i).contains(r) || r == s[i]) by {
        if s.take(i).contains(r) { let j = choose|j: int| 0 <= j < i && s.take(i)[j] == r; assert(s.take(i + 1)[j] == r); }
        assert(s.take(i + 1)[i] == s[i]);
        let t = s.take(i + 1);
        if t.contains(r) { let j = choose|j: int| 0 <= j < t.len() && t[j] == r; if j < i { assert(s.take(i)[j] == r); } }
    }
}
/// The row of one role says one more, and the other rows are as they were.
proof fn row_added(a: Seq<Vec<u64>>, b: Seq<Vec<u64>>, role: RoleIdx, n: int, words: int)
    requires
        a.len() == b.len(), sized(a, words), 0 <= n, n / 64 < words,
        forall|r: int| 0 <= r < a.len() && r != role ==> #[trigger] b[r] == a[r],
        role < a.len() ==> forall|s: int| #[trigger] at(b[role as int]@, s) == (at(a[role as int]@, s) || s == n),
    ensures forall|r: RoleIdx, k: int| 0 <= k && r < a.len() ==> #[trigger] has_role(b, r, k) == (has_role(a, r, k) || k == n && r == role),
{
    assert forall|r: RoleIdx, k: int| 0 <= k && r < a.len() implies #[trigger] has_role(b, r, k) == (has_role(a, r, k) || k == n && r == role) by { if r != role { assert(b[r as int] == a[r as int]); } }
}
proof fn none_yet(s: Slicer, sets: Seq<RoleSet>, roles: int)
    requires
        s.len == sets.len(), s.words == words_for_(sets.len() as int), s.view@.len() == s.words, s.view_members@.len() == s.words, s.history@.len() == s.words, s.admin@.len() == s.words, s.holders@.len() == roles,
        empty(s.view@), empty(s.view_members@), empty(s.history@), empty(s.admin@),
        forall|r: int| 0 <= r < roles ==> (#[trigger] s.holders@[r])@.len() == 0,
    ensures sliced(s, sets, 0, roles),
{ no_bits(); }

/// How much work something costs is counted here. It has no part in the answer, and is left out.
struct Meter { units: u64 }

//= bits.rs: pub(crate) fn words_for(
//= bits.rs: pub(crate) fn locate(
//= bits.rs: pub(crate) fn test(
//= bits.rs: pub(crate) fn set(
//= bits.rs: pub(crate) fn assign(
//= bits.rs: pub(crate) fn tail_mask(

/// Three rows of bits, one for each permission.
struct Planes { view: Vec<u64>, view_members: Vec<u64>, history: Vec<u64> }
impl Planes { fn from_vecs(view: Vec<u64>, view_members: Vec<u64>, history: Vec<u64>) -> (r: Planes) ensures r == (Planes { view, view_members, history }) { Planes { view, view_members, history } } }

impl RoleSets {
    //= rolesets.rs: impl RoleSets { >> pub fn len(
    //= rolesets.rs: impl RoleSets { >> pub fn words(

    //= rolesets.rs: impl RoleSets { >> pub fn iter(
    //= rolesets.rs: impl RoleSets { >> pub(crate) fn holding_any(
    //= rolesets.rs: impl RoleSets { >> pub(crate) fn rebase(
    //= rolesets.rs: impl RoleSets { >> pub(crate) fn rebase_all(
}

//= signatures.rs: pub(crate) struct Slicer {
impl Slicer {
    //= signatures.rs: impl Slicer { >> pub(crate) fn new(
    //= signatures.rs: pub(crate) fn evaluate(
}

/// For a flag, "gives it" and "has its bit" are the same.
proof fn flag_bit(p: Permissions, i: u64)
    requires i < 64,
    ensures gives(p, 1u64 << i) == on(p, i),
{ assert(i < 64 ==> ((p & (1u64 << i) == (1u64 << i)) == (p & (1u64 << i) != 0))) by (bit_vector); }

proof fn or_bit(x: u64, y: u64, b: u64) requires b < 64, ensures on(x | y, b) == (on(x, b) || on(y, b)), { assert(b < 64 ==> (((x | y) & (1u64 << b) != 0) == ((x & (1u64 << b) != 0) || (y & (1u64 << b) != 0)))) by (bit_vector); }

proof fn tail_bit(len: int, w: int, b: u64)
    requires 0 <= w, 0 <= len, b < 64,
    ensures on(tail_of(len, w), b) == (w * 64 + b < len),
{
    no_bits();
    assert(b < 64 ==> u64::MAX & (1u64 << b) != 0) by (bit_vector);
    if w * 64 < len < w * 64 + 64 {
        let k = (len - w * 64) as u64;
        assert(k < 64 ==> 1u64 << k > 0) by (bit_vector);
        assert(b < 64 && k < 64 ==> ((sub(1u64 << k, 1) & (1u64 << b) != 0) == (b < k))) by (bit_vector);
    }
}

/// For one set of roles, what was gathered is what its rules say.
proof fn gathered_bit(rules: Seq<(RoleIdx, Grant)>, n: int, holders: Seq<Vec<u64>>, w: int, i: u64, b: u64, held: Seq<RoleIdx>)
    requires 0 <= n <= rules.len(), i < 64, b < 64, forall|r: RoleIdx| #[trigger] on(holding(holders, r, w), b) == held.contains(r),
    ensures
        on(gathered(rules, n, holders, w, 1u64 << i).0, b) == exists|k: int| k < n && #[trigger] about_me(rules, held, k) && on(rules[k].1.allow, i),
        on(gathered(rules, n, holders, w, 1u64 << i).1, b) == exists|k: int| k < n && #[trigger] about_me(rules, held, k) && on(rules[k].1.deny, i),
    decreases n,
{
    no_bits();
    if n > 0 {
        gathered_bit(rules, n - 1, holders, w, i, b, held);
        let (a, d) = gathered(rules, n - 1, holders, w, 1u64 << i);
        let (g, h) = (rules[n - 1].1, holding(holders, rules[n - 1].0, w));
        or_bit(a, h, b); or_bit(d, h, b); flag_bit(g.allow, i); flag_bit(g.deny, i);
        assert(about_me(rules, held, n - 1) == on(h, b));
    }
}

/// **Sixty-four at once gives what one at a time gives**: bit `n` of the row is the rule's answer for the set with the number `n`.
proof fn same_answer(s: Slicer, sets: Seq<RoleSet>, roles: int, base: Seq<u64>, i: u64, everyone: Stage, rules: Seq<(RoleIdx, Grant)>, n: int)
    requires
        i < 64, 0 <= n, sliced(s, sets, sets.len() as int, roles),
        forall|k: int, r: RoleIdx| 0 <= k < sets.len() && #[trigger] sets[k].roles@.contains(r) ==> r < roles,
        base.len() == s.words, n < sets.len() ==> at(base, n) == base_gives(sets[n].base, 1u64 << i),
    ensures at(plane(s, base, 1u64 << i, everyone, rules), n) == (n < sets.len() && gives(channel(sets[n].base, sets[n].roles@, everyone, rules, Stage { allow: 0, deny: 0 }), 1u64 << i)),
{
    let (w, b, flag) = (n / 64, (n % 64) as u64, 1u64 << i);
    no_bits(); tail_bit(s.len as int, w, b);
    if w < s.words {
        let x = if gives(everyone.allow, flag) { u64::MAX } else if gives(everyone.deny, flag) { 0 } else { word_of(base, w) };
        let (a, d) = gathered(rules, rules.len() as int, s.holders@, w, flag);
        let (admin, tail) = (word_of(s.admin@, w), tail_of(s.len as int, w));
        assert(b < 64 ==> (((((x & !d) | a) | admin) & tail) & (1u64 << b) != 0) == ((((x & (1u64 << b) != 0) && !(d & (1u64 << b) != 0)) || (a & (1u64 << b) != 0) || (admin & (1u64 << b) != 0)) && (tail & (1u64 << b) != 0))) by (bit_vector);
        assert(b < 64 ==> u64::MAX & (1u64 << b) != 0) by (bit_vector);
        assert(i < 64 ==> u64::MAX & (1u64 << i) != 0) by (bit_vector);
        if n < sets.len() {
            let held = sets[n].roles@;
            assert forall|r: RoleIdx| #[trigger] on(holding(s.holders@, r, w), b) == held.contains(r) by { if r < roles { assert(has_role(s.holders@, r, n) == held.contains(r)); } }
            gathered_bit(rules, rules.len() as int, s.holders@, w, i, b, held);
            flag_bit(everyone.allow, i); flag_bit(everyone.deny, i);
            flag_bit(channel(sets[n].base, held, everyone, rules, Stage { allow: 0, deny: 0 }), i);
            assert(at(s.admin@, n) == (sets[n].base is All));
            let allowed = exists|k: int| #[trigger] about_me(rules, held, k) && on(rules[k].1.allow, i);
            let denied = exists|k: int| #[trigger] about_me(rules, held, k) && on(rules[k].1.deny, i);
            assert(on(lane_word(s, base, flag, everyone, rules, w), b) == (((on(x, b) && !on(d, b)) || on(a, b) || on(admin, b)) && on(tail, b)));
            assert(on(x, b) == (gives(everyone.allow, flag) || !gives(everyone.deny, flag) && on(word_of(base, w), b)));
            assert(on(a, b) == allowed); assert(on(d, b) == denied);
            assert(on(tail, b)); assert(on(admin, b) == (sets[n].base is All));
            if let Base::Bits(bits) = sets[n].base {
                flag_bit(bits, i); may_do(bits, held, everyone, rules, Stage { allow: 0, deny: 0 }, i);
                assert(on(word_of(base, w), b) == on(bits, i));
                assert(on(channel(sets[n].base, held, everyone, rules, Stage { allow: 0, deny: 0 }), i) == (if allowed { true } else if denied { false } else if on(everyone.allow, i) { true } else if on(everyone.deny, i) { false } else { on(bits, i) }));
            }
        } else { assert(!on(tail, b)); }
        assert(at(plane(s, base, flag, everyone, rules), n) == on(lane_word(s, base, flag, everyone, rules, w), b));
    } else { assert(n >= sets.len()); }
}

/// What the members of set `n` may do, as far as they have no rule of their own.
spec fn set_gives(sets: Seq<RoleSet>, rules: Rules, n: int, flag: Permissions) -> bool {
    n < sets.len() && gives(channel(sets[n].base, sets[n].roles@, rules.everyone, rules.roles@, Stage { allow: 0, deny: 0 }), flag)
}

/// The same said of the gateway's functions.
fn claim_for_all(rolesets: &RoleSets, roles: usize, rules: &Rules, meter: &mut Meter) -> (r: Planes)
    requires rolesets.sets@.len() < u32::MAX, forall|k: int, x: RoleIdx| 0 <= k < rolesets.sets@.len() && #[trigger] rolesets.sets@[k].roles@.contains(x) ==> x < roles,
    ensures
        forall|n: int| 0 <= n ==> #[trigger] at(r.view@, n) == set_gives(rolesets.sets@, *rules, n, VIEW_CHANNEL),
        forall|n: int| 0 <= n ==> #[trigger] at(r.view_members@, n) == set_gives(rolesets.sets@, *rules, n, VIEW_CHANNEL_MEMBERS),
        forall|n: int| 0 <= n ==> #[trigger] at(r.history@, n) == set_gives(rolesets.sets@, *rules, n, READ_MESSAGE_HISTORY),
{
    let s = Slicer::new(rolesets, roles, meter);
    proof {
        let (sets, e, g) = (rolesets.sets@, rules.everyone, rules.roles@);
        assert(VIEW_CHANNEL == 1u64 << VIEW_CHANNEL_AT && VIEW_CHANNEL_MEMBERS == 1u64 << VIEW_CHANNEL_MEMBERS_AT && READ_MESSAGE_HISTORY == 1u64 << READ_MESSAGE_HISTORY_AT) by (compute);
        assert forall|n: int| 0 <= n implies #[trigger] at(plane(s, s.view@, VIEW_CHANNEL, e, g), n) == set_gives(sets, *rules, n, VIEW_CHANNEL) by { same_answer(s, sets, roles as int, s.view@, VIEW_CHANNEL_AT, e, g, n); }
        assert forall|n: int| 0 <= n implies #[trigger] at(plane(s, s.view_members@, VIEW_CHANNEL_MEMBERS, e, g), n) == set_gives(sets, *rules, n, VIEW_CHANNEL_MEMBERS) by { same_answer(s, sets, roles as int, s.view_members@, VIEW_CHANNEL_MEMBERS_AT, e, g, n); }
        assert forall|n: int| 0 <= n implies #[trigger] at(plane(s, s.history@, READ_MESSAGE_HISTORY, e, g), n) == set_gives(sets, *rules, n, READ_MESSAGE_HISTORY) by { same_answer(s, sets, roles as int, s.history@, READ_MESSAGE_HISTORY_AT, e, g, n); }
    }
    s.evaluate(rules.everyone(), rules.roles(), meter)
}

// ================================================================ 7. From a member's list of roles to their set

#[derive(Clone, Copy)]
//= apply.rs: pub(crate) struct Membership {
/// `BTreeMap`, as far as it is used here: what is put in is in there.
#[verifier::external_body]
struct Edits { m: BTreeMap<UserId, Option<Membership>> }
impl View for Edits { type V = Map<UserId, Option<Membership>>; uninterp spec fn view(&self) -> Map<UserId, Option<Membership>>; }
impl Edits {
    #[verifier::external_body]
    fn insert(&mut self, k: UserId, v: Option<Membership>) -> (r: Option<Option<Membership>>) ensures final(self)@ == old(self)@.insert(k, v), { self.m.insert(k, v) }
    #[verifier::external_body]
    fn new() -> Edits { Edits { m: BTreeMap::new() } }
    #[verifier::external_body]
    fn get(&self, k: UserId) -> (r: Option<Option<Membership>>) ensures r == (if self@.dom().contains(k) { Some(self@[k]) } else { None }), { self.m.get(&k).copied() }
}
/// What this function touches of the plan.
struct Plan { roles: RoleTable, rolesets: RoleSets, edits: Edits, touched: BTreeSet<UserId>, changed: bool, changed_roles: BTreeSet<RoleIdx>, everyone_changed: bool, prev_sets: usize, rebase: Rebase }
//= apply.rs: pub(crate) enum Rebase {

/// **Nothing is out of date without being marked**: a set says what its roles may do, or one of them is marked as changed, or everyone's is.
spec fn is_marked(t: RoleTable, sets: Seq<RoleSet>, changed: Set<RoleIdx>, everyone: bool) -> bool {
    everyone || forall|n: int| 0 <= n < sets.len() ==> #[trigger] up_to_date(t, sets[n]) || touches(sets[n].roles@, changed)
}
spec fn marked(p: Plan) -> bool { is_marked(p.roles, p.rolesets.sets@, p.changed_roles@, p.everyone_changed) }
/// Every number that a set holds is the number of a role.
spec fn in_the_table(p: Plan) -> bool { forall|n: int, x: RoleIdx| 0 <= n < p.rolesets.sets@.len() && #[trigger] p.rolesets.sets@[n].roles@.contains(x) ==> x < p.roles.roles@.len() }
proof fn still_in_the_table(a: Plan, b: Plan)
    requires
        in_the_table(a), a.roles.roles@.len() <= b.roles.roles@.len(), a.rolesets.sets@.is_prefix_of(b.rolesets.sets@),
        forall|n: int, x: RoleIdx| a.rolesets.sets@.len() <= n < b.rolesets.sets@.len() && #[trigger] b.rolesets.sets@[n].roles@.contains(x) ==> x < b.roles.roles@.len(),
    ensures in_the_table(b),
{
    assert forall|n: int, x: RoleIdx| 0 <= n < b.rolesets.sets@.len() && #[trigger] b.rolesets.sets@[n].roles@.contains(x) implies x < b.roles.roles@.len() by {
        if n < a.rolesets.sets@.len() { assert(b.rolesets.sets@[n] == a.rolesets.sets@[n]); assert(a.rolesets.sets@[n].roles@.contains(x)); }
    }
}
spec fn same_marks(a: Plan, b: Plan) -> bool { b.changed_roles == a.changed_roles && b.everyone_changed == a.everyone_changed && b.prev_sets == a.prev_sets }
proof fn same_together(a: RoleTable, b: RoleTable, held: Seq<RoleIdx>)
    requires a.allows(0) == b.allows(0), forall|x: RoleIdx| #[trigger] held.contains(x) ==> a.allows(x) == b.allows(x),
    ensures together(a, held) == together(b, held),
    decreases held.len(),
{
    if held.len() > 0 {
        assert forall|x: RoleIdx| #[trigger] held.drop_last().contains(x) implies a.allows(x) == b.allows(x) by { let k = held.drop_last().index_of(x); assert(held[k] == x); assert(held.contains(x)); }
        same_together(a, b, held.drop_last()); assert(held.contains(held.last()));
    }
}
/// New roles and new sets leave nothing out of date.
proof fn still_marked(a: Plan, b: Plan)
    requires
        marked(a), same_marks(a, b), same_rights(a.roles, b.roles), a.rolesets.sets@.is_prefix_of(b.rolesets.sets@),
        forall|n: int| a.rolesets.sets@.len() <= n < b.rolesets.sets@.len() ==> #[trigger] up_to_date(b.roles, b.rolesets.sets@[n]),
    ensures marked(b),
{
    if !a.everyone_changed {
        assert forall|n: int| 0 <= n < b.rolesets.sets@.len() implies #[trigger] up_to_date(b.roles, b.rolesets.sets@[n]) || touches(b.rolesets.sets@[n].roles@, b.changed_roles@) by {
            if n < a.rolesets.sets@.len() { assert(b.rolesets.sets@[n] == a.rolesets.sets@[n]); assert(up_to_date(a.roles, a.rolesets.sets@[n]) || touches(a.rolesets.sets@[n].roles@, a.changed_roles@)); same_together(a.roles, b.roles, a.rolesets.sets@[n].roles@); }
        }
    }
}
/// When the roles are told anew, those that changed are marked, so what was in order stays in order.
proof fn marked_after(a: RoleTable, b: RoleTable, sets: Seq<RoleSet>, was: (Set<RoleIdx>, bool), now: (Set<RoleIdx>, bool))
    requires
        was.0.subset_of(now.0), was.1 ==> now.1, a.roles@.len() <= b.roles@.len(),
        forall|x: RoleIdx| x < b.roles@.len() && #[trigger] a.allows(x) != b.allows(x) ==> now.0.contains(x) && (x == 0 ==> now.1),
    ensures is_marked(a, sets, was.0, was.1) ==> is_marked(b, sets, now.0, now.1),
{
    if is_marked(a, sets, was.0, was.1) && !now.1 {
        assert forall|n: int| 0 <= n < sets.len() implies #[trigger] up_to_date(b, sets[n]) || touches(sets[n].roles@, now.0) by {
            assert(up_to_date(a, sets[n]) || touches(sets[n].roles@, was.0));
            if up_to_date(a, sets[n]) && !touches(sets[n].roles@, now.0) { assert(a.allows(0) == b.allows(0)); same_together(a, b, sets[n].roles@); }
        }
    }
}

/// The part of `plan_event` that is about roles. (Its other events touch neither the rights of a role nor what a set says: they only add new roles.)
//= event.rs: pub enum RoleList {
enum Event { Roles(Vec<RoleSpec>) }
fn plan_roles(plan: &mut Plan, event: &Event)
    requires old(plan).roles.fine(), old(plan).rolesets.fine(), event matches Event::Roles(specs) && old(plan).roles.roles@.len() + specs@.len() <= u32::MAX, btree_set_wf(&old(plan).changed_roles),
    ensures
        final(plan).roles.fine(), old(plan).roles.numbers().submap_of(final(plan).roles.numbers()), final(plan).rolesets == old(plan).rolesets, final(plan).edits == old(plan).edits, final(plan).prev_sets == old(plan).prev_sets,
        event matches Event::Roles(specs) && as_said(final(plan).roles.roles@, specs@) && all_known(final(plan).roles, specs@, specs@.len() as int) && final(plan).roles.roles@.len() <= old(plan).roles.roles@.len() + specs@.len(),
        marked(*old(plan)) ==> marked(*final(plan)), in_the_table(*old(plan)) ==> in_the_table(*final(plan)), btree_set_wf(&final(plan).changed_roles),
{
    match event {
    //= apply.rs: Event::Roles(specs) => {
    }
}

/// The part of `finish` that brings the sets up to date: **afterwards every one of them is.**
fn finish_sets(plan: &mut Plan)
    requires old(plan).roles.fine(), old(plan).rolesets.fine(), marked(*old(plan)),
    ensures
        final(plan).rolesets.fine(), final(plan).roles == old(plan).roles, final(plan).edits == old(plan).edits, same_roles(old(plan).rolesets.sets@, final(plan).rolesets.sets@), in_the_table(*old(plan)) ==> in_the_table(*final(plan)),
        forall|n: int| 0 <= n < final(plan).rolesets.sets@.len() ==> #[trigger] up_to_date(final(plan).roles, final(plan).rolesets.sets@[n]),
{
    //= apply.rs: let new_sets: Vec<RoleSetId> = ... Rebase::Sets(_) | Rebase::None => {}\n    }
}

/// The set that a member gets holds exactly their roles; somebody whose list can't be read is kept out.
spec fn planned(edits: Map<UserId, Option<Membership>>, user: UserId, list: &RoleList, sets: Seq<RoleSet>, numbers: Map<RoleId, RoleIdx>) -> bool {
    edits.dom().contains(user) && (edits[user] matches Some(m) && match list {
        RoleList::Malformed => m.quarantined,
        RoleList::Roles(ids) => !m.quarantined && m.roleset < sets.len() && holds(sets[m.roleset as int].roles@, ids@, numbers),
    })
}
/// These are the numbers of these roles, whatever their order and however often they are there.
proof fn these_roles(idxs: Seq<RoleIdx>, ids: Seq<RoleId>, numbers: Map<RoleId, RoleIdx>)
    requires idxs.len() == ids.len(), forall|k: int| 0 <= k < ids.len() ==> numbers.dom().contains(#[trigger] ids[k]) && numbers[ids[k]] == idxs[k],
    ensures forall|set: Seq<RoleIdx>| (forall|x: RoleIdx| #[trigger] set.contains(x) == idxs.contains(x)) ==> #[trigger] holds(set, ids, numbers),
{
    assert forall|set: Seq<RoleIdx>| (forall|x: RoleIdx| #[trigger] set.contains(x) == idxs.contains(x)) implies #[trigger] holds(set, ids, numbers) by {
        assert forall|id: RoleId| #[trigger] ids.contains(id) implies numbers.dom().contains(id) && set.contains(numbers[id]) by { let k = choose|k: int| 0 <= k < ids.len() && ids[k] == id; assert(idxs[k] == numbers[id]); assert(idxs.contains(numbers[id])); }
        assert forall|n: RoleIdx| #[trigger] set.contains(n) implies exists|id: RoleId| #[trigger] ids.contains(id) && numbers[id] == n by { assert(idxs.contains(n)); let k = choose|k: int| 0 <= k < idxs.len() && idxs[k] == n; assert(ids.contains(ids[k])); }
    }
}

//= apply.rs: fn plan_member(

/// What a member with this set of roles may do in a channel with these rules.
spec fn channel_answer(set: RoleSet, rules: Rules, user: UserId) -> Permissions { channel(set.base, set.roles@, rules.everyone, rules.roles@, own(rules.members@, user)) }
/// A member who has no rule of their own in this channel gets the same answer from their set's bit as from their own evaluation.
proof fn fast_is_slow(sets: Seq<RoleSet>, rules: Rules, guild: GuildId, list: Seq<OverwriteSpec>, numbers: Map<RoleId, RoleIdx>, user: UserId, n: int, flag: Permissions)
    requires compiled(rules, guild, list, numbers), forall|k: int| 0 <= k < list.len() ==> (#[trigger] list[k]).target != OverwriteTarget::Member(user), 0 <= n < sets.len(),
    ensures set_gives(sets, rules, n, flag) == gives(channel_answer(sets[n], rules, user), flag),
{ only_rule(list, list.len() as int, OverwriteTarget::Member(user)); assert(own(rules.members@, user) == for_target(list, list.len() as int, OverwriteTarget::Member(user))); }

/// A permission that somebody has in the whole guild: everyone's role gives it, or one of their own does. (What the list of roles says.)
spec fn guild_wide(specs: Seq<RoleSpec>, guild: GuildId, ids: Seq<RoleId>, i: u64) -> bool {
    on(said(specs, specs.len() as int, guild), i) || exists|id: RoleId| #[trigger] ids.contains(id) && on(said(specs, specs.len() as int, id), i)
}
/// **May they do it here?** An administrator may do everything; for the others it is the flowchart, which ends in what they may do guild-wide.
/// (`may` looks at bit `i` only, so any number with the right bit `i` will do.)
spec fn may_here(specs: Seq<RoleSpec>, guild: GuildId, list: Seq<OverwriteSpec>, ids: Seq<RoleId>, user: UserId, i: u64) -> bool {
    guild_wide(specs, guild, ids, ADMINISTRATOR_AT) || may(if guild_wide(specs, guild, ids, i) { u64::MAX } else { 0 }, guild, list, ids, user, i)
}
proof fn together_bit(t: RoleTable, held: Seq<RoleIdx>, i: u64)
    requires i < 64,
    ensures on(together(t, held), i) == (on(t.allows(0), i) || exists|x: RoleIdx| #[trigger] held.contains(x) && on(t.allows(x), i)),
    decreases held.len(),
{
    if held.len() > 0 {
        let (h, l) = (held.drop_last(), held.last());
        together_bit(t, h, i); or_bit(together(t, h), t.allows(l), i);
        assert(held.contains(l));
        assert forall|x: RoleIdx| #[trigger] held.contains(x) implies h.contains(x) || x == l by { let k = held.index_of(x); if k < h.len() { assert(h[k] == x); } }
        assert forall|x: RoleIdx| #[trigger] h.contains(x) implies held.contains(x) by { let k = h.index_of(x); assert(held[k] == x); }
    }
}
/// The rights in the table, joined over the numbers of somebody's roles, are the rights in the list, joined over their ids.
proof fn told(t: RoleTable, specs: Seq<RoleSpec>, guild: GuildId, held: Seq<RoleIdx>, ids: Seq<RoleId>, i: u64)
    requires t.fine(), holds(held, ids, t.numbers()), t.numbers().dom().contains(guild), t.numbers()[guild] == 0, i < 64,
        rights_as_said(t, specs),
    ensures on(together(t, held), i) == guild_wide(specs, guild, ids, i),
{
    together_bit(t, held, i);
    if exists|x: RoleIdx| #[trigger] held.contains(x) && on(t.allows(x), i) { let x = choose|x: RoleIdx| #[trigger] held.contains(x) && on(t.allows(x), i); let id = choose|id: RoleId| #[trigger] ids.contains(id) && t.numbers()[id] == x; assert(ids.contains(id)); assert(t.numbers().dom().contains(id)); }
    if exists|id: RoleId| #[trigger] ids.contains(id) && on(said(specs, specs.len() as int, id), i) { let id = choose|id: RoleId| #[trigger] ids.contains(id) && on(said(specs, specs.len() as int, id), i); assert(held.contains(t.numbers()[id])); assert(t.allows(t.numbers()[id]) == said(specs, specs.len() as int, id)); }
}
spec fn rights_as_said(t: RoleTable, specs: Seq<RoleSpec>) -> bool { forall|id: RoleId| #[trigger] t.numbers().dom().contains(id) ==> t.allows(t.numbers()[id]) == said(specs, specs.len() as int, id) }
proof fn admin_bit(p: Permissions) ensures (base_for(p) is All) == on(p, ADMINISTRATOR_AT),
{ assert(ADMINISTRATOR == 1u64 << ADMINISTRATOR_AT) by (compute); flag_bit(p, ADMINISTRATOR_AT); }
proof fn only_bit(bits: Permissions, guild: GuildId, list: Seq<OverwriteSpec>, ids: Seq<RoleId>, user: UserId, i: u64)
    requires i < 64,
    ensures may(bits, guild, list, ids, user, i) == may(if on(bits, i) { u64::MAX } else { 0 }, guild, list, ids, user, i),
{ no_bits(); assert(i < 64 ==> u64::MAX & (1u64 << i) != 0) by (bit_vector); }

/// **From the roles on.** Whatever state a guild is in, as long as nothing in it is out of date without being marked: its roles are told anew,
/// a member's list of roles arrives, a channel's rules are read, and what comes out is the answer to "may they do it here?" for every
/// permission, in the words of the data as it was sent. For a member without a rule of their own in this channel, the bit of their set in
/// the three rows that are worked out for everybody at once is the same answer.
fn claim(plan: &mut Plan, event: &Event, owner: Option<UserId>, user: UserId, list: &RoleList, guild: GuildId, overwrites: &[OverwriteSpec], meter: &mut Meter) -> (r: (Permissions, RoleSetId, Planes))
    requires
        old(plan).roles.fine(), old(plan).rolesets.fine(), old(plan).rolesets.sets@.len() < u32::MAX - 1, marked(*old(plan)), in_the_table(*old(plan)), btree_set_wf(&old(plan).changed_roles),
        old(plan).roles.numbers().dom().contains(guild), old(plan).roles.numbers()[guild] == 0,
        event matches Event::Roles(specs) && list matches RoleList::Roles(ids) && old(plan).roles.roles@.len() + specs@.len() + ids@.len() + overwrites@.len() <= u32::MAX,
    ensures
        owner == Some(user) ==> r.0 == u64::MAX,
        owner != Some(user) ==> forall|i: u64| i < 64 ==> #[trigger] on(r.0, i) == may_here(event->Roles_0@, guild, overwrites@, list->Roles_0@, user, i),
        (forall|k: int| 0 <= k < overwrites@.len() ==> (#[trigger] overwrites@[k]).target != OverwriteTarget::Member(user)) ==> {
            &&& at(r.2.view@, r.1 as int) == may_here(event->Roles_0@, guild, overwrites@, list->Roles_0@, user, VIEW_CHANNEL_AT)
            &&& at(r.2.view_members@, r.1 as int) == may_here(event->Roles_0@, guild, overwrites@, list->Roles_0@, user, VIEW_CHANNEL_MEMBERS_AT)
            &&& at(r.2.history@, r.1 as int) == may_here(event->Roles_0@, guild, overwrites@, list->Roles_0@, user, READ_MESSAGE_HISTORY_AT)
        },
{
    let ghost (specs, ids) = (event->Roles_0@, list->Roles_0@);
    plan_roles(plan, event);
    let ghost t1 = plan.roles;
    proof { numbered(t1.roles@); }
    plan_member(plan, user, list);
    let ghost t2 = plan.roles;
    proof {
        numbered(t2.roles@);
        assert forall|id: RoleId| #[trigger] t2.numbers().dom().contains(id) implies t2.allows(t2.numbers()[id]) == said(specs, specs.len() as int, id) by {
            let x = t2.numbers()[id];
            assert(t1.allows(x) == t2.allows(x));
            if x < t1.roles@.len() { let own = t1.roles@[x as int].id; assert(t1.numbers().dom().contains(own)); assert(t1.numbers()[own] == x); assert(t2.numbers().dom().contains(own)); assert(t2.numbers()[own] == x); numbers_differ(t2, own, id); }
            else if named(specs, specs.len() as int, id) { let k = choose|k: int| 0 <= k < specs.len() && (#[trigger] specs[k]).id == id; assert(t1.numbers().dom().contains(specs[k].id)); assert(t2.numbers()[id] == t1.numbers()[id]); }
            else { not_named(specs, specs.len() as int, id); }
        }
        assert(rights_as_said(t2, specs));
        assert(t2.numbers()[guild] == old(plan).roles.numbers()[guild]) by { assert(old(plan).roles.numbers().submap_of(t2.numbers())); assert(t2.numbers().dom().contains(guild)); }
    }
    finish_sets(plan);
    let m = match plan.edits.get(user) { Some(Some(m)) => m, _ => { proof { assert(false); } Membership { roleset: 0, quarantined: true } } };
    let entry = MemberEntry { user, roleset: m.roleset, flags: 0 };
    let channel = Channel { rules: Rules::compile(guild, overwrites, &mut plan.roles) };
    let who = Who::of(owner, &plan.rolesets, user, Some(&entry));
    let slow = who.channel_bits(user, &channel);
    let fast = claim_for_all(&plan.rolesets, plan.roles.len(), channel.rules(), meter);
    proof {
        let (sets, set, rules, t3) = (plan.rolesets.sets@, plan.rolesets.sets@[m.roleset as int], channel.rules, plan.roles);
        assert(0u8 & QUARANTINED != QUARANTINED) by (bit_vector);
        all_on();
        let p = together(t2, set.roles@);
        assert(up_to_date(t2, set));
        still_holds(set.roles@, ids, t2.numbers(), t3.numbers());
        admin_bit(p); told(t2, specs, guild, set.roles@, ids, ADMINISTRATOR_AT);
        let answer = channel_answer(set, rules, user);
        assert forall|i: u64| i < 64 implies #[trigger] on(answer, i) == may_here(specs, guild, overwrites@, ids, user, i) by {
            told(t2, specs, guild, set.roles@, ids, i); only_bit(p, guild, overwrites@, ids, user, i);
            if let Base::Bits(bits) = set.base { whole(bits, rules, guild, overwrites@, t3, set.roles@, ids, user, i); }
        }
        if forall|k: int| 0 <= k < overwrites@.len() ==> (#[trigger] overwrites@[k]).target != OverwriteTarget::Member(user) {
            assert(VIEW_CHANNEL == 1u64 << VIEW_CHANNEL_AT && VIEW_CHANNEL_MEMBERS == 1u64 << VIEW_CHANNEL_MEMBERS_AT && READ_MESSAGE_HISTORY == 1u64 << READ_MESSAGE_HISTORY_AT) by (compute);
            fast_is_slow(sets, rules, guild, overwrites@, t3.numbers(), user, m.roleset as int, VIEW_CHANNEL); flag_bit(answer, VIEW_CHANNEL_AT);
            fast_is_slow(sets, rules, guild, overwrites@, t3.numbers(), user, m.roleset as int, VIEW_CHANNEL_MEMBERS); flag_bit(answer, VIEW_CHANNEL_MEMBERS_AT);
            fast_is_slow(sets, rules, guild, overwrites@, t3.numbers(), user, m.roleset as int, READ_MESSAGE_HISTORY); flag_bit(answer, READ_MESSAGE_HISTORY_AT);
        }
    }
    (slow, m.roleset, fast)
}
spec fn i_all_on() -> bool { forall|i: u64| i < 64 ==> #[trigger] on(u64::MAX, i) }
proof fn all_on() ensures i_all_on(), { assert forall|i: u64| i < 64 implies #[trigger] on(u64::MAX, i) by { assert(i < 64 ==> u64::MAX & (1u64 << i) != 0) by (bit_vector); } }

/// An example, from a new guild on: everyone may see channels and speak, but not see this one; role 12 may; member 5 has role 12 (and 11, and
/// 12 once more) and may not read the history. It shows that what the claims ask for can be had, and that the answers are the expected ones.
fn example() {
    let guild: GuildId = 7;
    let roles = RoleTable::new(guild);
    let rolesets = RoleSets::new(&roles);
    let mut plan = Plan { roles, rolesets, edits: Edits::new(), touched: BTreeSet::new(), changed: false, changed_roles: BTreeSet::new(), everyone_changed: false, prev_sets: 1, rebase: Rebase::None };
    let event = Event::Roles(vec![
        RoleSpec { id: 7, permissions: VIEW_CHANNEL | READ_MESSAGE_HISTORY, position: RankPos::Undefined, hoist: Hoist::NotHoisted },
        RoleSpec { id: 11, permissions: VIEW_CHANNEL_MEMBERS, position: RankPos::Undefined, hoist: Hoist::NotHoisted },
        RoleSpec { id: 12, permissions: 0, position: RankPos::Undefined, hoist: Hoist::NotHoisted },
    ]);
    let list = RoleList::Roles(vec![12, 11, 12]);
    let rules = [
        OverwriteSpec { target: OverwriteTarget::Role(7), allow: 0, deny: VIEW_CHANNEL },
        OverwriteSpec { target: OverwriteTarget::Role(12), allow: VIEW_CHANNEL | READ_MESSAGE_HISTORY, deny: 0 },
        OverwriteSpec { target: OverwriteTarget::Member(5), allow: 0, deny: READ_MESSAGE_HISTORY },
    ];
    let (r, _, _) = claim(&mut plan, &event, Some(1), 5, &list, guild, &rules, &mut Meter { units: 0 });
    proof {
        let (ids, specs) = (list->Roles_0@, event->Roles_0@);
        assert(ids[0] == 12 && ids[1] == 11);
        assert(for_me(rules@, ids, 1));
        reveal_with_fuel(for_target, 4); reveal_with_fuel(said, 4);
        assert(rules@[0].target != OverwriteTarget::Member(5) && rules@[1].target != OverwriteTarget::Member(5) && rules@[2].target == OverwriteTarget::Member(5));
        let (v, h) = (VIEW_CHANNEL, READ_MESSAGE_HISTORY);
        assert((0u64 & !0u64) | 0u64 == 0 && (0u64 & !h) | 0u64 == 0 && 0u64 | h == h) by (bit_vector);
        no_bits(); all_on();
        assert(on(READ_MESSAGE_HISTORY, READ_MESSAGE_HISTORY_AT) && !on(READ_MESSAGE_HISTORY, VIEW_CHANNEL_AT) && on(VIEW_CHANNEL | READ_MESSAGE_HISTORY, VIEW_CHANNEL_AT) && !on(VIEW_CHANNEL | READ_MESSAGE_HISTORY, ADMINISTRATOR_AT) && !on(VIEW_CHANNEL_MEMBERS, ADMINISTRATOR_AT) && on(VIEW_CHANNEL_MEMBERS, VIEW_CHANNEL_MEMBERS_AT)) by (compute);
        assert forall|id: RoleId| #[trigger] ids.contains(id) implies id == 11 || id == 12 by { let k = ids.index_of(id); assert(ids[k] == id); }
        assert(!guild_wide(specs, guild, ids, ADMINISTRATOR_AT));
        assert(on(r, VIEW_CHANNEL_AT));
        assert(!on(r, READ_MESSAGE_HISTORY_AT));
        assert(ids.contains(11));
        assert(guild_wide(specs, guild, ids, VIEW_CHANNEL_MEMBERS_AT));
    }
}

fn main() {}
}
