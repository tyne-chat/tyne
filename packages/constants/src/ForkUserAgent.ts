// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: the user agent Tyne's server sends to other sites: link previews, proxied media, GIF search
// and the breached-password check. Upstream's names Fluxer's bot and website, so every site Tyne
// fetches from would take Tyne for Fluxer (tyne-chat/tyne#1038). The Rust services send the same
// string, from fork_user_agent.rs in fluxer_unfurl, fluxer_media_proxy and fluxer_gifs.
export const FORK_USER_AGENT = 'Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)';
