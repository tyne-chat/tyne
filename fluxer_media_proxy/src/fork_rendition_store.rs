// SPDX-License-Identifier: AGPL-3.0-or-later
//! Fork: finished renditions of image assets, kept on the proxy's disk (tyne-chat/tyne#1096).
//!
//! The proxy makes a rendition (an emoji at 48 px, an avatar at 80 px) when it is asked for and
//! remembers it in memory for a couple of minutes. Upstream expects a CDN in front to remember
//! it for longer; without one, every device that fills its cache has the proxy make the same few
//! thousand images again, and when more of them wait than it admits, it answers with the stored
//! original instead.
//!
//! With `FLUXER_FORK_RENDITION_STORE_DIR` set, the work of an asset transform goes through
//! [`through`]: a rendition made before is read from that folder, and a new one is written to
//! it. The in-memory cache, the sharing of one transform among the requests waiting for it and
//! the answer are upstream's, unchanged. Without the variable nothing is stored.
//!
//! - Only assets (`asset:` cache keys: emoji, stickers, avatars, icons, banners). Their key holds
//!   the SHA-256 of the stored original and every parameter of the transform, so an entry never
//!   goes stale, and the proxy still reads the original for each request before it gets here: an
//!   asset that was deleted is answered with Not Found as before, whatever the folder holds.
//!   Attachments and external media have keys upstream can answer from without reading the
//!   source, so keeping those would serve a deleted file.
//! - An entry nobody asked for in [`IDLE_LIFETIME`] is deleted, so the rendition of a deleted
//!   image does not stay on the disk for good. Above `FLUXER_FORK_RENDITION_STORE_MAX_BYTES`
//!   (default [`DEFAULT_MAX_BYTES`]) the entries asked for longest ago go first.
//! - Nothing here fails a request: an entry that cannot be read is made again, one that cannot
//!   be written is not kept.
use crate::media_process::MediaBytes;
use sha2::{Digest, Sha256};
use std::{
    future::Future,
    path::{Path, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime},
};

const DIR_VAR: &str = "FLUXER_FORK_RENDITION_STORE_DIR";
const MAX_BYTES_VAR: &str = "FLUXER_FORK_RENDITION_STORE_MAX_BYTES";

/// The size the folder is kept under when the variable does not say.
pub(crate) const DEFAULT_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// A rendition larger than this is not kept.
const MAX_ENTRY_BYTES: usize = 4 * 1024 * 1024;
/// How long an entry is kept after it was last asked for.
pub(crate) const IDLE_LIFETIME: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// An entry's time of last use is written again only when it is older than this.
const TOUCH_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
/// How often the folder is looked through for idle entries.
const SWEEP_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// A sweep brings a folder over its limit down to this share of it.
const SWEEP_TO_PERCENT: u64 = 90;
/// A temporary file older than this was left by a write that never finished.
const STRAY_AFTER: Duration = Duration::from_secs(60 * 60);
/// The folder inside the root. A change to what is stored takes a new name.
const LAYOUT: &str = "v1";
/// The cache keys of asset transforms (`transform_cache_key`).
const ASSET_PREFIX: &str = "asset:";

#[derive(Debug)]
pub(crate) struct RenditionStore {
    root: PathBuf,
    max_bytes: u64,
    bytes: AtomicU64,
    sweeping: AtomicBool,
    found: AtomicU64,
    made: AtomicU64,
}

/// What a sweep did.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Sweep {
    pub(crate) kept: u64,
    pub(crate) kept_bytes: u64,
    pub(crate) idle: u64,
    pub(crate) over_limit: u64,
}

impl RenditionStore {
    pub(crate) fn open(root: impl Into<PathBuf>, max_bytes: u64) -> Arc<Self> {
        Arc::new(Self {
            root: root.into().join(LAYOUT),
            max_bytes,
            bytes: AtomicU64::new(0),
            sweeping: AtomicBool::new(false),
            found: AtomicU64::new(0),
            made: AtomicU64::new(0),
        })
    }

