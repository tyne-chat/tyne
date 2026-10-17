// SPDX-License-Identifier: AGPL-3.0-or-later

use fluxer_markdown_parser::refs::{ContentRefs, collect_refs};
use fluxer_markdown_parser::{
    EmojiContext, MarkdownParser, ParserFlags, SpanUnits, analyze_markdown,
};
use std::collections::HashSet;

// Fork imports.

use fluxer_markdown_parser::Node;
use fluxer_markdown_parser::ast::MentionKind;

#[derive(Clone, Debug, Default, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct MessageMentions {
    pub users: HashSet<i64>,
    pub roles: HashSet<i64>,
    pub channels: HashSet<i64>,
    #[serde(default)]
    pub everyone: bool,
    #[serde(default)]
    pub here: bool,
    // Fork: the (account, persona) pairs of `<@user:persona>` mentions. Each one's
    // account is in `users` too.
    #[serde(default)]
    pub personas: HashSet<(i64, i64)>,
}

impl MessageMentions {
    pub fn is_empty(&self) -> bool {
        self.users.is_empty()
            && self.roles.is_empty()
            && self.channels.is_empty()
            && !self.everyone
            && !self.here
    }

    pub fn from_refs(refs: &ContentRefs) -> Self {
        Self {
            // Fork: filled from the parsed nodes by `extract_mentions_from_markdown`.
            personas: HashSet::new(),
            users: parse_ids(&refs.mentions.users),
            roles: parse_ids(&refs.mentions.roles),
            channels: parse_ids(&refs.mentions.channels),
            everyone: refs.mentions.everyone,
            here: refs.mentions.here,
        }
    }
}

pub fn extract_mentions_from_markdown(input: Option<&str>) -> MessageMentions {
    let Some(input) = input else {
        return MessageMentions::default();
    };
    if input.is_empty() || !may_contain_mention(input) {
        return MessageMentions::default();
    }
    let mut parser = MarkdownParser::new(ParserFlags::ALL, EmojiContext::default());
    let Ok(nodes) = parser.parse(input) else {
        return MessageMentions::default();
    };
    let mut mentions = MessageMentions::from_refs(&collect_refs(&nodes));
    mentions.personas = fork_persona_pairs(&nodes);
    mentions
}

pub fn analyze_content(input: &str, flags: u32, spans: bool, link_bases: &[String]) -> ContentRefs {
    let units = spans.then_some(SpanUnits::Utf16);
    let context = EmojiContext::with_link_bases(link_bases.iter().map(String::as_str));
    analyze_markdown(input, flags, context, units)
}

pub fn extend_mentions_from_markdown(input: Option<&str>, mentions: &mut MessageMentions) {
    let extracted = extract_mentions_from_markdown(input);
    mentions.users.extend(extracted.users);
    mentions.roles.extend(extracted.roles);
    mentions.channels.extend(extracted.channels);
    mentions.everyone = mentions.everyone || extracted.everyone;
    mentions.here = mentions.here || extracted.here;
    mentions.personas.extend(extracted.personas);
}

fn may_contain_mention(input: &str) -> bool {
    let bytes = input.as_bytes();
    bytes.iter().enumerate().any(|(index, byte)| match byte {
        b'<' => matches!(bytes.get(index + 1), Some(b'@' | b'#')),
        b'@' => {
            let rest = &bytes[index..];
            rest.starts_with(b"@everyone") || rest.starts_with(b"@here")
        }
        _ => false,
    })
}

fn parse_ids(ids: &[String]) -> HashSet<i64> {
    ids.iter()
        .filter_map(|id| id.parse::<i64>().ok())
        .filter(|id| *id != 0)
        .collect()
}

// Fork: the (account, persona) pairs of the `<@user:persona>` mentions in a parse,
// walked as upstream's `collect_refs` walks it for the accounts.
fn fork_persona_pairs(nodes: &[Node]) -> HashSet<(i64, i64)> {
    let mut pairs = HashSet::new();
    for node in nodes {
        collect_fork_persona_pairs(node, &mut pairs);
    }
    pairs
}

fn collect_fork_persona_pairs(node: &Node, pairs: &mut HashSet<(i64, i64)>) {
    match node {
        Node::Mention {
            kind: MentionKind::User { id, persona_id },
            ..
        } => insert_persona(id, persona_id.as_deref(), pairs),
        Node::Link { text, .. } => {
            if let Some(text) = text {
                collect_fork_persona_pairs(text, pairs);
            }
        }
        Node::List { items, .. } => {
            for item in items {
                for child in &item.children {
                    collect_fork_persona_pairs(child, pairs);
                }
            }
        }
        Node::Table { header, rows, .. } => {
            collect_fork_persona_pairs(header, pairs);
            for row in rows {
                collect_fork_persona_pairs(row, pairs);
            }
        }
        _ => {
            for child in node.children().unwrap_or_default() {
                collect_fork_persona_pairs(child, pairs);
            }
        }
    }
}

// Fork: a persona mention whose IDs are not both numbers and not zero names no
// persona, as `parse_ids` drops such an account.
fn insert_persona(id: &str, persona_id: Option<&str>, target: &mut HashSet<(i64, i64)>) {
    if let (Ok(id), Some(Ok(persona_id))) = (id.parse::<i64>(), persona_id.map(str::parse::<i64>))
        && id != 0
        && persona_id != 0
    {
        target.insert((id, persona_id));
    }
}
