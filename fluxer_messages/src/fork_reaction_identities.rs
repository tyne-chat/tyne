// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: which of the viewer's identities (the account, its personas) reacted with an emoji, for messages
//! whose reactions upstream serves from its counters (tyne-chat/tyne#1134).
//!
//! Upstream's counters count reaction rows, and each persona's reaction is a row of its own, so the totals
//! need nothing from the fork. Upstream's viewer lookup finds a row by its whole key, though (message,
//! emoji, user), and the fork's `message_reactions` key has a seventh part, `persona_id` (`0` for the
//! account): on Postgres that lookup never finds a fork row. This module reads every row of the viewer
//! under the six-part key instead, one query per chunk of lookups as upstream's does, and fills `me`,
//! `me_root` and the viewer's own `persona_reactions` from what it finds.

use super::*;
use crate::types::{ApiMessageReactionResponse, ApiPersonaReactionEntry};

/// The viewer's reactions with one emoji name on one message.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ViewerIdentities {
    /// The viewer reacted as the account (`persona_id` 0, or a row from before personas).
    pub account: bool,
    /// The personas the viewer reacted as, in the order found.
    pub personas: Vec<i64>,
}

/// Keyed like upstream's viewer set: (message id, (emoji id, emoji name)).
pub type ViewerIdentityMap = HashMap<(i64, GroupKey), ViewerIdentities>;

impl CountStore {
    /// Upstream's `viewer_rows` for reactions, with the persona of each row the viewer has. `lookups` are
    /// upstream's: (message id, (emoji id, emoji name), viewer id).
    pub async fn viewer_identities(
        &self,
        channel_id: i64,
        bucket: i32,
        lookups: Vec<(i64, GroupKey, i64)>,
    ) -> anyhow::Result<ViewerIdentityMap> {
        if lookups.is_empty() {
            return Ok(HashMap::new());
        }
        let chunks = lookups
            .chunks(VIEWER_LOOKUP_CHUNK)
            .map(<[_]>::to_vec)
            .collect::<Vec<_>>();
        let found = stream::iter(chunks)
            .map(|chunk| async move {
                match self {
                    #[cfg(feature = "scylla")]
                    Self::Scylla(store) => store.fork_viewer_rows(channel_id, bucket, chunk).await,
                    Self::Postgres(store) => {
                        store.fork_viewer_rows(channel_id, bucket, chunk).await
                    }
                }
            })
            .buffer_unordered(4)
            .collect::<Vec<_>>()
            .await;
        let mut identities = HashMap::new();
        for rows in found {
            for (message_id, group, persona_id) in rows? {
                add_identity(&mut identities, (message_id, group), persona_id);
            }
        }
        Ok(identities)
    }
}

type ViewerRow = (i64, GroupKey, Option<i64>);

fn add_identity(identities: &mut ViewerIdentityMap, key: (i64, GroupKey), persona_id: Option<i64>) {
    let entry = identities.entry(key).or_default();
    match persona_id.filter(|id| *id != 0) {
        None => entry.account = true,
        Some(id) => {
            if !entry.personas.contains(&id) {
                entry.personas.push(id);
            }
        }
    }
}

/// The key of the viewer's reaction rows with one emoji name, without `persona_id`: the API keys a row by
/// all seven parts of `message_reactions`' primary key, so every persona's row continues this prefix.
fn viewer_row_prefix(
    channel_id: i64,
    bucket: i32,
    message_id: i64,
    emoji_id: i64,
    emoji_name: &str,
    user_id: i64,
) -> anyhow::Result<String> {
    postgres::kv_key(&[
        KeyPart::BigInt(channel_id),
        KeyPart::Number(bucket.into()),
        KeyPart::BigInt(message_id),
        KeyPart::BigInt(emoji_id),
        KeyPart::String(emoji_name),
        KeyPart::BigInt(user_id),
    ])
}

#[derive(Deserialize)]
struct KvViewerRow {
    message_id: i64,
    emoji_id: i64,
    emoji_name: String,
    persona_id: Option<i64>,
}