    fn path(&self, cache_key: &str) -> PathBuf {
        let name = hex::encode(Sha256::digest(cache_key.as_bytes()));
        self.root.join(&name[..2]).join(name)
    }

    /// The rendition kept for `cache_key`, if there is one.
    pub(crate) async fn get(&self, cache_key: &str) -> Option<Vec<u8>> {
        let path = self.path(cache_key);
        let data = tokio::fs::read(&path).await.ok()?;
        if data.is_empty() {
            return None;
        }
        self.found.fetch_add(1, Ordering::Relaxed);
        // Its time of last use decides when it goes; a read does not change that by itself.
        tokio::task::spawn_blocking(move || touch(&path, SystemTime::now()));
        Some(data)
    }

    /// Keeps `data` as the rendition for `cache_key`. Returns at once; the write follows.
    pub(crate) fn keep(self: &Arc<Self>, cache_key: &str, data: &[u8]) {
        if data.is_empty() || data.len() > MAX_ENTRY_BYTES {
            return;
        }
        let store = Arc::clone(self);
        let path = self.path(cache_key);
        let data = data.to_vec();
        tokio::task::spawn_blocking(move || {
            if let Err(error) = write_whole(&path, &data) {
                tracing::debug!(%error, path = %path.display(), "a rendition was not kept");
                return;
            }
            store.made.fetch_add(1, Ordering::Relaxed);
            let bytes = store.bytes.fetch_add(data.len() as u64, Ordering::Relaxed);
            if bytes + data.len() as u64 > store.max_bytes {
                store.sweep(SystemTime::now());
            }
        });
    }

    /// Deletes the entries nobody asked for in [`IDLE_LIFETIME`], then, over the limit, the
    /// ones asked for longest ago. One sweep at a time; another asked for meanwhile does
    /// nothing. Blocking.
    pub(crate) fn sweep(&self, now: SystemTime) -> Option<Sweep> {
        if self.sweeping.swap(true, Ordering::AcqRel) {
            return None;
        }
        let sweep = self.sweep_now(now);
        self.bytes.store(sweep.kept_bytes, Ordering::Relaxed);
        self.sweeping.store(false, Ordering::Release);
        tracing::info!(
            kept = sweep.kept,
            kept_bytes = sweep.kept_bytes,
            deleted_idle = sweep.idle,
            deleted_over_limit = sweep.over_limit,
            found_since_start = self.found.load(Ordering::Relaxed),
            made_since_start = self.made.load(Ordering::Relaxed),
            "fork rendition store swept"
        );
        Some(sweep)
    }

    fn sweep_now(&self, now: SystemTime) -> Sweep {
        let mut sweep = Sweep::default();
        let mut entries: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
        for file in files_under(&self.root) {
            let Ok(meta) = file.metadata() else { continue };
            let used = meta.modified().unwrap_or(now);
            let idle_for = now.duration_since(used).unwrap_or_default();
            let stray = file
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with(TEMP_PREFIX));
            if stray {
                if idle_for > STRAY_AFTER {
                    let _ = std::fs::remove_file(&file);
                }
            } else if idle_for > IDLE_LIFETIME {
                if std::fs::remove_file(&file).is_ok() {
                    sweep.idle += 1;
                }
            } else {
                sweep.kept += 1;
                sweep.kept_bytes += meta.len();
                entries.push((used, meta.len(), file));
            }
        }
        if sweep.kept_bytes > self.max_bytes {
            let target = self.max_bytes / 100 * SWEEP_TO_PERCENT;
            entries.sort_by_key(|(used, _, _)| *used);
            for (_, len, file) in entries {
                if sweep.kept_bytes <= target {
                    break;
                }
                if std::fs::remove_file(&file).is_ok() {
                    sweep.kept -= 1;
                    sweep.kept_bytes -= len;
                    sweep.over_limit += 1;
                }
            }
        }
        sweep
    }
}

const TEMP_PREFIX: &str = ".tmp";

