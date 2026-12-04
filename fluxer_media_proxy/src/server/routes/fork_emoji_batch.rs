// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: many emoji stills in one answer (tyne-chat/tyne#1093).
//!
//! An emoji picker with an empty cache asks for a screen of stills, one request each: about 170 for
//! a page with what it fetches ahead. A still takes this service a few milliseconds, so the time is
//! the round trips. `GET /emojis/fork_batch?ids=1,2,3&size=48&quality=lossless` answers with the
//! stills of up to [`MAX_IDS`] emoji at once.
//!
//! Each still is exactly what `GET /emojis/<id>.webp` with the same parameters answers: this route
//! calls that handler, so the transform, its cache and its limits are the same. A still that is not
//! there, or that this service had no room to transform (it would have sent the stored original,
//! marked `no-store`), is left out with a status, and the client asks for it on its own later.
//!
//! The answer is `application/vnd.tyne.emoji-batch`:
//!
//! ```text
//! "TYEB" 0x01                      magic and version
//! u16                              number of entries, big-endian as every number here
//! per entry, in the order asked for:
//!   u64                            emoji id
//!   u8                             0 the still follows, 1 no such emoji, 2 not now
//!   u32                            length of the still, 0 unless the status is 0
//!   bytes                          the still
//! ```

use crate::{
    config::DeploymentMode,
    constants::AssetKind,
    server::{asset_path::parse_simple_asset_path, response::error::text, state::AppState, stored},
};
use axum::{
    Router,
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::Response,
    routing::get,
};
use futures_util::{StreamExt as _, stream};
use http_body_util::BodyExt as _;
use std::{collections::HashMap, sync::Arc};

const ROUTE: &str = "/emojis/fork_batch";
const CONTENT_TYPE: &str = "application/vnd.tyne.emoji-batch";
const MAGIC: &[u8] = b"TYEB\x01";
/// The emoji one request may name: more than a page of a picker with what it fetches ahead.
const MAX_IDS: usize = 256;
/// Stills made at once for one request, so that a batch takes no more of the transform places
/// than a client with a few connections does.
const CONCURRENCY: usize = 6;
/// A still larger than this is left for a request of its own: a stored original passed through as
/// it is, not a rendition.
const MAX_STILL_BYTES: usize = 256 * 1024;
/// The stills of one answer together; what would go over is left out as "not now".
const MAX_ANSWER_BYTES: usize = 8 * 1024 * 1024;

const STATUS_OK: u8 = 0;
const STATUS_NOT_FOUND: u8 = 1;
const STATUS_NOT_NOW: u8 = 2;

pub(in crate::server) fn with_routes(router: Router<Arc<AppState>>) -> Router<Arc<AppState>> {
    router.route(ROUTE, get(batch_handler))
}

struct Entry {
    id: u64,
    status: u8,
    still: Vec<u8>,
}

async fn batch_handler(
    State(app): State<Arc<AppState>>,
    Query(mut params): Query<HashMap<String, String>>,
) -> Response {
    // As for a single emoji: the modes that serve no stored media have no such route.
    if matches!(app.cfg.mode, DeploymentMode::Relay | DeploymentMode::Static) {
        return text(StatusCode::NOT_FOUND, "Not Found");
    }
    let Some(ids) = params.remove("ids").as_deref().and_then(parse_ids) else {
        return text(StatusCode::BAD_REQUEST, "Bad Request");
    };
    // Stills only: an animated rendition is tens of times larger and slower to make.
    if params.contains_key("animated") || params.contains_key("original") {
        return text(StatusCode::BAD_REQUEST, "Bad Request");
    }
    let params = Arc::new(params);
    let mut entries: Vec<Entry> = stream::iter(ids)
        .map(|id| {
            let app = Arc::clone(&app);
            let params = Arc::clone(&params);
            async move { still(&app, id, &params).await }
        })
        .buffered(CONCURRENCY)
        .collect()
        .await;
    let mut total = 0usize;
    for entry in &mut entries {
        total += entry.still.len();
        if total > MAX_ANSWER_BYTES {
            entry.status = STATUS_NOT_NOW;
            entry.still = Vec::new();
        }
    }
    let mut body = Vec::with_capacity(
        MAGIC.len() + 2 + entries.iter().map(|e| 13 + e.still.len()).sum::<usize>(),
    );
    body.extend_from_slice(MAGIC);
    body.extend_from_slice(&(entries.len() as u16).to_be_bytes());
    for entry in &entries {
        body.extend_from_slice(&entry.id.to_be_bytes());
        body.push(entry.status);
        body.extend_from_slice(&(entry.still.len() as u32).to_be_bytes());
        body.extend_from_slice(&entry.still);
    }
    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(CONTENT_TYPE));
    // Each still is cached by its own key on the client; the batch as a whole is not for reuse.
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// The ids of `ids=1,2,3`: 1 to [`MAX_IDS`] of them, each once, in the order given.
fn parse_ids(raw: &str) -> Option<Vec<u64>> {
    let mut ids = Vec::new();
    for part in raw.split(',') {
        if part.is_empty() || part.len() > 20 || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let id = part.parse::<u64>().ok()?;
        if !ids.contains(&id) {
            ids.push(id);
        }
        if ids.len() > MAX_IDS {
            return None;
        }
    }
    (!ids.is_empty()).then_some(ids)
}

