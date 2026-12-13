// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the user agent of proxied media fetches. Upstream's names Fluxer's bot and website, so
//! every site Tyne proxies media from would take Tyne for Fluxer (tyne-chat/tyne#1038). The other
//! services send the same string (`fluxer_common/js/fluxer-constants/src/ForkUserAgent.ts`).

pub(crate) const FORK_USER_AGENT: &str =
    "Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)";

#[cfg(test)]
mod tests {
    #[test]
    fn proxied_media_fetches_identify_as_tynebot() {
        assert_eq!(
            super::FORK_USER_AGENT,
            "Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)"
        );
    }
}
