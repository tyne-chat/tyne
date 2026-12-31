// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: how the memory the proxy may use is shared out (tyne-chat/tyne#885). Upstream counts what
//! images and videos take while they are worked on, and its caches; the files that wait for that,
//! the results on their way out and the uploads that pass through came on top. Here every share
//! comes out of one sum, the container's limit.
//!
//! What finds its share in use waits (`native_task_executor/fork_admission.rs`, `fork_inputs.rs`) or
//! goes to disk (`fork_disk_input.rs`).

use super::fork_inputs::{ForkInputs, InlineRoom};
use crate::{
    byte_budget::ByteBudget, byte_cache::ByteCacheSettings, config::Config,
    fork_disk_input::DiskInputs, media_limits::MediaLimits,
    server::native_task_executor::fork_most_for_a_job,
};

/// Shares are of this many parts.
const PARTS: usize = 128;
/// The program itself, thread stacks, buffers of connections, looking at files before they have a
/// turn, and what the allocator cannot use again at once.
const HEADROOM_PARTS: usize = 16;
/// Files that are worked on, and those kept for the next request.
const INPUT_PARTS: usize = 15;
const SOURCE_CACHE_PARTS: usize = 4;
/// Files that are part of a request or an answer of the API's, as text.
const INLINE_PARTS: usize = 4;
/// Uploads that pass through and are kept to be sent again.
const RELAY_PARTS: usize = 2;
/// Finished pictures, and those kept for the next request.
const OUTPUT_PARTS: usize = 11;
const OUTPUT_CACHE_PARTS: usize = 7;
/// With more memory than this only decoding gets more.
const MOST_SHARED_BYTES: usize = 16 << 30;

/// A larger file, or a larger part of its share, goes to disk. Most pictures in a chat are smaller.
const LARGE_FILE_BYTES: usize = 4 << 20;
const LARGE_FILE_DIVISOR: usize = 16;
/// No cached file takes more than this part of its cache.
const CACHE_ENTRY_DIVISOR: usize = 4;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::server) struct MemoryPlan {
    /// For decoding, scaling and encoding.
    pub(in crate::server) native: usize,
    inputs: usize,
    source_cache: usize,
    inline: usize,
    relay: usize,
    outputs: usize,
    output_cache: usize,
}

impl MemoryPlan {
    pub(in crate::server) fn new(limit: usize) -> Self {
        let shared = limit.min(MOST_SHARED_BYTES);
        let part = |parts: usize| shared / PARTS * parts;
        Self {
            native: limit
                - part(HEADROOM_PARTS + INPUT_PARTS + INLINE_PARTS + RELAY_PARTS + OUTPUT_PARTS),
            inputs: part(INPUT_PARTS),
            source_cache: part(SOURCE_CACHE_PARTS),
            inline: part(INLINE_PARTS),
            relay: part(RELAY_PARTS),
            outputs: part(OUTPUT_PARTS),
            output_cache: part(OUTPUT_CACHE_PARTS),
        }
    }

    /// Images are made smaller, and turned away, by what one job can have.
    pub(in crate::server) fn media_limits(&self) -> MediaLimits {
        MediaLimits::default_from_config()
            .with_native_memory_budget(fork_most_for_a_job(self.native))
    }

    pub(in crate::server) fn output_cache(&self, cfg: &Config) -> ByteCacheSettings {
        cache(cfg, self.output_cache)
    }

    pub(in crate::server) fn outputs(&self, cfg: &Config) -> ByteBudget {
        ByteBudget::new(self.outputs).fork_with_disk(public_disk(cfg, self.outputs))
    }

    pub(in crate::server) fn source_cache(&self, cfg: &Config) -> ByteCacheSettings {
        cache(cfg, self.source_cache)
    }

    pub(in crate::server) fn inputs(&self, cfg: &Config) -> ForkInputs {
        let budget = ByteBudget::new(self.inputs);
        let public = public_disk(cfg, self.inputs);
        let uploads = DiskInputs {
            most_bytes: cfg.upload_relay.spool_max_total_bytes,
            ..public.clone()
        };
        ForkInputs {
            public: budget.fork_with_disk(public),
            uploads: budget.fork_with_disk(uploads),
            inline: InlineRoom::new(self.inline),
        }
    }

    /// The configuration without room for more than its share of the uploads passing through. An
    /// upload there is no room for goes to disk, as upstream has it.
    pub(in crate::server) fn hold(&self, mut cfg: Config) -> Config {
        let total = &mut cfg.upload_relay.buffered_retry_total_bytes;
        *total = (*total).min(self.relay as u64);
        cfg
    }
}

/// Upstream's settings, no larger than the share.
fn cache(cfg: &Config, share: usize) -> ByteCacheSettings {
    ByteCacheSettings::clamped(
        cfg.media.transform_cache_capacity_bytes.min(share),
        cfg.media
            .transform_cache_max_entry_bytes
            .min(share / CACHE_ENTRY_DIVISOR),
        cfg.media.transform_cache_ttl_ms,
    )
}

/// The disk for what the public asks for, which leaves half of the space to uploads.
fn public_disk(cfg: &Config, share: usize) -> DiskInputs {
    DiskInputs {
        larger_than: LARGE_FILE_BYTES.min(share / LARGE_FILE_DIVISOR),
        directory: cfg.upload_relay.spool_dir.clone(),
        most_bytes: cfg.upload_relay.spool_max_total_bytes / 2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: usize = 1 << 20;

    #[test]
    fn the_shares_are_the_limit() {
        for limit in [512 * MIB, 2048 * MIB, 4096 * MIB, 64 << 30] {
            let plan = MemoryPlan::new(limit);
            let headroom =
                limit - (plan.native + plan.inputs + plan.inline + plan.relay + plan.outputs);
            assert_eq!(headroom, limit.min(MOST_SHARED_BYTES) / 8, "{limit}");
            assert!(plan.source_cache < plan.inputs && plan.output_cache < plan.outputs);
        }
    }

    #[test]
    fn production_can_decode_what_it_could() {
        let plan = MemoryPlan::new(2048 * MIB);
        assert_eq!(plan.native, 1280 * MIB);
        assert_eq!(plan.media_limits().native_memory_budget_bytes(), 1216 * MIB);
    }

    #[test]
    fn settings_are_kept_as_far_as_there_is_room() {
        let load = |settings: &[(&'static str, &'static str)]| {
            let secret = ("FLUXER_MEDIA_PROXY_SECRET_KEY", "secret");
            Config::load_from_iter(settings.iter().copied().chain([secret])).expect("valid")
        };
        const TOTAL: &str = "FLUXER_MEDIA_PROXY_UPLOAD_RELAY_BUFFERED_RETRY_TOTAL_BYTES";
        const EACH: &str = "FLUXER_MEDIA_PROXY_UPLOAD_RELAY_BUFFERED_RETRY_BYTES";
        let plan = MemoryPlan::new(2048 * MIB);
        let held = plan.hold(load(&[]));
        assert_eq!(held.upload_relay.buffered_retry_total_bytes, 32 << 20);
        let held = plan.hold(load(&[(TOTAL, "1048576"), (EACH, "1048576")]));
        assert_eq!(held.upload_relay.buffered_retry_total_bytes, 1 << 20);
    }
}
