// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the user agent of GIF search. Upstream's names Fluxer's bot and website, so KLIPY would
//! take Tyne's searches for Fluxer's (tyne-chat/tyne#1038). The other services send the same string
//! (`fluxer_common/js/fluxer-constants/src/ForkUserAgent.ts`).

pub(crate) const FORK_USER_AGENT: &str =
    "Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)";

#[cfg(test)]
mod tests {
    #[test]
    fn gif_search_identifies_as_tynebot() {
        assert_eq!(
            super::FORK_USER_AGENT,
            "Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)"
        );
    }
}