impl PostgresCountStore {
    async fn fork_viewer_rows(
        &self,
        channel_id: i64,
        bucket: i32,
        lookups: Vec<(i64, GroupKey, i64)>,
    ) -> anyhow::Result<Vec<ViewerRow>> {
        let prefixes = lookups
            .iter()
            .map(|(message_id, (emoji_id, emoji_name), user_id)| {
                viewer_row_prefix(
                    channel_id,
                    bucket,
                    *message_id,
                    *emoji_id,
                    emoji_name,
                    *user_id,
                )
            })
            .collect::<anyhow::Result<Vec<_>>>()?;
        let mut rows = Vec::new();
        for (_, row) in self
            .kv
            .fork_get_rows_under_prefixes(CountFamily::Reactions.rows_table(), &prefixes)
            .await?
        {
            let row: KvViewerRow = kv_decode(row)?;
            rows.push((
                row.message_id,
                (row.emoji_id, row.emoji_name),
                row.persona_id,
            ));
        }
        Ok(rows)
    }
}

#[cfg(feature = "scylla")]
#[derive(DeserializeRow)]
struct ScyllaForkViewerRow {
    message_id: i64,
    emoji_id: i64,
    emoji_name: String,
    persona_id: Option<i64>,
}

#[cfg(feature = "scylla")]
impl ScyllaCountStore {
    // Upstream's `stmt_viewer` already matches every row under the key prefix (persona_id is the last
    // clustering column) but does not select it. Not prepared ahead: Tyne runs on Postgres, and preparing
    // here would mean a field in upstream's struct.
    async fn fork_viewer_rows(
        &self,
        channel_id: i64,
        bucket: i32,
        lookups: Vec<(i64, GroupKey, i64)>,
    ) -> anyhow::Result<Vec<ViewerRow>> {
        let keys = lookups
            .into_iter()
            .map(|(message_id, (emoji_id, emoji_name), user_id)| {
                (message_id, emoji_id, emoji_name, user_id)
            })
            .collect::<Vec<_>>();
        let result = self
            .db
            .query_unpaged(
                "SELECT message_id, emoji_id, emoji_name, persona_id FROM message_reactions WHERE channel_id = ? AND bucket = ? AND (message_id, emoji_id, emoji_name, user_id) IN ?",
                (channel_id, bucket, keys),
            )
            .await?;
        let mut rows = Vec::new();
        for row in result.into_rows_result()?.rows::<ScyllaForkViewerRow>()? {
            let row = row?;
            rows.push((
                row.message_id,
                (row.emoji_id, row.emoji_name),
                row.persona_id,
            ));
        }
        Ok(rows)
    }
}

/// Fills `me_root` and the viewer's own `persona_reactions` on one message's counted reactions. A custom
/// emoji's reactions are one group whatever name each row stored (upstream's `group_counts`), so its
/// identities are merged by id; a Unicode emoji's by name.
pub fn apply_viewer_identities(
    reactions: &mut [ApiMessageReactionResponse],
    message_id: i64,
    identities: &ViewerIdentityMap,
) {
    for reaction in reactions.iter_mut() {
        let custom_id = reaction
            .emoji
            .id
            .as_deref()
            .and_then(|id| id.parse::<i64>().ok())
            .filter(|id| *id != 0);
        let mut account = false;
        let mut personas: Vec<i64> = Vec::new();
        for ((key_message_id, (emoji_id, emoji_name)), found) in identities {
            if *key_message_id != message_id {
                continue;
            }
            let same_emoji = match custom_id {
                Some(id) => *emoji_id == id,
                None => *emoji_id == 0 && *emoji_name == reaction.emoji.name,
            };
            if !same_emoji {
                continue;
            }
            account |= found.account;
            for persona_id in &found.personas {
                if !personas.contains(persona_id) {
                    personas.push(*persona_id);
                }
            }
        }
        personas.sort_unstable();
        reaction.me_root = account.then_some(true);
        reaction.persona_reactions = (!personas.is_empty()).then(|| {
            personas
                .into_iter()
                .map(|persona_id| ApiPersonaReactionEntry {
                    persona_id: persona_id.to_string(),
                    count: 1,
                    me: Some(true),
                })
                .collect()
        });
    }
}

#[cfg(test)]
#[path = "fork_reaction_identities_tests.rs"]
mod tests;