/// The files two levels under `root`: `<root>/<two hex digits>/<name>`.
fn files_under(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let Ok(shards) = std::fs::read_dir(root) else {
        return files;
    };
    for shard in shards.flatten() {
        let Ok(entries) = std::fs::read_dir(shard.path()) else {
            continue;
        };
        files.extend(entries.flatten().map(|entry| entry.path()));
    }
    files
}

/// Writes `data` to `path` so that a reader sees all of it or no file.
fn write_whole(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let folder = path
        .parent()
        .ok_or_else(|| std::io::Error::other("a rendition's path has a folder"))?;
    std::fs::create_dir_all(folder)?;
    let mut file = tempfile::Builder::new()
        .prefix(TEMP_PREFIX)
        .tempfile_in(folder)?;
    std::io::Write::write_all(&mut file, data)?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

/// Marks `path` as used at `now`, unless it was marked within [`TOUCH_AFTER`].
fn touch(path: &Path, now: SystemTime) {
    let Ok(file) = std::fs::File::open(path) else {
        return;
    };
    let fresh = file
        .metadata()
        .and_then(|meta| meta.modified())
        .is_ok_and(|used| now.duration_since(used).unwrap_or_default() < TOUCH_AFTER);
    if !fresh {
        let _ = file.set_modified(now);
    }
}

fn configured(dir: Option<&str>, max_bytes: Option<&str>) -> Option<(PathBuf, u64)> {
    let dir = dir.map(str::trim).filter(|dir| !dir.is_empty())?;
    let max_bytes = max_bytes
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|max| *max > 0)
        .unwrap_or(DEFAULT_MAX_BYTES);
    Some((PathBuf::from(dir), max_bytes))
}

/// The store the environment names, if any. The first call starts its sweeps.
fn global() -> Option<&'static Arc<RenditionStore>> {
    static STORE: OnceLock<Option<Arc<RenditionStore>>> = OnceLock::new();
    STORE
        .get_or_init(|| {
            let (root, max_bytes) = configured(
                std::env::var(DIR_VAR).ok().as_deref(),
                std::env::var(MAX_BYTES_VAR).ok().as_deref(),
            )?;
            let store = RenditionStore::open(root, max_bytes);
            match std::fs::create_dir_all(&store.root) {
                Ok(()) => {
                    tracing::info!(root = %store.root.display(), max_bytes, "fork rendition store on");
                }
                // Renditions are then made each time, as without a store.
                Err(error) => {
                    tracing::warn!(%error, root = %store.root.display(), "fork rendition store cannot write its folder");
                }
            }
            let sweeper = Arc::clone(&store);
            tokio::spawn(async move {
                let mut every = tokio::time::interval(SWEEP_EVERY);
                loop {
                    every.tick().await;
                    let store = Arc::clone(&sweeper);
                    let _ =
                        tokio::task::spawn_blocking(move || store.sweep(SystemTime::now())).await;
                }
            });
            Some(store)
        })
        .as_ref()
}

#[cfg(test)]
tokio::task_local! {
    /// The store of the test that is running, in place of the environment's.
    static TEST_STORE: Arc<RenditionStore>;
}

/// The work of the transform cached under `key`, through the store the environment names:
/// see the top of this file.
pub(crate) async fn through<F, Fut>(key: String, work: F) -> anyhow::Result<MediaBytes>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = anyhow::Result<MediaBytes>>,
{
    #[cfg(test)]
    if let Ok(store) = TEST_STORE.try_with(Arc::clone) {
        return through_store(Some(&store), &key, work).await;
    }
    through_store(global(), &key, work).await
}

