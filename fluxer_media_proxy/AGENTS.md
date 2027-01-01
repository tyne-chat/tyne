# The media proxy

`fluxer_media_proxy` is the Rust service (Axum, with native code on libvips and FFmpeg) that serves
stored and signed external media under `/media/*`, transforms images, and answers the API's internal
requests. It is upstream's. The fork adds ten things: a size cap an internal caller can ask for on
external fetches (persona avatar imports), a repair of MP3 uploads that Chromium cannot decode
(tyne-chat/tyne#245), `?original=true`, which serves a stored image itself (tyne-chat/tyne#471),
stickers scaled to fit instead of cropped to a square (tyne-chat/tyne#659), the conversion of
animated AVIF uploads to animated WebP (tyne-chat/tyne#854), the audio player's cover and
waveform, with a strip that no longer fails on an embedded cover (tyne-chat/tyne#873), a route
that answers with the stills of many emoji at once, or their animated renditions
(tyne-chat/tyne#1093, tyne-chat/tyne#1097), a store on disk of the
renditions of image assets it has made (tyne-chat/tyne#1096), a limit on the memory of each
native job, estimated from the file and held to while it runs, and one plan for all of the
container's memory, in which work waits for its turn instead of being refused (tyne-chat/tyne#885).

## Where things are

| Concern | File |
|---|---|
| Routes, public and internal | `src/server/runtime.rs` (internal ones start with `/_`: `/_metadata`, `/_sniff`, `/_thumbnail`, `/_frames`, `/_strip`, `/_audio_duration`) |
| Internal handlers | `src/server/routes/internal.rs`; the fork's tests of them in `fork_internal_tests.rs` |
| Loading an input (stored object, external URL, request body) | `src/server/media_operations/input.rs` (the fork's `external_input_limit`) |
| Stripping metadata from uploads | `src/server/media_operations/strip.rs` → `src/media_process/strip/` |
| Images too large to decode, and what upstream's strippers leave (fork) | `src/media_process/strip/fork_undecoded.rs`, `fork_box_rest.rs`; which failure is which: `src/server/media_operations/fork_busy.rs` |
| Audio and video remux (strip), audio duration | `src/media_process/strip/av.rs` → `src/native_shim/av_strip.c` |
| MP3 repair (fork) | `src/media_process/fork_mp3_repair.rs`; backfill tool `examples/fork_mp3_repair.rs` |
| Native C code and what it links | `src/native_shim/`, listed in `build.rs`; FFmpeg and the libraries built from source by `tools/install-native-deps.sh` |
| `?original=true` on avatars, banners and other image assets (fork) | `src/server/stored/fork_original_asset.rs`, one call in `serve_asset_image` (`src/server/stored/mod.rs`) |
| Stickers scaled to fit, not cropped (fork) | `src/server/stored/fork_sticker_fit.rs`, one statement after upstream picks `resize_mode` in `serve_asset_image` |
| Animated AVIF to animated WebP (fork) | `src/media_process/fork_animated_avif.rs` (fixtures in `fork_animated_avif_fixtures/`), route `src/server/routes/fork_animated_avif.rs` (`/_fork/animated_avif_to_webp`, one statement in `build_router`), `fluxer_fork_ffmpeg_decode_avif_track` at the end of `src/native_shim/animation_decode.c` |
| Audio covers and waveforms, strip without the cover (fork) | `src/media_process/fork_audio_extras.rs` (`audio_extras`, `fork_strip_av_metadata`, one call in `src/server/media_operations/strip.rs`), `src/native_shim/fork_audio_extras.c`; route `src/server/routes/fork_audio_extras.rs` (`/_fork/audio_extras`, and `cover=1` and `waveform=1` through one statement in `serve_public_read`, `src/server/routes/dispatch.rs`) |
| Many emoji stills in one answer, or many animated emoji with `animated=true` (fork) | `src/server/routes/fork_emoji_batch.rs` (`GET /emojis/fork_batch?ids=...`, one statement in `build_router`); it calls `serve_asset_image` for each id and describes its answer's format at the top. The phone app's side: tyne-mobile `lib/core/media/fork_emoji_still_batcher.dart` |
| Renditions of assets kept on disk (fork) | `src/fork_rendition_store.rs`, two statements in `TransformCache::get_or_run` (`src/transform_cache.rs`); the folder's owner is set by one statement in the `Dockerfile` |
| What a native job may use (fork) | estimates: `src/media_process/fork_job_memory.rs` (video, audio), `fork_image_memory.rs` with `fork_heif_coding.rs` and `fork_image_metadata.rs` (images), `fork_container_tables.rs` (MP4 tables); held to in `src/native_shim/fork_job_memory.c`, SVG in `fork_svg.c`; measured with `examples/fork_native_memory.rs`, tested by `tests/fork_job_memory.rs` and `fuzz/` |
| What the whole proxy may use, and who waits (fork) | the shares: `src/server/fork_memory_plan.rs`; whose turn it is: `src/server/native_task_executor/fork_line.rs` (the rules) and `fork_admission.rs` (the waiting); files, and requests with a file in them: `src/server/fork_inputs.rs`; large files on disk: `src/fork_disk_input.rs`, `src/server/external/fork_disk.rs`; whose request it is: `src/server/fork_origin.rs`; "busy": `src/server/media_operations/fork_busy.rs` |
| The API's side | `fluxer_api/src/api/infrastructure/MediaService.ts` (`stripObjectMetadata`), `fluxer_api/src/api/channel/services/message/AttachmentProcessingService.ts`; the fork's `ForkMediaProxyUploads.ts` and `ForkImageStrip.ts` next to the first, `ForkAttachmentStrip.ts` next to the second |
| Outgoing user agent, Tyne's bot (fork) | `src/fork_user_agent.rs`, used in place of upstream's `bot_user_agent()` by `src/http_client/mod.rs` and `src/nsfw.rs` (tyne-chat/tyne#1038) |

## Uploads go through `/_strip`

When a message names an upload, the API asks `/_strip` for a copy without metadata, stores that copy
in the `cdn` bucket, and records its SHA-256 (`content_hash`) and size on the attachment. Images go
through a format-specific stripper in `src/media_process/strip/` (other formats are re-encoded).
Audio and video are remuxed by
FFmpeg (`av_strip.c`): packets are copied, never re-encoded, into the muxer that `av_container`
picks from the content type. The same file gives the same bytes each time (fork): a favorite is found
by the hash of its stripped file. For MP3 that muxer drops every tag, writes a small ID3v2 tag and an
Info frame, and copies the frames byte for byte.

**A file that cannot be stripped is not stored** (fork; upstream stores it as it came). `/_strip` and
`/_ingest` tell three cases apart, and the API follows them for attachments, files put into
Favorites, entrance sounds, soundboards, profile pictures, emoji and every other image:

- 503: nobody has tried. The API asks again for about twenty seconds, then refuses the message with
  `MEDIA_PROCESSING_BUSY`.
- 415 `strip_unsupported_type`: nothing strips this format, which is SVG and BMP. Stored as it is, and
  `/_ingest` says so (`x-fluxer-ingest-stripped: 0`). Give a new format a stripper, or it fails.
- Anything else: the file is the reason, and the API refuses the message with
  `ATTACHMENT_CANNOT_BE_PROCESSED`.

So that few files fail, `fork_strip_image` strips without decoding what the proxy cannot decode, such
as a picture above the pixel limit: it is sent without a preview. Only TIFF always needs the decoder.
A JPEG that has to be turned keeps one Exif value then, which way up it is. A PNG or JPEG XL that is
damaged is refused, since a part with a wrong length would take the rest along. For HEIF, AVIF and
JPEG XL, `fork_box_rest.rs` takes out the boxes that upstream's strippers do not look at, by a list
of those that an image is made of. It also refuses a HEIF in which emptying an item would overwrite
the start of a box, and one with so many items that upstream's stripper would need more memory than
the job has.

## The stored image: `?original=true`

The apps show avatars and banners as small WebP copies. With `original=true`, an image asset's URL
returns the stored image instead: the upload when the app's crop step kept it, otherwise the crop.
The URL's extension and `size` are ignored.

- PNG, APNG, JPEG, GIF, WebP and AVIF are sent byte for byte, with the sniffed content type and a
  filename with the real extension (stored objects have no extension and no content type). Upstream
  already sends the stored bytes for a request in the stored format at its size or larger, so this
  exposes nothing new.
- SVG is never sent as it is from the media origin, since it can carry scripts. HEIC, HEIF and
  JPEG XL would not display. All of them become a lossless PNG. A raster image keeps its own size.
  An SVG is drawn from the vector, fitted to 1024×1024 for avatars or 2048×1152 for banners, whatever
  size it declares.
- The app's side: `fluxer_app/src/features/user/utils/ForkOriginalImageUrl.ts`.

## Stickers are scaled to fit

Upstream resizes emoji and stickers with `ResizeMode::Cover`, which crops them to the requested
square. The apps square every still sticker before upload, so that crop removed nothing from those,
but it cut the still frame of animated stickers (uploaded as they are) and stickers kept at their
original size (tyne-chat/tyne#658). The fork scales stickers with `ResizeMode::Fit` instead: the whole
image, shrunk to fit the box. A raster sticker is never enlarged; an SVG one is drawn at the size
asked for. Emoji keep the crop. The apps show stickers with
`object-fit: contain` on the web and sized from their aspect ratio on the phone. The transform cache
key includes the resize mode, so cropped copies cached before the change are not reused.

## Renditions of assets are kept on disk

Upstream makes a rendition when it is asked for, remembers it in memory for two minutes, and
expects a CDN in front to remember it for longer. Tyne has none, so every device filling its cache
had the proxy make the same images again, and a burst of them was answered with stored originals.
With `FLUXER_FORK_RENDITION_STORE_DIR` set, the work of an asset transform first looks in that
folder and writes what it makes there (`fork_rendition_store.rs` says how). Without it nothing
changes.

- **Assets only** (`asset:` cache keys). Their key is the SHA-256 of the stored original plus the
  transform's parameters, and `serve_asset_image` reads the original before it asks for the
  transform, so an entry cannot go stale and a deleted asset is Not Found whatever the folder
  holds. Attachment and external transforms have probes that answer from the cache without reading
  the source (`cached_transform_response`): never widen the store to them without a purge.
- **Limits:** `FLUXER_FORK_RENDITION_STORE_MAX_BYTES` (default 2 GiB; the entries asked for longest
  ago go first), 4 MiB per entry, and an entry nobody asked for in 30 days is deleted, so what was
  made from a deleted image does not stay for good. A sweep runs at start, every six hours and
  when a write takes the folder over its limit, and logs `fork rendition store swept` with the
  counts of entries found and made since the start.
- **The folder is a cache:** deleting it loses nothing but time, and it needs no backup. Two
  proxies may share it (a deploy runs the new one beside the old): files appear under their name
  only when whole.
- A change to how renditions are encoded that keeps upstream's cache key takes a new `LAYOUT`
  name, or the old renditions keep being served.

## A native job keeps to its memory

Every image and video job reserves memory from one budget before it starts. Upstream's estimate was
the file's size plus a few hundred MiB for a video and eight bytes a pixel for an image, far too much
for most files and too little for some. The fork estimates by what was measured, and holds the job to
it (`fork_job_memory.rs` says how).

- **Estimate first.** Images: bytes per pixel by format, chroma, bit depth, turn and output
  (`fork_image_memory.rs`). Video and audio: a fixed part, the container's tables, and frames up to
  1080p. The header is only a claim, so nothing that matters may rest on it alone.
- **Count parts before a library does.** libjpeg, libnsgif and libwebp go through an image's segments or
  frames before anything can limit or stop them. `fork_part_count.rs` refuses one with too many first.
- **A table is as long as the file, not as its count.** libheif makes room for what a count in front of a
  table says, already while a file is only looked at. `fork_heif_tables.c` compares the counts with the
  size of their boxes before libheif opens a file, whichever way it goes.
  `a_table_that_only_says_it_is_long_takes_nothing` tries every table with a count, in every place, in
  every job; a box that a new libheif or FFmpeg knows joins its list.
- **Count metadata too.** The libraries keep a picture's colour profile, Exif data and texts in up to six
  copies, from the moment they open it. `fork_image_metadata.rs` adds that to each estimate, and a picture
  with more than about 20 MB of metadata is not opened at all: it is stripped without decoding and sent
  without a preview, or refused if it is a TIFF. Looking at a file to estimate its job has no memory
  reserved, so those with a lot of metadata are looked at one at a time (`look_in_turn`), and wait for
  that without one of the few places there are to look.
- **Then ask.** The native code asks for more where the truth shows: at a decoder's first frame and
  each further one it keeps, at a scaled frame, at a cover picture, at each frame of an animation it
  keeps, and whenever a demuxer reads on (against what jemalloc says the thread has allocated). With
  room the reservation grows. Without, the job stops, and says how much it would have needed.
- **A new path in native code** that keeps a buffer whose size a file decides asks for it too:
  `fluxer_fork_job_memory_more`, `_keep` or `_output`, and `fluxer_fork_job_memory_decoder` for every
  FFmpeg decoder that is opened. Then add a file of that kind to `tests/fork_job_memory_fixtures/`. The
  web app's `fork-lint.mjs` reports a decoder that is opened without a limit (`native-decoder-limit`) and
  native work that reserves nothing (`native-work-outside-job`).
- **A new kind of job** (a `run_native` somewhere) gets a `TrialJob` in `fork_job_trial.rs`, which the
  tests, the fuzz target and the measuring tool run.
- **Some functions of libavutil are defined in the program,** so that FFmpeg's own calls between its
  libraries arrive there (`fork_job_memory.c`). It offers no option or callback for any of this:
  - `av_image_check_size`, `av_image_fill_plane_sizes`, `av_buffer_pool_get` and three of
    `av_refstruct_pool_*`, because it decodes with decoders of its own while it probes a file, and a
    decoder keeps tables beside its pictures. After an FFmpeg update
    `what_probing_a_video_takes_counts_as_it_is_coded` says whether that still works.
  - The allocators (`av_malloc` and its relatives): a piece of 1 MiB or more is asked for before it is
    allocated, so a packet as large as the file, or a table that a header only claims, is refused in
    time. `ffmpeg_asks_before_it_gets_its_memory` says whether that still works, and a new allocator in
    libavutil joins the list.

  One of libjxl is replaced the same way (`JxlDecoderSetDecompressBoxes`), so that compressed metadata
  stays compressed: libvips always asks for it unpacked, whatever its size. `build.rs` exports it, and
  `metadata_counts_too` says whether it still works after an update of libvips or libjxl.
- **SVG is drawn in a child process** (`fork_svg.c`): librsvg takes what a drawing asks for, in memory
  and time, and cannot be stopped from outside. The child has limits of its own from the kernel and
  returns only pixels.
- **A still of a video is scaled as it is converted.** Upstream encoded the frame at full size, decoded
  that and scaled it, which took more memory than decoding the video.
- **To change a constant,** measure: `examples/fork_native_memory.rs` runs one job in a process of its
  own and prints what it reserved and what it used. Production runs jemalloc and one libvips thread,
  so measure with both. `fuzz/README.md` has the search for a file that breaks a limit.

## The proxy keeps to its container's memory, and work waits

Upstream has a budget for native work and one for external files, sized without a look at each other,
and nothing counts the files that wait, the results on their way out or a file inside a request. A job
that finds no memory is refused at once. The fork shares out one sum (`fork_memory_plan.rs`): the
container's limit as upstream reads it (`process_memory_limit_bytes`).

- **A new thing that holds a file, or a result, takes it from a share.** A stored file that is read, a
  link that is fetched and a result that a job has made go through a `ByteBudget`; a request with a
  file in its JSON waits in `internal_requests` before it is read. A file over 4 MiB goes to disk and is
  mapped, so that it takes no memory anybody has to give (`fork_disk_input.rs`).
- **Work waits** as long as its request can, holding neither memory nor a place, in lines of its own
  kind: small pictures (up to 48 MiB) always have a share and a place, the API's steps for an upload
  go before what the public asks for, and large pictures go one at a time. The rules are a plain state
  machine without a clock or a lock, and a test runs it through every order of events with a few jobs:
  change `fork_line.rs` with that test, not in the waiting code. `fork_admission/orders.rs` does the same
  with the real tasks, threads and deadlines, and a model in TLA+ with the moments in between: change the
  rules there first when a job can wait for something new, or hold something while it waits
  (`formal/README.md`).
- **Uploads first** goes by `Origin`, which goes with the task: `internal_requests` sets it for
  requests that have the API's key. Work that several requests share (the coalescer) is the public's.
  So is a link the API looks at, since anybody can post any number of them.
- **A job that needs more than it reserved** gets it if there is room. If not it stops, gives back what
  it has, and waits for the larger amount. Its closure runs again then, so it must not have effects
  outside itself.
- **What a job has freed goes back to the kernel** after every 64 MiB of ended jobs
  (`fork_job_give_back`). jemalloc would keep it for five seconds in the arena of that thread, while the
  next job, on another thread, takes new memory: the same jobs then took up to 2,019 MiB in all, and
  now 1,160. It costs a small picture about half a millisecond, a photo of 12 MP six.
- **Busy is an answer of its own:** 503 `media_proxy_busy` with `Retry-After`, only for a file nobody
  has tried to work on. Whatever is wrong with the file keeps its own code. When a stored image cannot
  be transformed, upstream sends the stored file instead, and that is unchanged.

## Animated AVIF becomes animated WebP

libvips recognises AVIF by the `avif` brand only, so the proxy read no animated AVIF (major brand
`avis`) as an image: `/_metadata` and `/_strip` failed, and the API stored such an upload as a plain
file, with no size, preview, NSFW check or stripping. Before it reads an attachment, the API sends an
upload whose `ftyp` names `avis` to `/_fork/animated_avif_to_webp`
(`fluxer_api/src/api/channel/services/message/ForkAnimatedAvifConversion.ts`), stores the WebP in its
place and renames the file to `.webp`; everything after that sees an ordinary animated WebP.

- **Decoding** uses the track decoder of upstream's animated AVIF previews (`decode_heif_sequence`,
  FFmpeg). Its item check allows one `meta` box; libavif writes a second inside the track when the
  file has Exif or XMP, so every `meta` inside the movie is relabelled `free` in a copy first. A file
  with no top-level `meta` (the track only, FFmpeg's MP4 muxer with `-brand avis`) goes through the
  fork's `fluxer_fork_ffmpeg_decode_avif_track`, which demuxes it as an MP4 upload is, after the same
  sample-table check.
- **Limits:** the decode budget of upstream's animated AVIF previews, half of the native memory
  budget (`accumulated_decode_pixels`; about 200 million frame pixels on production's 2 GiB), and
  the 20,000-frame limit. Over either, the answer is 413 and the API refuses the message: the decoder
  runs with `require_complete`, so an animation is never cut short. The decoder reads the frame count
  from the container and refuses before decoding when it is over.
- **Encoding:** WebP quality 85 (`ImageQuality::High`), the source's frame timing, frames that store
  only what changed. Nothing of the source but pixels and timing is kept.
- Busy (503) refuses the message for now. Any other failure leaves the upload as it was, and it is
  stripped as an AVIF, or refused.

## The MP3 repair

Some encoders write Layer III granules that declare no data (`part2_3_length` 0) but a
`scalefac_compress` that calls for scale factors. FFmpeg decodes those frames fine. Chromium decodes
MP3 with Symphonia, which rejects such a frame (`mpa: part2_3_length is not valid` in
`chrome://media-internals`) and drops 26 ms of audio; by Chromium's source, two failures in a row
stop playback. After
the remux, `fork_repair_stripped_mp3` sets `scalefac_compress` to 0 in those granules and updates the
Info frame's music and tag CRCs, so the file is what FFmpeg's muxer would have written from a
repaired upload, and FFmpeg decodes it unchanged.

- What it leaves alone, because a change there could reach the output: the second channel of an
  intensity-stereo frame (its scale factors carry the stereo positions), a first granule whose
  scale factors the second reuses (`scfsi`), frames with a CRC, MPEG-2 and 2.5 (sample rates of
  24 kHz and below), and anything after the first byte that does not start a frame.
- It never fails an upload: an error is logged and the stripped file is kept as it is.
- A file repaired after it was stored keeps its size but not its SHA-256, so its attachment's
  `content_hash` changes with it.
- To check a file by hand, the backfill tool reports without writing:
  `cargo run -p fluxer-media-proxy --example fork_mp3_repair -- FILE...`; `--write` repairs in place.

## Audio covers and waveforms

The audio player shows an upload's embedded cover and draws its waveform (tyne-chat/tyne#873). When a
message names an audio upload, the API (`fluxer_api/src/api/channel/services/message/ForkAudioExtras.ts`)
asks `/_fork/audio_extras` for both, from the stored upload.

- **Cover:** the attached picture (ID3 APIC, FLAC picture, MP4 `covr`, as FFmpeg exposes it), cleaned
  of metadata as an image upload is. The API checks it for NSFW and against the hash list, stores it at
  `attachment-covers/<channel>/<attachment>` and sets the fork flag `HAS_COVER` (`1 << 21`,
  `fluxer_common/js/fluxer-constants/src/ForkAttachmentConstants.ts`). `cover=1` on the attachment's own signed URL
  serves it, so whoever can read the file can read its cover; resizing and format parameters apply to
  the cover.
- **Waveform:** the web app's voice-message waveform (`buildWaveformBytes`): up to 256 points, RMS of
  the first channel, scaled to the loudest, square root, 0-255. It is computed in constant memory: the
  stored file is spooled to disk and mapped (`spool_stored_media`), and the C code sums into 4096
  buckets sized from the declared length, merging pairs if the file runs longer than it says. Audio
  that declares more than `MAX_WAVEFORM_SECONDS` (6 hours, for the decoding time) gets none.
- **Links:** a pasted link to an audio attachment is an embed, which has no waveform field. The API
  also stores each audio attachment's waveform as raw bytes at
  `attachment-waveforms/<channel>/<attachment>`, and `waveform=1` on the attachment's URL serves it
  as stored (no other parameters apply). For a link embed the API only checks which of the two
  objects exist and sets `HAS_COVER` and `HAS_WAVEFORM` on the embed's audio
  (`fluxer_api/src/api/infrastructure/ForkLinkedAudioExtras.ts`); the apps load each once.
- **Strip:** upstream's strip keeps the cleaned cover as a video stream. WAV, ADTS AAC and Ogg cannot
  hold one, so FFmpeg refused to write them and the upload kept its metadata.
  `fork_strip_av_metadata` strips again without the cover when that happens; a test pins upstream's
  failure, so it fails the day upstream fixes it and the wrapper can go.
- Every failure is "no cover, no waveform" for the API; the upload itself goes on.

## Keeping fork code out of upstream's way

The general rules are in the root `AGENTS.md`. Here:

- Put fork code in a fork-owned Rust file and hand over to it with one statement; declare the module
  in a `// Fork:` block at the end of the parent `mod.rs`.
- Do not append to an upstream file that ends with its `#[cfg(test)] mod tests`: Clippy's
  `items_after_test_module` fails the check. Use what the type already offers instead (`AvContainer`
  keeps its fields private but derives `Eq`, so compare against `av_container("audio/mpeg")`), or a
  fork file.
- A new C file goes in the fork's `FORK_NATIVE_SHIM_SOURCES` at the end of `build.rs`, never in
  upstream's fixed-size `NATIVE_SHIM_SOURCES`. Still prefer Rust where the work allows it.
- Tests of upstream modules go in fork-owned files (`fork_internal_tests.rs`, included with
  `#[path]` from a `// Fork:` block); a fork-owned module keeps its tests inside it.

## Testing

`cargo test -p fluxer-media-proxy` in the dev container: the tests link the same native libraries as
the service. The Docker build does not run them. `fork_mp3_repair.rs`'s tests build MP3 frames bit by
bit and run them through the real strip, checking that the strip of a defective upload equals the
strip of the same upload repaired by hand, byte for byte. A change to the service needs `cargo build`
and a restart of the dev orchestrator.
`tests/fork_job_memory.rs` runs whole jobs on small files that would use much more than they say, and
fails if one uses more than it reserved. `fuzz/fork_fuzz.sh` looks for more such files, and for images
whose metadata survives the strip: run it after a change to an estimate, a decoder or a stripper.
