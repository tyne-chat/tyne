// SPDX-License-Identifier: AGPL-3.0-or-later

use super::{MediaFailure, MediaInput, MediaInputLimit, load_media_input};
use crate::{
    media_process::{self, MediaError},
    metrics, mime,
    server::{state::AppState, transform::execution::deadline_instant},
    upload_relay::SpoolReservation,
};
use bytes::Bytes;
use memmap2::Mmap;

// Fork imports.
use super::fork_busy::{failure_of_job, without_stripper};
use crate::{media_process::AvWork, server::fork_inputs::hold_output};

const AV_STRIP_TIMEOUT_MS: i64 = 10 * 60 * 1000;
const AUDIO_DURATION_TIMEOUT_MS: i64 = 5_000;

pub(in crate::server) struct StrippedMedia {
    pub(in crate::server) data: Bytes,
    pub(in crate::server) content_type: String,
    pub(in crate::server) dimensions: Option<(u32, u32)>,
}

struct StrippedFile {
    map: Mmap,
    _reservation: SpoolReservation,
}

impl AsRef<[u8]> for StrippedFile {
    fn as_ref(&self) -> &[u8] {
        &self.map
    }
}

pub(in crate::server) fn normalize_content_type(content_type: &str) -> String {
    content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

fn strip_failure(error: &anyhow::Error) -> MediaFailure {
    // Fork: it has not been tried, or the file can never be stripped (fork_busy.rs).
    if let Some(failure) = failure_of_job(error) {
        return failure;
    }
    match error.downcast_ref::<MediaError>() {
        Some(MediaError::UnsupportedMediaType) => MediaFailure::StripUnsupportedType,
        Some(MediaError::RequestTimeout) => MediaFailure::StripTimeout,
        _ => MediaFailure::StripFailed {
            detail: format!("{error:?}"),
        },
    }
}

pub(in crate::server) async fn strip_media(
    app: &AppState,
    input: MediaInput,
    content_type: Option<String>,
) -> Result<StrippedMedia, MediaFailure> {
    let input = load_media_input(app, input, MediaInputLimit::INTERNAL_REQUEST).await?;
    strip_loaded_media(app, input.data, content_type).await
}

pub(in crate::server) async fn strip_loaded_media(
    app: &AppState,
    data: Bytes,
    content_type: Option<String>,
) -> Result<StrippedMedia, MediaFailure> {
    let content_type = match content_type {
        Some(content_type) => normalize_content_type(&content_type),
        None => mime::sniff(&data).mime.to_owned(),
    };
    match mime::category(&content_type) {
        Some(mime::Category::Image) => strip_image(app, data).await,
        Some(mime::Category::Video | mime::Category::Audio) => {
            strip_av(app, data, content_type).await
        }
        None => Err(MediaFailure::StripUnsupportedType),
    }
}

async fn strip_image(app: &AppState, data: Bytes) -> Result<StrippedMedia, MediaFailure> {
    if !media_process::strips_image(mime::sniff(&data).mime) {
        return Err(without_stripper(&data));
    }
    let runtime = app.media.transforms();
    let deadline_ms = runtime.transform_deadline_ms();
    let media_limits = runtime.limits();
    let cost_data = data.clone();
    // Fork: the result is held in the share of memory that files have (server/fork_inputs.rs).
    let budget = app.media.fork_inputs().budget().clone();
    runtime
        .tasks()
        .run_native(
            deadline_instant(deadline_ms),
            // Fork: a strip needs other amounts than `/_metadata` (tyne-chat/tyne#885).
            move || Ok(media_process::fork_strip_cost(&cost_data, &media_limits)?),
            move || {
                // Fork: also one that is too large to decode.
                let stripped = media_process::fork_strip_image(&data, &media_limits, deadline_ms)?;
                Ok(StrippedMedia {
                    data: hold_output(&budget, stripped.bytes)?,
                    content_type: stripped.content_type.to_owned(),
                    dimensions: Some((stripped.width, stripped.height)),
                })
            },
        )
        .await
        .map_err(|error| strip_failure(&error))
}

async fn strip_av(
    app: &AppState,
    data: Bytes,
    content_type: String,
) -> Result<StrippedMedia, MediaFailure> {
    let container =
        media_process::av_container(&content_type).ok_or(MediaFailure::StripUnsupportedType)?;
    let spool_dir = app.cfg.upload_relay.spool_dir.clone();
    let spool_max_total_bytes = app.cfg.upload_relay.spool_max_total_bytes;
    let runtime = app.media.transforms();
    let media_limits = runtime.limits();
    let deadline_ms = metrics::now_ms() + AV_STRIP_TIMEOUT_MS;
    // Fork: a job that grows (tyne-chat/tyne#885).
    let cost_data = data.clone();
    let cost = move || media_process::av_job_cost(&cost_data, AvWork::Remux);
    let (reservation, output) = runtime
        .tasks()
        .run_native(
            deadline_instant(Some(deadline_ms)),
            move || Ok(cost()?),
            move || {
                let Some(reservation) =
                    SpoolReservation::try_new(data.len() as u64, spool_max_total_bytes)
                else {
                    return Ok(Err(MediaFailure::StripSpoolExhausted));
                };
                let output = match tempfile::NamedTempFile::new_in(&spool_dir) {
                    Ok(output) => output,
                    Err(error) => {
                        return Ok(Err(MediaFailure::StripFailed {
                            detail: format!("spool file: {error}"),
                        }));
                    }
                };
                // Fork: retries without the cover when the container cannot hold it
                // (tyne-chat/tyne#873).
                media_process::fork_strip_av_metadata(
                    &data,
                    container,
                    output.path(),
                    &media_limits,
                    Some(deadline_ms),
                )?;
                // Fork: repair MP3 frames Chromium cannot decode (tyne-chat/tyne#245).
                media_process::fork_repair_stripped_mp3(container, output.path());
                Ok(Ok((reservation, output)))
            },
        )
        .await
        .map_err(|error| strip_failure(&error))??;
    let map =
        unsafe { Mmap::map(output.as_file()) }.map_err(|error| MediaFailure::StripFailed {
            detail: format!("map stripped output: {error}"),
        })?;
    drop(output);
    Ok(StrippedMedia {
        data: Bytes::from_owner(StrippedFile {
            map,
            _reservation: reservation,
        }),
        content_type,
        dimensions: None,
    })
}

pub(in crate::server) async fn probe_audio_duration(
    app: &AppState,
    input: MediaInput,
) -> Result<Option<f64>, MediaFailure> {
    let input = load_media_input(app, input, MediaInputLimit::INTERNAL_REQUEST).await?;
    let deadline_ms = metrics::now_ms() + AUDIO_DURATION_TIMEOUT_MS;
    let data = input.data;
    // Fork: a job that grows (tyne-chat/tyne#885).
    let cost_data = data.clone();
    let cost = move || media_process::av_job_cost(&cost_data, AvWork::Metadata);
    app.media
        .transforms()
        .tasks()
        .run_native(
            deadline_instant(Some(deadline_ms)),
            move || Ok(cost()?),
            move || {
                Ok(media_process::audio_duration_seconds(
                    &data,
                    Some(deadline_ms),
                )?)
            },
        )
        .await
        .map_err(|error| strip_failure(&error))
}
