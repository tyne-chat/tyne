// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the JSON the web and native parsers hand to the apps names a mention's persona.

use fluxer_markdown_parser::ParserFlags;

fn json(input: &str) -> String {
    fluxer_markdown_parser::parse_markdown_json(input, ParserFlags::ALL, "").expect("parses")
}

#[test]
fn a_persona_mention_carries_its_persona_id() {
    let out = json("hi <@123456:789012>");
    assert!(
        out.contains(r#"{"kind":"User","id":"123456","personaId":"789012"}"#),
        "{out}"
    );
}

#[test]
fn a_plain_user_mention_has_no_persona_id() {
    let out = json("hi <@123456>");
    assert!(out.contains(r#"{"kind":"User","id":"123456"}"#), "{out}");
    assert!(!out.contains("personaId"), "{out}");
}

fn mention_tokens(input: &str) -> Vec<fluxer_markdown_parser::refs::MentionRef> {
    fluxer_markdown_parser::analyze_markdown(
        input,
        ParserFlags::ALL,
        fluxer_markdown_parser::EmojiContext::default(),
        Some(fluxer_markdown_parser::SpanUnits::Utf16),
    )
    .mention_tokens
}

#[test]
fn analysis_names_the_persona_of_each_mention() {
    let tokens = mention_tokens("<@1> then <@2:abc_-9> `<@3:4>`");
    let found: Vec<_> = tokens
        .iter()
        .map(|token| (token.id.as_deref(), token.persona_id.as_deref()))
        .collect();
    assert_eq!(found, [(Some("1"), None), (Some("2"), Some("abc_-9"))]);
}

#[test]
fn a_plain_mention_token_has_no_persona_in_json() {
    let out = serde_json::to_string(&mention_tokens("<@1>")).expect("serialises");
    assert!(!out.contains("persona_id"), "{out}");
    let out = serde_json::to_string(&mention_tokens("<@1:2>")).expect("serialises");
    assert!(out.contains(r#""persona_id":"2""#), "{out}");
}