/// The still `GET /emojis/<id>.webp` answers with these parameters, or why it is left out.
async fn still(app: &Arc<AppState>, id: u64, params: &HashMap<String, String>) -> Entry {
    let left_out = |status| Entry {
        id,
        status,
        still: Vec::new(),
    };
    let Some(asset) = parse_simple_asset_path(&format!("/emojis/{id}.webp"), AssetKind::Emoji)
    else {
        return left_out(STATUS_NOT_FOUND);
    };
    let response =
        stored::serve_asset_image(app, Method::GET, asset, params, &HeaderMap::new()).await;
    if response.status() == StatusCode::NOT_FOUND {
        return left_out(STATUS_NOT_FOUND);
    }
    // An answer marked `no-store` is the stored original, sent because there was no room to
    // transform it now.
    let not_to_keep = response
        .headers()
        .get(header::CACHE_CONTROL)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("no-store"));
    if response.status() != StatusCode::OK || not_to_keep {
        return left_out(STATUS_NOT_NOW);
    }
    match response.into_body().collect().await {
        Ok(collected) => {
            let still = collected.to_bytes();
            if still.is_empty() || still.len() > MAX_STILL_BYTES {
                left_out(STATUS_NOT_NOW)
            } else {
                Entry {
                    id,
                    status: STATUS_OK,
                    still: still.to_vec(),
                }
            }
        }
        Err(_) => left_out(STATUS_NOT_NOW),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::Config, test_fixtures::synthetic_png};

    async fn app_with_emoji(ids: &[u64]) -> (tempfile::TempDir, Arc<AppState>) {
        app_in_mode(DeploymentMode::Mp, ids).await
    }

    async fn app_in_mode(mode: DeploymentMode, ids: &[u64]) -> (tempfile::TempDir, Arc<AppState>) {
        let tmp = tempfile::tempdir().expect("temp storage root");
        let storage_root = tmp.path().canonicalize().expect("canonical storage root");
        let mut config = Config::load_from_iter([
            (
                "FLUXER_MEDIA_PROXY_SECRET_KEY".to_owned(),
                "secret".to_owned(),
            ),
            (
                "FLUXER_MEDIA_PROXY_STORAGE_ROOT".to_owned(),
                storage_root.display().to_string(),
            ),
        ])
        .expect("emoji batch config");
        config.mode = mode;
        let app = Arc::new(AppState::for_tests(config));
        for id in ids {
            app.store
                .write_object(
                    &app.cfg.storage.bucket_cdn,
                    &format!("emojis/{id}"),
                    &synthetic_png(96, 96),
                    "image/png",
                )
                .await
                .expect("stored emoji");
        }
        (tmp, app)
    }

    async fn batch(app: &Arc<AppState>, query: &[(&str, &str)]) -> Response {
        let params = query
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        batch_handler(State(Arc::clone(app)), Query(params)).await
    }

    async fn body_of(response: Response) -> Vec<u8> {
        response
            .into_body()
            .collect()
            .await
            .expect("batch body")
            .to_bytes()
            .to_vec()
    }

    /// The entries of an answer: id, status and still.
    fn entries(body: &[u8]) -> Vec<(u64, u8, Vec<u8>)> {
        assert_eq!(MAGIC, &body[..MAGIC.len()]);
        let mut at = MAGIC.len();
        let count = u16::from_be_bytes(body[at..at + 2].try_into().unwrap()) as usize;
        at += 2;
        let mut out = Vec::new();
        for _ in 0..count {
            let id = u64::from_be_bytes(body[at..at + 8].try_into().unwrap());
            let status = body[at + 8];
            let len = u32::from_be_bytes(body[at + 9..at + 13].try_into().unwrap()) as usize;
            at += 13;
            out.push((id, status, body[at..at + len].to_vec()));
            at += len;
        }
        assert_eq!(body.len(), at, "nothing after the last entry");
        out
    }

    #[test]
    fn ids_are_one_to_256_snowflakes_each_once() {
        assert_eq!(Some(vec![3, 1, 2]), parse_ids("3,1,2,1"));
        assert_eq!(None, parse_ids(""));
        assert_eq!(None, parse_ids("1,,2"));
        assert_eq!(None, parse_ids("1,x"));
        assert_eq!(None, parse_ids("123456789012345678901"));
        let many = |count: usize| {
            (1..=count)
                .map(|id| id.to_string())
                .collect::<Vec<_>>()
                .join(",")
        };
        assert_eq!(MAX_IDS, parse_ids(&many(MAX_IDS)).unwrap().len());
        assert_eq!(None, parse_ids(&many(MAX_IDS + 1)));
    }

    #[tokio::test]
    async fn a_batch_holds_the_stills_the_single_route_answers_in_the_order_asked() {
        let (_tmp, app) = app_with_emoji(&[11, 22]).await;
        let query = [
            ("ids", "22,404,11"),
            ("size", "48"),
            ("quality", "lossless"),
        ];
        let response = batch(&app, &query).await;
        assert_eq!(StatusCode::OK, response.status());
        assert_eq!(
            CONTENT_TYPE,
            response.headers().get(header::CONTENT_TYPE).unwrap()
        );
        let answered = entries(&body_of(response).await);
        assert_eq!(
            vec![(22, STATUS_OK), (404, STATUS_NOT_FOUND), (11, STATUS_OK)],
            answered
                .iter()
                .map(|(id, status, _)| (*id, *status))
                .collect::<Vec<_>>()
        );
        assert!(answered[1].2.is_empty());

        // The same bytes as a request for that emoji alone.
        let single_params: HashMap<String, String> = query[1..]
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        for (id, _, still) in [&answered[0], &answered[2]] {
            let asset = parse_simple_asset_path(&format!("/emojis/{id}.webp"), AssetKind::Emoji)
                .expect("emoji path");
            let single = stored::serve_asset_image(
                &app,
                Method::GET,
                asset,
                &single_params,
                &HeaderMap::new(),
            )
            .await;
            assert_eq!(StatusCode::OK, single.status());
            assert_eq!(&body_of(single).await, still);
            assert_eq!(b"RIFF", &still[..4]);
            assert_eq!(b"WEBP", &still[8..12]);
        }
    }

    // Production runs in upload mode, which serves stored media too.
    #[tokio::test]
    async fn the_route_is_there_in_the_modes_that_serve_stored_media() {
        for (mode, expected) in [
            (DeploymentMode::Mp, StatusCode::OK),
            (DeploymentMode::Upload, StatusCode::OK),
            (DeploymentMode::Relay, StatusCode::NOT_FOUND),
            (DeploymentMode::Static, StatusCode::NOT_FOUND),
        ] {
            let (_tmp, app) = app_in_mode(mode, &[11]).await;
            let response = batch(&app, &[("ids", "11"), ("size", "48")]).await;
            assert_eq!(expected, response.status(), "{mode:?}");
        }
    }

    #[tokio::test]
    async fn a_batch_refuses_animated_renditions_and_bad_ids() {
        let (_tmp, app) = app_with_emoji(&[11]).await;
        for query in [
            vec![("ids", "11"), ("animated", "true")],
            vec![("ids", "11"), ("original", "true")],
            vec![("ids", "eleven")],
            vec![("size", "48")],
        ] {
            assert_eq!(
                StatusCode::BAD_REQUEST,
                batch(&app, &query).await.status(),
                "{query:?}"
            );
        }
    }
}
