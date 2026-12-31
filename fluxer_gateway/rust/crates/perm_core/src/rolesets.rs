// SPDX-License-Identifier: AGPL-3.0-or-later

use std::sync::Arc;

use hashbrown::HashTable;
use smallvec::SmallVec;

use crate::bits;
use crate::flags::Permissions;
use crate::hashing::Seeded;
use crate::ids::{RoleIdx, RoleSetId};
use crate::roles::RoleTable;

// Fork: the lines that begin with //@ are a proof about this code. After a change to either, run
// `fluxer_gateway/formal/run.sh verus` (ten seconds; formal/verus/README.md).

pub const DEAD: u32 = u32::MAX;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Base {
    All,
    Bits(Permissions),
}

impl Base {
    pub fn of(permissions: Permissions) -> Base {
        //@ ensures r == base_for(permissions),
        if permissions.contains(Permissions::ADMINISTRATOR) {
            Base::All
        } else {
            Base::Bits(permissions)
        }
    }

    pub fn permissions(self) -> Permissions {
        match self {
            Base::All => Permissions::all(),
            Base::Bits(bits) => bits,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct RoleSet {
    roles: SmallVec<[RoleIdx; 4]>,
    base: Base,
}

impl RoleSet {
    pub fn roles(&self) -> &[RoleIdx] {
        //@ ensures r@ == self.roles@, rising(r@),
        //@ proof { use_type_invariant(self); }
        &self.roles
    }

    pub fn base(&self) -> Base {
        //@ ensures r == self.base,
        self.base
    }

    pub fn contains(&self, role: RoleIdx) -> bool {
        self.roles.binary_search(&role).is_ok()
    }
}

#[derive(Clone, Debug)]
pub struct RoleSets {
    sets: Vec<RoleSet>,
    lookup: HashTable<RoleSetId>,
    seeded: Seeded,
    generation: u32,
    remap: Option<Arc<[u32]>>,
}

impl RoleSets {
    pub fn new(roles: &RoleTable) -> RoleSets {
        //@ ensures r.fine(), r.sets@.len() == 1, up_to_date(*roles, r.sets@[0]),
        RoleSets {
            sets: vec![RoleSet {
                roles: SmallVec::new(),
                base: Base::of(roles.everyone_permissions()),
            }],
            lookup: HashTable::new(),
            seeded: Seeded::default(),
            generation: 0,
            remap: None,
        }
    }

    pub fn len(&self) -> usize {
        //@ ensures r == self.sets@.len(),
        self.sets.len()
    }

    pub fn is_empty(&self) -> bool {
        self.sets.is_empty()
    }

    pub fn words(&self) -> usize {
        //@ ensures r == words_for_(self.sets@.len() as int),
        bits::words_for(self.sets.len())
    }

    pub fn get(&self, id: RoleSetId) -> Option<&RoleSet> {
        //@ ensures r == (if id < self.sets@.len() { Some(&self.sets@[id as int]) } else { None }),
        self.sets.get(id.index())
    }

    pub fn base(&self, id: RoleSetId) -> Base {
        self.get(id)
            .map_or(Base::Bits(Permissions::empty()), RoleSet::base)
    }

    pub fn iter(&self) -> impl Iterator<Item = (RoleSetId, &RoleSet)> {
        //@ requires self.sets@.len() <= u32::MAX + 1,
        //@ ensures all_in_turn(r, self.sets@),
        //@ proof { nothing_left_out::<(usize, &RoleSet)>(); }
        self.sets
            .iter()
            .enumerate()
            .filter_map(|(i, set)| RoleSetId::from_index(i).map(|id| (id, set)))
    }

    pub fn generation(&self) -> u32 {
        self.generation
    }

    pub fn remap(&self) -> Option<&Arc<[u32]>> {
        self.remap.as_ref()
    }

    pub fn find(&self, roles: &[RoleIdx]) -> Option<RoleSetId> {
        //@ requires self.fine(),
        //@ ensures r matches Some(id) ==> id < self.sets@.len() && self.sets@[id as int].roles@ == roles@,
        if roles.is_empty() {
            return Some(RoleSetId::EVERYONE);
        }
        let hash = self.seeded.hash(roles);
        let sets = &self.sets;
        self.lookup
            .find(hash, |id| {
                //@ -> (r: bool) ensures r == (*id < sets@.len() && sets@[*id as int].roles@ == roles@),
                sets.get(id.index())
                    .is_some_and(|set| set.roles.as_slice() == roles)
            })
            .copied()
    }

    pub(crate) fn holding_any(&self, roles: &[RoleIdx]) -> Vec<RoleSetId> {
        //@ requires self.fine(), rising(roles@),
        //@ ensures forall|n: int| 0 <= n < self.sets@.len() && #[trigger] touches(self.sets@[n].roles@, roles@.to_set()) ==> r@.contains(n as RoleSetId),
        //@ let all =
        self.iter()
            //@ ; let ghost a = all; let some = all
            .filter(|(_, set)| set.roles.iter().any(|r| roles.binary_search(r).is_ok()))
            //@ ; let ghost s = some; let found = some
            .map(|(id, _)| id)
            //@ ; let ghost m = found; let found = found
            .collect()
        //@ ; proof {
        //@ assert forall|k: int| 0 <= k < left(s).len() implies #[trigger] vstd::std_specs::iter::IteratorSpec::produces(&s)[k] by { assert(vstd::std_specs::iter::IteratorSpec::produces(&m)[k]); }
        //@ assert forall|n: int| 0 <= n < self.sets@.len() && #[trigger] touches(self.sets@[n].roles@, roles@.to_set()) implies found@.contains(n as RoleSetId) by {
        //@ if !vstd::std_specs::iter::filter_keep(s)[n] { assert(left(a)[n].0 == n); }
        //@ still_there(a, s, n); let k = left(s).index_of(left(a)[n]);
        //@ assert(left(a)[n].0 == n); assert(left(s)[k] == left(a)[n]); assert(found@[k] == n);
        //@ }
        //@ }
        //@ found
    }

    pub(crate) fn intern(&mut self, roles: &[RoleIdx], table: &RoleTable) -> Option<RoleSetId> {
        //@ requires old(self).fine(), rising(roles@),
        //@ ensures
        //@     final(self).fine(), old(self).sets@.is_prefix_of(final(self).sets@), final(self).sets@.len() <= old(self).sets@.len() + 1, old(self).sets@.len() <= u32::MAX ==> r is Some,
        //@     r matches Some(id) ==> id < final(self).sets@.len() && final(self).sets@[id as int].roles@ == roles@,
        //@     forall|n: int| old(self).sets@.len() <= n < final(self).sets@.len() ==> #[trigger] up_to_date(*table, final(self).sets@[n]),
        //@     forall|n: int| old(self).sets@.len() <= n < final(self).sets@.len() ==> (#[trigger] final(self).sets@[n]).roles@ == roles@,
        if let Some(id) = self.find(roles) {
            return Some(id);
        }
        let id = RoleSetId::from_index(self.sets.len())?;
        self.sets.push(RoleSet {
            roles: SmallVec::from_slice(roles),
            base: base_of(roles, table),
        });
        let hash = self.seeded.hash(roles);
        let seeded = &self.seeded;
        let sets = &self.sets;
        self.lookup.insert_unique(hash, id, |i| {
            //@ -> (r: u64) ensures *i < sets@.len() ==> r == hash_of(*seeded, sets@[*i as int].roles@.map_values(|x: RoleIdx| x as int)),
            sets.get(i.index())
                .map_or(0, |set| seeded.hash(set.roles.as_slice()))
        });
        Some(id)
    }

    pub(crate) fn rebase(&mut self, ids: &[RoleSetId], table: &RoleTable) {
        //@ requires old(self).fine(),
        //@ ensures
        //@     final(self).fine(), same_roles(old(self).sets@, final(self).sets@),
        //@     forall|n: int| 0 <= n < final(self).sets@.len() ==> #[trigger] up_to_date(*table, final(self).sets@[n]) || final(self).sets@[n] == old(self).sets@[n] && !ids@.contains(n as RoleSetId),
        for id in ids {
            //@ invariant
            //@     self.fine(), same_roles(old(self).sets@, self.sets@),
            //@     forall|n: int| 0 <= n < self.sets@.len() ==> #[trigger] up_to_date(*table, self.sets@[n]) || self.sets@[n] == old(self).sets@[n] && forall|k: int| 0 <= k < it.index@ ==> #[trigger] ids@[k] != n,
            if let Some(set) = self.sets.get_mut(id.index()) {
                //@ proof { use_type_invariant(&*set); }
                set.base = base_of(&set.roles, table);
            }
        }
    }

    pub(crate) fn rebase_all(&mut self, table: &RoleTable) {
        //@ requires old(self).fine(),
        //@ ensures final(self).fine(), same_roles(old(self).sets@, final(self).sets@), forall|n: int| 0 <= n < final(self).sets@.len() ==> #[trigger] up_to_date(*table, final(self).sets@[n]),
        //@ let ghost was = self.sets@;
        for set in &mut self.sets {
            //@ invariant
            //@     it.seq().len() == was.len(), forall|k: int| 0 <= k < was.len() ==> *(#[trigger] it.seq()[k]) == was[k],
            //@     forall|k: int| 0 <= k < it.index@ ==> final(#[trigger] it.seq()[k]).roles == was[k].roles && up_to_date(*table, *final(it.seq()[k])),
            //@ proof { use_type_invariant(&*set); }
            set.base = base_of(&set.roles, table);
        }
    }

    pub(crate) fn compacted(&self, live: impl Fn(RoleSetId) -> bool) -> RoleSets {
        let mut remap = vec![DEAD; self.sets.len()];
        let mut sets = Vec::new();
        for (i, set) in self.sets.iter().enumerate() {
            let keep = i == 0 || RoleSetId::from_index(i).is_some_and(&live);
            if !keep {
                continue;
            }
            if let (Some(slot), Ok(next)) = (remap.get_mut(i), u32::try_from(sets.len())) {
                *slot = next;
            }
            sets.push(set.clone());
        }
        let seeded = self.seeded.clone();
        let mut lookup = HashTable::new();
        for (i, set) in sets.iter().enumerate().skip(1) {
            if let Some(id) = RoleSetId::from_index(i) {
                lookup.insert_unique(seeded.hash(set.roles.as_slice()), id, |j: &RoleSetId| {
                    sets.get(j.index())
                        .map_or(0, |s| seeded.hash(s.roles.as_slice()))
                });
            }
        }
        RoleSets {
            sets,
            lookup,
            seeded,
            generation: self.generation.wrapping_add(1),
            remap: Some(remap.into()),
        }
    }
}

pub(crate) fn normalize(mut roles: SmallVec<[RoleIdx; 4]>) -> SmallVec<[RoleIdx; 4]> {
    //@ ensures rising(r@), forall|x: RoleIdx| #[trigger] r@.contains(x) == roles@.contains(x),
    //@ let ghost given = roles@;
    roles.sort_unstable();
    //@ proof { same_elements(given, roles@); }
    roles.dedup();
    roles
}

fn base_of(roles: &[RoleIdx], table: &RoleTable) -> Base {
    //@ ensures r == base_for(together(*table, roles@)),
    let permissions = roles.iter().fold(table.everyone_permissions(), |acc, idx| {
        //@ -> (r: u64) ensures r == acc | table.allows(*idx),
        acc | table.permissions(*idx)
    });
    //@ proof { folded(*table, roles@, permissions); }
    Base::of(permissions)
}
