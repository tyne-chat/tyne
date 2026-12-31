// SPDX-License-Identifier: AGPL-3.0-or-later

use core::cmp::Ordering;

use hashbrown::HashTable;

use crate::flags::Permissions;
use crate::hashing::Seeded;
use crate::ids::{GuildId, RoleId, RoleIdx};

// Fork: the lines that begin with //@ are a proof about this code. After a change to either, run
// `fluxer_gateway/formal/run.sh verus` (ten seconds; formal/verus/README.md).

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum RankPos {
    Int(i64),
    Undefined,
}

impl Ord for RankPos {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (RankPos::Int(a), RankPos::Int(b)) => a.cmp(b),
            (RankPos::Int(_), RankPos::Undefined) => Ordering::Less,
            (RankPos::Undefined, RankPos::Int(_)) => Ordering::Greater,
            (RankPos::Undefined, RankPos::Undefined) => Ordering::Equal,
        }
    }
}

impl PartialOrd for RankPos {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Hoist {
    NotHoisted,
    Hoisted(Option<i64>),
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct RoleSpec {
    pub id: RoleId,
    pub permissions: Permissions,
    pub position: RankPos,
    pub hoist: Hoist,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Role {
    id: RoleId,
    permissions: Permissions,
    position: RankPos,
    hoist: Hoist,
    input_order: u32,
    present: bool,
}

impl Role {
    fn ghost(id: RoleId) -> Role {
        //@ ensures r.id == id, r.permissions == 0, !r.present,
        Role {
            id,
            permissions: Permissions::empty(),
            position: RankPos::Int(0),
            hoist: Hoist::NotHoisted,
            input_order: u32::MAX,
            present: false,
        }
    }

    pub fn id(&self) -> RoleId {
        self.id
    }

    pub fn permissions(&self) -> Permissions {
        //@ ensures r == self.permissions,
        self.permissions
    }

    pub fn position(&self) -> RankPos {
        self.position
    }

    pub fn hoist(&self) -> Hoist {
        self.hoist
    }

    pub fn input_order(&self) -> u32 {
        self.input_order
    }

    pub fn is_present(&self) -> bool {
        self.present
    }
}

#[derive(Clone, Debug)]
pub struct RoleTable {
    guild: GuildId,
    roles: Vec<Role>,
    present: Vec<RoleIdx>,
    index: HashTable<RoleIdx>,
    seeded: Seeded,
}

impl PartialEq for RoleTable {
    fn eq(&self, other: &Self) -> bool {
        self.guild == other.guild && self.roles == other.roles && self.present == other.present
    }
}

impl Eq for RoleTable {}

impl RoleTable {
    pub fn new(guild: GuildId) -> RoleTable {
        //@ ensures r.fine(), r.roles@.len() <= 1, r.numbers().dom().contains(guild), r.numbers()[guild] == 0,
        let mut table = RoleTable {
            guild,
            roles: Vec::new(),
            present: Vec::new(),
            index: HashTable::new(),
            seeded: Seeded::default(),
        };
        table.intern(RoleId::new(guild.get()));
        table
    }

    pub fn guild(&self) -> GuildId {
        self.guild
    }

    pub fn everyone(&self) -> RoleIdx {
        RoleIdx::EVERYONE
    }

    pub fn len(&self) -> usize {
        //@ ensures r == self.roles@.len(),
        self.roles.len()
    }

    pub fn is_empty(&self) -> bool {
        self.roles.is_empty()
    }

    pub fn get(&self, idx: RoleIdx) -> Option<&Role> {
        //@ ensures r == (if idx < self.roles@.len() { Some(&self.roles@[idx as int]) } else { None }),
        self.roles.get(idx.index())
    }

    pub fn resolve(&self, id: RoleId) -> Option<RoleIdx> {
        //@ requires self.fine(),
        //@ ensures match r { Some(n) => self.numbers().dom().contains(id) && self.numbers()[id] == n, None => !self.numbers().dom().contains(id) },
        //@ proof { numbered(self.roles@); }
        let hash = self.seeded.hash(&id);
        let roles = &self.roles;
        self.index
            .find(hash, |idx| {
                //@ -> (r: bool) ensures r == (*idx < roles@.len() && roles@[*idx as int].id == id),
                roles.get(idx.index()).is_some_and(|r| r.id == id)
            })
            .copied()
    }

    pub fn permissions(&self, idx: RoleIdx) -> Permissions {
        //@ ensures r == self.allows(idx),
        self.get(idx)
            .map_or(Permissions::empty(), Role::permissions)
    }

    pub fn everyone_permissions(&self) -> Permissions {
        //@ ensures r == self.allows(0),
        self.permissions(RoleIdx::EVERYONE)
    }

    pub fn iter(&self) -> impl Iterator<Item = (RoleIdx, &Role)> {
        //@ requires self.roles@.len() <= u32::MAX + 1,
        //@ ensures all_in_turn(r, self.roles@),
        //@ proof { nothing_left_out::<(usize, &Role)>(); }
        self.roles
            .iter()
            .enumerate()
            .filter_map(|(i, role)| RoleIdx::from_index(i).map(|idx| (idx, role)))
    }

    pub fn present_in_order(&self) -> &[RoleIdx] {
        &self.present
    }

    pub(crate) fn intern(&mut self, id: RoleId) -> RoleIdx {
        //@ requires old(self).fine(), old(self).roles@.len() <= u32::MAX,
        //@ ensures
        //@     final(self).fine(), old(self).numbers().submap_of(final(self).numbers()), final(self).roles@.len() <= old(self).roles@.len() + 1,
        //@     final(self).numbers().dom().contains(id), final(self).numbers()[id] == r, !old(self).numbers().dom().contains(id) ==> r == old(self).roles@.len(),
        //@     same_rights(*old(self), *final(self)), old(self).roles@.is_prefix_of(final(self).roles@), old(self).numbers().dom().contains(id) ==> *final(self) == *old(self),
        //@     forall|n: int| old(self).roles@.len() <= n < final(self).roles@.len() ==> !(#[trigger] final(self).roles@[n]).present && final(self).roles@[n].id == id,
        //@ let ghost before = self.roles@;
        //@ proof { numbered(before); }
        if let Some(idx) = self.resolve(id) {
            return idx;
        }
        let Some(idx) = RoleIdx::from_index(self.roles.len()) else {
            return RoleIdx::EVERYONE;
        };
        self.roles.push(Role::ghost(id));
        let seeded = &self.seeded;
        let roles = &self.roles;
        let hash = seeded.hash(&id);
        //@ proof { numbered(roles@); assert(roles@.drop_last() =~= before); }
        self.index.insert_unique(hash, idx, |i| {
            //@ -> (r: u64) ensures *i < roles@.len() ==> r == hash_of(*seeded, roles@[*i as int].id.content()),
            roles.get(i.index()).map_or(0, |r| seeded.hash(&r.id))
        });
        idx
    }

    pub(crate) fn replace(&mut self, specs: &[RoleSpec]) {
        //@ requires old(self).fine(), old(self).roles@.len() + specs@.len() <= u32::MAX,
        //@ ensures
        //@     final(self).fine(), old(self).numbers().submap_of(final(self).numbers()), old(self).roles@.len() <= final(self).roles@.len() <= old(self).roles@.len() + specs@.len(),
        //@     as_said(final(self).roles@, specs@), all_known(*final(self), specs@, specs@.len() as int),
        //@ let ghost was = self.roles@;
        for role in &mut self.roles {
            //@ invariant
            //@     it.seq().len() == was.len(), forall|k: int| 0 <= k < was.len() ==> *(#[trigger] it.seq()[k]) == was[k],
            //@     forall|k: int| 0 <= k < it.index@ ==> *final(#[trigger] it.seq()[k]) == (Role { present: false, ..was[k] }),
            role.present = false;
        }
        //@ proof { same_ids(was, self.roles@); }
        for (order, spec) in specs.iter().enumerate() {
            //@ invariant
            //@     self.fine(), old(self).numbers().submap_of(self.numbers()), was.len() <= self.roles@.len() <= was.len() + it.index@, was.len() + specs@.len() <= u32::MAX,
            //@     said_so_far(self.roles@, specs@, it.index@), all_known(*self, specs@, it.index@),
            //@ let ghost (n, t0) = (it.index@, *self);
            let idx = self.intern(spec.id);
            //@ let ghost t1 = self.roles@;
            //@ proof { numbered(t1); }
            let input_order = u32::try_from(order).unwrap_or(u32::MAX);
            if let Some(role) = self.roles.get_mut(idx.index()) {
                role.permissions = spec.permissions;
                role.position = spec.position;
                role.hoist = spec.hoist;
                role.input_order = input_order;
                role.present = true;
            }
            //@ proof { same_ids(t1, self.roles@); one_more_said(t0, *self, specs@, n, idx); }
        }
        //@ let ghost now = self.roles@;
        for role in &mut self.roles {
            //@ invariant
            //@     it.seq().len() == now.len(), forall|k: int| 0 <= k < now.len() ==> *(#[trigger] it.seq()[k]) == now[k],
            //@     forall|k: int| 0 <= k < it.index@ ==> final(#[trigger] it.seq()[k]).id == now[k].id && final(it.seq()[k]).permissions == (if now[k].present { now[k].permissions } else { 0 }),
            if !role.present {
                *role = Role::ghost(role.id);
            }
        }
        //@ proof { same_ids(now, self.roles@); all_said(now, self.roles@, specs@); }
        let mut present: Vec<RoleIdx> = self
            .iter()
            .filter(|(_, role)| role.present)
            .map(|(idx, _)| idx)
            .collect();
        present.sort_by_key(|idx| self.get(*idx).map_or(u32::MAX, Role::input_order));
        self.present = present;
    }
}
