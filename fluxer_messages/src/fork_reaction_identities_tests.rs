// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: tests of the viewer's own identities on counted reactions (tyne-chat/tyne#1134).

use super::*;
use crate::types::ApiReactionEmojiResponse;

fn reaction(id: Option<&str>, name: &str, count: i32) -> ApiMessageReactionResponse {
    ApiMessageReactionResponse {
        me_root: None,
        persona_reactions: None,
        emoji: ApiReactionEmojiResponse {
            id: id.map(str::to_owned),
            name: name.to_owned(),
            animated: None,
        },
        count,
        me: false,
    }
}

fn persona_ids(reaction: &ApiMessageReactionResponse) -> Vec<String> {
    reaction
        .persona_reactions
        .as_ref()
        .map(|list| list.iter().map(|p| p.persona_id.clone()).collect())
        .unwrap_or_default()
}

#[test]
fn persona_zero_and_a_missing_persona_are_the_account() {
    let mut map = ViewerIdentityMap::new();
    add_identity(&mut map, (1, (0, "heart".to_owned())), Some(0));
    add_identity(&mut map, (1, (0, "star".to_owned())), None);
    add_identity(&mut map, (1, (0, "heart".to_owned())), Some(77));
    add_identity(&mut map, (1, (0, "heart".to_owned())), Some(77));
    assert_eq!(
        map[&(1, (0, "heart".to_owned()))],
        ViewerIdentities {
            account: true,
            personas: vec![77],
        }
    );
    assert!(map[&(1, (0, "star".to_owned()))].account);
}

#[test]
fn a_reaction_only_as_personas_is_not_the_accounts() {
    let mut map = ViewerIdentityMap::new();
    add_identity(&mut map, (1, (0, "heart".to_owned())), Some(30));
    add_identity(&mut map, (1, (0, "heart".to_owned())), Some(20));
    let mut reactions = vec![reaction(None, "heart", 5)];
    apply_viewer_identities(&mut reactions, 1, &map);
    assert_eq!(reactions[0].me_root, None);
    assert_eq!(persona_ids(&reactions[0]), vec!["20", "30"]);
    for entry in reactions[0].persona_reactions.as_ref().unwrap() {
        assert_eq!(entry.count, 1);
        assert_eq!(entry.me, Some(true));
    }
    assert_eq!(reactions[0].count, 5, "the total stays upstream's");
}

#[test]
fn a_custom_emoji_merges_every_name_it_was_stored_under() {
    let mut map = ViewerIdentityMap::new();
    add_identity(&mut map, (1, (9, "blob".to_owned())), Some(0));
    add_identity(&mut map, (1, (9, "blob_renamed".to_owned())), Some(40));
    let mut reactions = vec![reaction(Some("9"), "blob", 2)];
    apply_viewer_identities(&mut reactions, 1, &map);
    assert_eq!(reactions[0].me_root, Some(true));
    assert_eq!(persona_ids(&reactions[0]), vec!["40"]);
}

#[test]
fn other_messages_and_other_emojis_are_left_alone() {
    let mut map = ViewerIdentityMap::new();
    add_identity(&mut map, (2, (0, "heart".to_owned())), Some(50));
    add_identity(&mut map, (1, (0, "star".to_owned())), Some(0));
    let mut reactions = vec![reaction(None, "heart", 1), reaction(Some("0"), "heart", 1)];
    apply_viewer_identities(&mut reactions, 1, &map);
    for reaction in &reactions {
        assert_eq!(reaction.me_root, None);
        assert!(reaction.persona_reactions.is_none());
    }
}

#[test]
fn the_viewer_prefix_continues_into_every_persona_row_and_upstreams_key_misses_them() {
    let prefix = viewer_row_prefix(5, 3, 10, 0, "heart", 7).unwrap();
    for persona_id in [0, 42] {
        let row_key = postgres::kv_key(&[
            KeyPart::BigInt(5),
            KeyPart::Number(3),
            KeyPart::BigInt(10),
            KeyPart::BigInt(0),
            KeyPart::String("heart"),
            KeyPart::BigInt(7),
            KeyPart::BigInt(persona_id),
        ])
        .unwrap();
        assert!(row_key.starts_with(&format!("{prefix}\u{1f}")));
        assert_ne!(
            row_key, prefix,
            "upstream's exact six-part key never finds a fork row"
        );
    }
    let other_user = viewer_row_prefix(5, 3, 10, 0, "heart", 70).unwrap();
    assert!(!other_user.starts_with(&format!("{prefix}\u{1f}")));
    assert!(!format!("{other_user}\u{1f}").starts_with(&format!("{prefix}\u{1f}")));
}
