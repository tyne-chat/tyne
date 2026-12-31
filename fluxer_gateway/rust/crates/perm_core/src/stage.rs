// SPDX-License-Identifier: AGPL-3.0-or-later

use crate::flags::Permissions;

// Fork: the lines that begin with //@ are a proof about this code. After a change to either, run
// `fluxer_gateway/formal/run.sh verus` (ten seconds; formal/verus/README.md).

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub struct Stage {
    allow: Permissions,
    deny: Permissions,
}

impl Stage {
    pub const IDENTITY: Stage = Stage {
        allow: Permissions::empty(),
        deny: Permissions::empty(),
    };

    pub const fn new(allow: Permissions, deny: Permissions) -> Stage {
        //@ ensures r == (Stage { allow, deny }),
        Stage { allow, deny }
    }

    pub const fn allow(self) -> Permissions {
        //@ ensures r == self.allow,
        self.allow
    }

    pub const fn deny(self) -> Permissions {
        //@ ensures r == self.deny,
        self.deny
    }

    pub fn apply(self, permissions: Permissions) -> Permissions {
        //@ ensures r == applied(self.allow, self.deny, permissions),
        (permissions & !self.deny) | self.allow
    }

    pub fn then(self, next: Stage) -> Stage {
        //@ ensures r == then(self, next),
        Stage {
            deny: self.deny | next.deny,
            allow: (self.allow & !next.deny) | next.allow,
        }
    }

    pub fn fold<I>(stages: I) -> Stage
    where
        I: IntoIterator<Item = Stage>,
    {
        stages
            .into_iter()
            .fold(Stage::IDENTITY, |acc, stage| acc.then(stage))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub struct Grant {
    allow: Permissions,
    deny: Permissions,
}

impl Grant {
    pub const NONE: Grant = Grant {
        allow: Permissions::empty(),
        deny: Permissions::empty(),
    };

    pub const fn new(allow: Permissions, deny: Permissions) -> Grant {
        //@ ensures r == (Grant { allow, deny }),
        Grant { allow, deny }
    }

    pub const fn allow(self) -> Permissions {
        //@ ensures r == self.allow,
        self.allow
    }

    pub const fn deny(self) -> Permissions {
        //@ ensures r == self.deny,
        self.deny
    }

    pub fn merge(self, other: Grant) -> Grant {
        //@ ensures r == both(self, other),
        Grant {
            allow: self.allow | other.allow,
            deny: self.deny | other.deny,
        }
    }

    pub const fn as_stage(self) -> Stage {
        //@ ensures r == (Stage { allow: self.allow, deny: self.deny }),
        Stage {
            allow: self.allow,
            deny: self.deny,
        }
    }
}