async fn through_store<F, Fut>(
    store: Option<&Arc<RenditionStore>>,
    key: &str,
    work: F,
) -> anyhow::Result<MediaBytes>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = anyhow::Result<MediaBytes>>,
{
    let Some(store) = store.filter(|_| key.starts_with(ASSET_PREFIX)) else {
        return work().await;
    };
    if let Some(found) = store.get(key).await {
        return Ok(MediaBytes::from(found));
    }
    let made = work().await?;
    store.keep(key, &made);
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const KEY: &str = "asset:0a1b|asset_kind=emoji|w=48|h=48|fmt=webp|q=lossless|anim=false";

    fn store(max_bytes: u64) -> (tempfile::TempDir, Arc<RenditionStore>) {
        let tmp = tempfile::tempdir().expect("temp store root");
        let store = RenditionStore::open(tmp.path(), max_bytes);
        (tmp, store)
    }

    /// Waits for the write that `keep` started, and reads the entry without marking its use.
    async fn kept(store: &RenditionStore, key: &str) -> Vec<u8> {
        let path = store.path(key);
        for _ in 0..10_000 {
            // The file appears under its name only once it is whole.
            if let Ok(data) = std::fs::read(&path) {
                return data;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        panic!("the rendition for {key} was never kept");
    }

    fn set_used(store: &RenditionStore, key: &str, used: SystemTime) {
        std::fs::File::open(store.path(key))
            .and_then(|file| file.set_modified(used))
            .expect("set the entry's time of last use");
    }

    async fn run(
        store: Option<&Arc<RenditionStore>>,
        key: &str,
        runs: &AtomicUsize,
        output: &[u8],
    ) -> Vec<u8> {
        through_store(store, key, || async {
            runs.fetch_add(1, Ordering::SeqCst);
            Ok(MediaBytes::from(output.to_vec()))
        })
        .await
        .expect("the transform's work")
        .to_vec()
    }

    #[tokio::test]
    async fn a_rendition_is_made_once_and_then_read_from_the_folder() {
        let (tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = AtomicUsize::new(0);

        assert_eq!(run(Some(&store), KEY, &runs, b"webp").await, b"webp");
        assert_eq!(kept(&store, KEY).await, b"webp");
        assert_eq!(run(Some(&store), KEY, &runs, b"again").await, b"webp");
        assert_eq!(runs.load(Ordering::SeqCst), 1);

        // Another proxy on the same folder (after a restart) finds it too.
        let restarted = RenditionStore::open(tmp.path(), DEFAULT_MAX_BYTES);
        assert_eq!(run(Some(&restarted), KEY, &runs, b"again").await, b"webp");
        assert_eq!(runs.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn another_transform_of_the_same_image_is_another_entry() {
        let (_tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = AtomicUsize::new(0);
        let animated = KEY.replace("anim=false", "anim=true");

        assert_eq!(run(Some(&store), KEY, &runs, b"still").await, b"still");
        assert_eq!(
            run(Some(&store), &animated, &runs, b"moving").await,
            b"moving"
        );
        assert_eq!(kept(&store, KEY).await, b"still");
        assert_eq!(kept(&store, &animated).await, b"moving");
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn attachments_and_external_media_are_not_kept() {
        let (tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = AtomicUsize::new(0);
        for key in [
            "attachment:1/2/a.png|w=48",
            "external:0a1b|w=48",
            "stored:0a1b|w=48",
        ] {
            assert_eq!(run(Some(&store), key, &runs, b"one").await, b"one");
            assert_eq!(run(Some(&store), key, &runs, b"two").await, b"two");
        }
        assert_eq!(runs.load(Ordering::SeqCst), 6);
        tokio::task::spawn_blocking(move || {
            assert!(files_under(&tmp.path().join(LAYOUT)).is_empty());
        })
        .await
        .expect("look at the folder");
    }

    #[tokio::test]
    async fn without_a_store_the_work_runs_each_time() {
        let runs = AtomicUsize::new(0);
        assert_eq!(run(None, KEY, &runs, b"one").await, b"one");
        assert_eq!(run(None, KEY, &runs, b"two").await, b"two");
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn failed_work_keeps_nothing_and_is_tried_again() {
        let (_tmp, store) = store(DEFAULT_MAX_BYTES);
        let failed = through_store(Some(&store), KEY, || async {
            Err::<MediaBytes, _>(anyhow::anyhow!("transform failed"))
        })
        .await;
        assert!(failed.is_err());
        assert!(store.get(KEY).await.is_none());

        let runs = AtomicUsize::new(0);
        assert_eq!(run(Some(&store), KEY, &runs, b"webp").await, b"webp");
        assert_eq!(runs.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn an_empty_or_oversized_rendition_is_not_kept() {
        let (tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = AtomicUsize::new(0);
        let big = vec![7u8; MAX_ENTRY_BYTES + 1];
        let big_key = KEY.replace("w=48", "w=4096");

        assert!(run(Some(&store), KEY, &runs, b"").await.is_empty());
        assert_eq!(
            run(Some(&store), &big_key, &runs, &big).await.len(),
            big.len()
        );
        // A third, kept, entry shows that the writes before it have had their turn.
        let small_key = KEY.replace("w=48", "w=16");
        run(Some(&store), &small_key, &runs, b"small").await;
        kept(&store, &small_key).await;
        tokio::task::spawn_blocking(move || {
            assert_eq!(files_under(&tmp.path().join(LAYOUT)).len(), 1);
        })
        .await
        .expect("look at the folder");
    }

    #[tokio::test]
    async fn an_entry_nobody_asked_for_in_a_month_is_deleted() {
        let (_tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = AtomicUsize::new(0);
        let old = KEY.replace("w=48", "w=96");
        run(Some(&store), KEY, &runs, b"used").await;
        run(Some(&store), &old, &runs, b"idle").await;
        kept(&store, KEY).await;
        kept(&store, &old).await;
        let now = SystemTime::now();
        set_used(&store, KEY, now - IDLE_LIFETIME + Duration::from_secs(60));
        set_used(&store, &old, now - IDLE_LIFETIME - Duration::from_secs(60));

        let sweep = store.sweep(now).expect("no other sweep runs");
        assert_eq!(
            sweep,
            Sweep {
                kept: 1,
                kept_bytes: 4,
                idle: 1,
                over_limit: 0
            }
        );
        assert!(store.get(&old).await.is_none());
        assert_eq!(store.get(KEY).await.as_deref(), Some(&b"used"[..]));
    }

    #[tokio::test]
    async fn asking_for_an_entry_keeps_it_from_going_idle() {
        let (_tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = AtomicUsize::new(0);
        run(Some(&store), KEY, &runs, b"used").await;
        kept(&store, KEY).await;
        let now = SystemTime::now();
        set_used(&store, KEY, now - IDLE_LIFETIME + Duration::from_secs(60));

        // Asked for again; the mark of its use is written behind the answer.
        assert_eq!(run(Some(&store), KEY, &runs, b"again").await, b"used");
        let path = store.path(KEY);
        for _ in 0..10_000 {
            let used = std::fs::metadata(&path)
                .and_then(|meta| meta.modified())
                .expect("the entry's time of last use");
            if now.duration_since(used).unwrap_or_default() < TOUCH_AFTER {
                break;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        let later = now + Duration::from_secs(24 * 60 * 60);
        let sweep = store.sweep(later).expect("no other sweep runs");
        assert_eq!((sweep.kept, sweep.idle), (1, 0));
    }

    #[tokio::test]
    async fn over_the_limit_the_entries_asked_for_longest_ago_go_first() {
        // Room for three of four entries of 100 bytes; a sweep goes down to 90%: two stay.
        let (_tmp, store) = store(300);
        let runs = AtomicUsize::new(0);
        let now = SystemTime::now();
        let keys: Vec<String> = (0..4)
            .map(|n| KEY.replace("w=48", &format!("w={n}")))
            .collect();
        for key in &keys[..3] {
            run(Some(&store), key, &runs, &[1u8; 100]).await;
            kept(&store, key).await;
        }
        // The first was asked for most recently, the second longest ago.
        set_used(&store, &keys[0], now - Duration::from_secs(60));
        set_used(&store, &keys[1], now - Duration::from_secs(3 * 3600));
        set_used(&store, &keys[2], now - Duration::from_secs(2 * 3600));

        // The fourth takes the folder over its limit, which starts a sweep by itself.
        run(Some(&store), &keys[3], &runs, &[1u8; 100]).await;
        for _ in 0..10_000 {
            if !store.path(&keys[1]).exists() && !store.path(&keys[2]).exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        assert!(!store.path(&keys[1]).exists());
        assert!(!store.path(&keys[2]).exists());
        assert!(store.path(&keys[0]).exists());
        assert!(store.path(&keys[3]).exists());
        assert_eq!(runs.load(Ordering::SeqCst), 4);
    }

    #[tokio::test]
    async fn a_write_that_never_finished_is_cleared_away_later() {
        let (tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = AtomicUsize::new(0);
        run(Some(&store), KEY, &runs, b"webp").await;
        kept(&store, KEY).await;
        let stray = store.path(KEY).with_file_name(format!("{TEMP_PREFIX}abc"));
        std::fs::write(&stray, b"half").expect("write a stray file");
        let now = SystemTime::now();

        store.sweep(now).expect("no other sweep runs");
        assert!(stray.exists(), "a write may be under way");
        let sweep = store
            .sweep(now + STRAY_AFTER + Duration::from_secs(60))
            .expect("no other sweep runs");
        assert!(!stray.exists());
        assert_eq!(sweep.kept, 1);
        drop(tmp);
    }

    /// Upstream's transform cache, with nothing kept in memory.
    fn transform_cache() -> crate::transform_cache::TransformCache {
        use crate::{
            byte_budget::ByteBudget,
            byte_cache::ByteCacheSettings,
            metrics::cache::{CoalescerMetrics, TransformCacheMetrics},
            transform_cache::{TransformCache, TransformCacheSettings},
        };
        TransformCache::new(TransformCacheSettings {
            cache: ByteCacheSettings::disabled(),
            budget: ByteBudget::new(1024 * 1024),
            max_in_flight: 4,
            max_waiters: 4,
            cache_metrics: Arc::new(TransformCacheMetrics::default()),
            coalescer_metrics: Arc::new(CoalescerMetrics::default()),
        })
    }

    // The two statements in `TransformCache::get_or_run` are all that connects the store; a
    // rebase that drops them leaves everything compiling and nothing kept.
    #[tokio::test]
    async fn the_transform_cache_sends_its_work_through_the_store() {
        let (_tmp, store) = store(DEFAULT_MAX_BYTES);
        let runs = Arc::new(AtomicUsize::new(0));
        let ask = |output: &'static [u8]| {
            let runs = Arc::clone(&runs);
            async move {
                transform_cache()
                    .get_or_run(
                        KEY.to_owned(),
                        crate::output_format::OutputFormat::WebP,
                        None,
                        || async move {
                            runs.fetch_add(1, Ordering::SeqCst);
                            Ok(MediaBytes::from(output.to_vec()))
                        },
                    )
                    .await
                    .expect("the transform")
                    .to_vec()
            }
        };

        TEST_STORE
            .scope(Arc::clone(&store), async {
                assert_eq!(ask(b"webp").await, b"webp");
                assert_eq!(kept(&store, KEY).await, b"webp");
                // A cache that has it nowhere in memory (a restart, or two minutes later).
                assert_eq!(ask(b"again").await, b"webp");
            })
            .await;
        assert_eq!(runs.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn the_environment_turns_the_store_on() {
        assert_eq!(configured(None, None), None);
        assert_eq!(configured(Some("  "), Some("5")), None);
        assert_eq!(
            configured(Some("/var/cache/renditions"), None),
            Some((PathBuf::from("/var/cache/renditions"), DEFAULT_MAX_BYTES))
        );
        assert_eq!(
            configured(Some("/r"), Some("1048576")),
            Some((PathBuf::from("/r"), 1_048_576))
        );
        assert_eq!(
            configured(Some("/r"), Some("lots")),
            Some((PathBuf::from("/r"), DEFAULT_MAX_BYTES))
        );
    }
}
