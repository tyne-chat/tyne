// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: tests of what the fork adds to the branding form.

use super::*;
use crate::api::types::AppBrandingConfigResponse;
use fluxer_common::config::EnvMap;

/// The admin's configuration as the form needs it: served under `/admin`, the rest at upstream's
/// defaults. Built through `AdminConfig::from_env`, as upstream's own config tests build it, so a
/// field upstream adds to the config does not break this test (tyne-chat/tyne#959). The domain is
/// the one upstream's config tests use: the endpoints are derived from it.
fn admin_config() -> AdminConfig {
    AdminConfig::from_env(&EnvMap::from_pairs([
        ("FLUXER_ADMIN_SECRET_KEY_BASE", "secret"),
        ("FLUXER_DOMAIN", "chat.example.test"),
        ("FLUXER_ADMIN_BASE_PATH", "/admin"),
    ]))
    .expect("upstream's defaults and these settings make a valid admin configuration")
}

fn branding_form(desktop_app_prompt_enabled: bool) -> String {
    let app_public = AppPublicConfigResponse {
        branding: AppBrandingConfigResponse {
            desktop_app_prompt_enabled,
            ..Default::default()
        },
        ..Default::default()
    };
    let config_form = ConfigForm {
        csrf_token: "csrf",
        loaded: "",
    };
    branding_section(&admin_config(), config_form, &app_public, "example.test").into_string()
}

#[test]
fn the_branding_form_carries_the_desktop_app_prompt_switch() {
    let markup = branding_form(true);
    assert!(markup.contains(r#"name="app_desktop_app_prompt_enabled""#));
    assert!(markup.contains("Show desktop app prompt"));
}

#[test]
fn the_desktop_app_prompt_switch_shows_the_stored_setting() {
    let checked = |markup: &str| {
        let at = markup
            .find(r#"name="app_desktop_app_prompt_enabled""#)
            .expect("switch");
        let start = markup[..at].rfind("<input").expect("input start");
        let end = at + markup[at..].find('>').expect("input end");
        markup[start..end].contains("checked")
    };
    assert!(checked(&branding_form(true)));
    assert!(!checked(&branding_form(false)));
}
