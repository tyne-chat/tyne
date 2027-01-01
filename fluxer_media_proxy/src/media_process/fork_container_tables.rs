// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: what an MP4's sample tables cost. The demuxer makes an entry in memory for every sample
//! a file declares, and a few bytes can declare any number of them, so the count is read before
//! the file is opened.

use std::ops::Range;

/// A table entry of 24 bytes, its size and its two timestamps.
const SAMPLE_BYTES: usize = 40;
/// Every real sample has data. Old QuickTime sound counts frames of uncompressed sound instead,
/// several to a byte.
const SAMPLES_PER_BYTE: usize = 8;
/// What a file can always declare: an hour of video in a file of any size.
const SAMPLES_ALWAYS_ALLOWED: usize = 250_000;
/// What the demuxer keeps about an encrypted sample, once it has read something for it.
const ENCRYPTED_SAMPLE_BYTES: usize = 256;
/// `cmov`: a header compressed as a whole, of old QuickTime files. Its tables cannot be read here.
const COMPRESSED_HEADER_BYTES: usize = 256 << 20;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct SampleTables {
    /// The samples of all tracks.
    pub(super) samples: usize,
    /// What the demuxer holds for them.
    pub(super) bytes: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct ImplausibleTables;

#[derive(Default)]
struct Track {
    samples: usize,
    fragment_samples: usize,
    chunks: usize,
    edits: usize,
    /// The samples that `ctts` gives an offset, and those `sbgp` puts in groups.
    offset_samples: usize,
    grouped_samples: usize,
    sound: bool,
    other_than_sound: bool,
    one_unit_per_sample: Option<bool>,
}

impl Track {
    fn entries(&self) -> usize {
        // Uncompressed sound has a sample for every moment, and is indexed by chunk, in pieces
        // of 1,024 samples.
        let by_chunk =
            self.sound && !self.other_than_sound && self.one_unit_per_sample == Some(true);
        let entries = if by_chunk {
            (self.samples / 1024).saturating_add(self.chunks)
        } else {
            self.samples
        };
        // An edit list makes the demuxer write the index again, with the samples of every edit.
        entries
            .saturating_add(self.fragment_samples)
            .saturating_mul(self.edits.saturating_add(1))
    }

    /// The demuxer writes these two out per sample, whatever number of samples the track has, to
    /// find where HEVC can start.
    fn group_bytes(&self) -> usize {
        if self.grouped_samples == 0 {
            return 0;
        }
        self.offset_samples
            .saturating_add(self.grouped_samples)
            .saturating_mul(4)
    }
}

/// The samples all tables of a file declare together. A file that is no MP4 has none.
pub(super) fn sample_tables(input: &[u8]) -> Result<SampleTables, ImplausibleTables> {
    let mut samples = 0usize;
    let mut entries = 0usize;
    let mut bytes = 0usize;
    let mut track = Track::default();
    let mut group_bytes = 0usize;
    let mut finish = |track: Track| {
        samples = samples
            .saturating_add(track.samples)
            .saturating_add(track.fragment_samples);
        entries = entries.saturating_add(track.entries());
        group_bytes = group_bytes.saturating_add(track.group_bytes());
    };
    for region in header_regions(input) {
        for (kind, payload) in boxes_anywhere(region) {
            match kind {
                b"trak" => finish(std::mem::take(&mut track)),
                b"stsz" | b"stz2" => {
                    track.samples = track.samples.saturating_add(be_u32(payload, 8));
                }
                b"trun" => {
                    track.fragment_samples =
                        track.fragment_samples.saturating_add(be_u32(payload, 4));
                }
                b"stco" | b"co64" => {
                    let chunks = be_u32(payload, 4).min(payload.len() / 4);
                    track.chunks = track.chunks.saturating_add(chunks);
                }
                b"elst" => {
                    let edits = be_u32(payload, 4).min(payload.len() / 12);
                    track.edits = track.edits.max(edits);
                }
                b"stss" | b"stps" => {
                    bytes = bytes.saturating_add(table_bytes(be_u32(payload, 4), 4));
                }
                b"ctts" => {
                    bytes = bytes.saturating_add(table_bytes(be_u32(payload, 4), 8));
                    let samples = sum_of_counts(payload, 8);
                    track.offset_samples = track.offset_samples.saturating_add(samples);
                }
                b"sbgp" => {
                    let count = if payload.first() == Some(&1) { 12 } else { 8 };
                    bytes = bytes.saturating_add(table_bytes(be_u32(payload, count), 8));
                    if payload.get(4..8) == Some(b"sync") {
                        let samples = sum_of_counts(payload, count + 4);
                        track.grouped_samples = track.grouped_samples.saturating_add(samples);
                    }
                }
                b"senc" | b"saiz" => {
                    let count = match (*kind == *b"saiz", payload.get(3)) {
                        (true, Some(flags)) if flags & 1 != 0 => be_u32(payload, 13),
                        (true, _) => be_u32(payload, 5),
                        (false, _) => be_u32(payload, 4),
                    };
                    // Two bytes of the file are the least that is read for a sample.
                    let read = count.min(input.len() / 2);
                    bytes = bytes
                        .saturating_add(table_bytes(count, 9))
                        .saturating_add(read.saturating_mul(ENCRYPTED_SAMPLE_BYTES));
                }
                b"stts" => {
                    let table = be_u32(payload, 4).min((payload.len() / 8).max(1 << 20));
                    bytes = bytes.saturating_add(table_bytes(table, 8));
                    let one = be_u32(payload, 4) == 1 && be_u32(payload, 12) == 1;
                    track.one_unit_per_sample =
                        Some(one && track.one_unit_per_sample.unwrap_or(true));
                }
                // The pictures of a HEIF or AVIF, which the demuxer takes for a video, and groups
                // of samples: at least a byte of the file for each.
                b"iloc" | b"iinf" | b"sgpd" => {
                    if entries_of_items(kind, payload) > input.len() {
                        return Err(ImplausibleTables);
                    }
                }
                b"hdlr" => match payload.get(8..12) {
                    Some(b"soun") => track.sound = true,
                    Some(b"vide" | b"subp" | b"clcp") => track.other_than_sound = true,
                    _ => {}
                },
                _ => bytes = bytes.max(COMPRESSED_HEADER_BYTES),
            }
        }
    }
    finish(track);
    if samples
        > input
            .len()
            .saturating_mul(SAMPLES_PER_BYTE)
            .saturating_add(SAMPLES_ALWAYS_ALLOWED)
    {
        return Err(ImplausibleTables);
    }
    Ok(SampleTables {
        samples,
        bytes: bytes
            .saturating_add(group_bytes)
            .saturating_add(entries.saturating_mul(SAMPLE_BYTES)),
    })
}

fn entries_of_items(kind: &[u8; 4], payload: &[u8]) -> usize {
    let version = payload.first().copied().unwrap_or_default();
    let (offset, short) = match kind {
        b"iloc" => (6, version < 2),
        b"iinf" => (4, version == 0),
        _ => (8 + 4 * usize::from(version.min(2)), false),
    };
    be_u32(payload, offset) >> if short { 16 } else { 0 }
}

/// A table is made as large as it says, before it is read. It has a sixteenth of room to grow.
fn table_bytes(entries: usize, entry: usize) -> usize {
    let bytes = entries.saturating_mul(entry);
    bytes.saturating_add(bytes / 16)
}

/// The samples of a table that pairs a count with a value, up to the end of the region: the
/// demuxer reads on when a box says it has more entries than fit in it.
fn sum_of_counts(payload: &[u8], start: usize) -> usize {
    let entries = be_u32(payload, start - 4);
    payload
        .get(start..)
        .unwrap_or_default()
        .as_chunks::<8>()
        .0
        .iter()
        .take(entries)
        .map(|entry| be_u32(entry, 0))
        // A negative count is skipped.
        .filter(|count| *count <= i32::MAX as usize)
        .fold(0, usize::saturating_add)
}

/// The file without what can be any bytes: the media data at its top level, and the pictures of a
/// song.
fn header_regions(input: &[u8]) -> Vec<&[u8]> {
    let mut others = Vec::new();
    for media in boxes(input, 0..input.len()) {
        match &media.name {
            b"mdat" => others.push(media.start..media.body.end),
            b"moov" => covers(input, media.body, &mut others),
            _ => {}
        }
    }
    let mut start = 0;
    let mut regions: Vec<&[u8]> = others
        .into_iter()
        .map(|other| {
            let region = &input[start..other.start];
            start = other.end;
            region
        })
        .collect();
    regions.push(&input[start..]);
    regions
}

/// Where the pictures of a song are, and nothing else the demuxer looks into.
fn covers(input: &[u8], movie: Range<usize>, found: &mut Vec<Range<usize>>) {
    let named = |name: &'static [u8; 4], within| {
        boxes(input, within).filter(move |child| child.name == *name)
    };
    for user_data in named(b"udta", movie) {
        for tags in named(b"meta", user_data.body) {
            // The demuxer looks for the first box in it, which may have a version before it.
            let handler = input[tags.body.clone()]
                .as_chunks::<4>()
                .0
                .iter()
                .position(|name| name == b"hdlr");
            let Some(handler) = handler.filter(|at| *at > 0) else {
                continue;
            };
            let first = tags.body.start + (handler - 1) * 4;
            for list in named(b"ilst", first..tags.body.end) {
                found.extend(named(b"covr", list.body).map(|cover| cover.body));
            }
        }
    }
}

struct FoundBox {
    name: [u8; 4],
    /// Where its size is written.
    start: usize,
    body: Range<usize>,
}

/// The boxes that follow each other in `within`, as the demuxer goes through them.
fn boxes(input: &[u8], within: Range<usize>) -> impl Iterator<Item = FoundBox> {
    let mut offset = within.start;
    std::iter::from_fn(move || {
        let input = &input[..within.end];
        let header = input.get(offset..offset + 8)?;
        let (declared, name) = header.split_first_chunk::<4>()?;
        let (size, header) = match u32::from_be_bytes(*declared) {
            0 => (within.end - offset, 8),
            1 => {
                let size = input.get(offset + 8..offset + 16)?.try_into().ok()?;
                let size = usize::try_from(u64::from_be_bytes(size)).unwrap_or(usize::MAX);
                (size, 16)
            }
            size => (size as usize, 8),
        };
        if size < header {
            return None;
        }
        let start = offset;
        offset = start.saturating_add(size).min(within.end);
        Some(FoundBox {
            name: name.try_into().ok()?,
            start,
            body: start + header..offset,
        })
    })
}

const BOXES: [&[u8; 4]; 19] = [
    b"iloc", b"iinf", b"sgpd", b"trak", b"stsz", b"stz2", b"trun", b"stco", b"co64", b"elst",
    b"stts", b"hdlr", b"cmov", b"stss", b"stps", b"ctts", b"sbgp", b"senc", b"saiz",
];

/// The boxes wherever they are, since the demuxer takes them from more places than the format
/// allows: a name with a size in front of it that a box can have.
fn boxes_anywhere(region: &[u8]) -> impl Iterator<Item = (&'static [u8; 4], &[u8])> {
    region
        .windows(4)
        .enumerate()
        .skip(4)
        .filter(|(_, name)| matches!(name[0], b't' | b's' | b'c' | b'e' | b'h' | b'i'))
        .filter_map(move |(offset, name)| {
            let kind = BOXES.into_iter().find(|kind| kind.as_slice() == name)?;
            let size = be_u32(region, offset - 4);
            let payload = &region[offset + 4..];
            let a_box = size < 2 || (8..=payload.len().saturating_add(8)).contains(&size);
            // The demuxer reads a box that says it is longer than its parent up to there.
            (a_box || !matches!(kind, b"cmov" | b"elst" | b"stco" | b"co64" | b"stts"))
                .then_some((kind, payload))
        })
}

fn be_u32(bytes: &[u8], offset: usize) -> usize {
    bytes.get(offset..offset + 4).map_or(0, |bytes| {
        u32::from_be_bytes(bytes.try_into().expect("four bytes were read")) as usize
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native;

    fn boxed(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
        let body = parts.concat();
        let mut output = (body.len() as u32 + 8).to_be_bytes().to_vec();
        output.extend_from_slice(kind);
        output.extend_from_slice(&body);
        output
    }

    fn movie(samples: u32, data: usize) -> Vec<u8> {
        let mut table = vec![0; 8];
        table.extend_from_slice(&samples.to_be_bytes());
        let track = boxed(b"trak", &[&boxed(b"stsz", &[&table])]);
        [
            boxed(b"ftyp", &[b"isom\0\0\0\0"]),
            boxed(b"mdat", &[&vec![0; data]]),
            boxed(b"moov", &[&track]),
        ]
        .concat()
    }

    #[test]
    fn the_samples_of_a_movie_are_counted() {
        assert_eq!(
            sample_tables(&movie(1000, 100)),
            Ok(SampleTables {
                samples: 1000,
                bytes: 1000 * SAMPLE_BYTES
            })
        );
        assert_eq!(
            sample_tables(b"\x1A\x45\xDF\xA3"),
            Ok(SampleTables::default())
        );
    }

    #[test]
    fn a_small_file_cannot_have_millions_of_samples() {
        assert_eq!(
            sample_tables(&movie(20_000_000, 100)),
            Err(ImplausibleTables)
        );
        assert_eq!(sample_tables(&movie(u32::MAX, 100)), Err(ImplausibleTables));
        assert!(sample_tables(&movie(2_000_000, 1 << 20)).is_ok());
    }

    fn table(entries: u32, values: &[u32]) -> Vec<u8> {
        let mut table = vec![0; 4];
        table.extend(entries.to_be_bytes());
        table.extend(values.iter().flat_map(|value| value.to_be_bytes()));
        table
    }

    fn movie_with(tables: &[Vec<u8>]) -> SampleTables {
        let tables: Vec<&[u8]> = tables.iter().map(Vec::as_slice).collect();
        let track = boxed(b"trak", &tables);
        let movie = [
            boxed(b"ftyp", &[b"isom\0\0\0\0"]),
            boxed(b"moov", &[&track]),
        ]
        .concat();
        sample_tables(&movie).unwrap()
    }

    #[test]
    fn a_table_costs_what_it_says_it_holds() {
        const MIB: usize = 1 << 20;
        let entries = 16 * MIB as u32;
        for (kind, entry) in [(b"ctts", 8), (b"stss", 4), (b"stps", 4)] {
            let tables = movie_with(&[boxed(kind, &[&table(entries, &[1, 1])])]);
            assert_eq!(tables.bytes, entry * 17 * MIB);
        }
        let tables = movie_with(&[boxed(b"stts", &[&table(entries, &[1, 1])])]);
        assert_eq!(tables.bytes, 8 * MIB / 16 * 17);
        let tables = movie_with(&[boxed(b"senc", &[&table(entries, &[])])]);
        assert!((9 * 17 * MIB..10 * 17 * MIB).contains(&tables.bytes));
    }

    #[test]
    fn a_small_file_cannot_have_millions_of_pictures() {
        const MANY: [u8; 4] = [0x0C, 0, 0, 0];
        let file = |kind: &[u8; 4], before: &[u8], count: &[u8]| {
            // Longer than the file, as the demuxer takes it.
            let mut table = boxed(kind, &[before, count]);
            table[..4].copy_from_slice(&u32::MAX.to_be_bytes());
            sample_tables(&[boxed(b"ftyp", &[b"avif\0\0\0\0"]), table].concat())
        };
        for (kind, before) in [
            (b"iloc", &[2, 0, 0, 0, 0x44, 0][..]),
            (b"iinf", &[1, 0, 0, 0]),
            (b"sgpd", &[0; 8]),
            (b"sgpd", &[1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
            (b"sgpd", &[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        ] {
            assert_eq!(file(kind, before, &MANY), Err(ImplausibleTables));
            assert!(file(kind, before, &[0, 0, 0, 9]).is_ok());
        }
        // Two bytes in the older versions, and what follows is not part of the count.
        assert!(file(b"iloc", &[0, 0, 0, 0, 0x44, 0], &[0, 1, 0xFF, 0xFF]).is_ok());
        assert!(file(b"iinf", &[0; 4], &[0, 1, 0xFF, 0xFF]).is_ok());
    }

    #[test]
    fn a_count_for_many_samples_costs_them_only_with_groups() {
        let offsets = boxed(b"ctts", &[&table(2, &[1_000_000, 1, 500_000, 1])]);
        let plain = movie_with(std::slice::from_ref(&offsets));
        assert!(plain.bytes < 100);
        let mut groups = b"\0\0\0\0sync".to_vec();
        groups.extend(
            [1u32, 300_000, 1]
                .iter()
                .flat_map(|value| value.to_be_bytes()),
        );
        let grouped = movie_with(&[offsets, boxed(b"sbgp", &[&groups])]);
        assert_eq!(grouped.bytes, plain.bytes + 8 + 4 * 1_800_000);
    }

    #[test]
    fn the_picture_of_a_song_has_no_tables() {
        let table = boxed(b"stsz", &[&[0; 8], &50u32.to_be_bytes()]);
        let song = |picture: &[u8; 4]| {
            let list = boxed(b"ilst", &[&boxed(picture, &[&table])]);
            let tags = boxed(b"meta", &[&[0; 4], &boxed(b"hdlr", &[&[0; 24]]), &list]);
            let movie = boxed(b"moov", &[&boxed(b"udta", &[&tags])]);
            let song = [boxed(b"ftyp", &[b"M4A \0\0\0\0"]), movie, table.clone()].concat();
            sample_tables(&song).unwrap().samples
        };
        assert_eq!(song(b"covr"), 50);
        assert_eq!(song(b"covx"), 100);
    }

    #[test]
    fn a_table_in_the_data_is_not_one() {
        let mut input = movie(10, 100);
        let data = input
            .windows(4)
            .position(|window| window == b"mdat")
            .unwrap()
            + 4;
        input[data..data + 20].copy_from_slice(b"\0\0\0\x14stsz\0\0\0\0\0\0\0\0\xFF\xFF\xFF\xFF");
        assert_eq!(sample_tables(&input).map(|tables| tables.samples), Ok(10));
    }

    fn heif_tables_status(input: &[u8]) -> native::NativeStatus {
        native::NativeStatus::from_code(unsafe {
            native::fluxer_bmff_sample_tables_validate(input.as_ptr().cast(), input.len())
        })
    }

    #[test]
    fn the_tables_of_an_animated_avif_are_checked_before_it_is_opened() {
        const MOST: u32 = 65_536;
        let table = |kind: &[u8; 4], entries: u32| {
            let before: &[u8] = match kind {
                b"stsz" => &[0; 8],
                b"saiz" => &[0; 5],
                _ => &[0; 4],
            };
            boxed(kind, &[before, &entries.to_be_bytes()])
        };
        let ftyp = boxed(b"ftyp", &[b"avis\0\0\0\0"]);
        for kind in [b"stts", b"ctts", b"stsc", b"stsz", b"saiz", b"saio"] {
            // Where it belongs, and where libheif reads it too.
            for parents in [
                &[b"stbl", b"trak", b"moov"][..],
                &[b"moov"],
                &[b"meta"],
                &[],
            ] {
                let file = |entries| {
                    let table = table(kind, entries);
                    let nested = parents.iter().fold(table, |inner, parent| {
                        let version: &[u8] = if *parent == b"meta" { &[0; 4] } else { &[] };
                        boxed(parent, &[version, &inner])
                    });
                    [ftyp.clone(), nested].concat()
                };
                assert_eq!(heif_tables_status(&file(MOST)), native::NativeStatus::Ok);
                assert_eq!(
                    heif_tables_status(&file(MOST + 1)),
                    native::NativeStatus::CodecFailure,
                    "{} in {} boxes",
                    kind.escape_ascii(),
                    parents.len()
                );
            }
            let data = [ftyp.clone(), boxed(b"mdat", &[&table(kind, u32::MAX)])].concat();
            assert_eq!(heif_tables_status(&data), native::NativeStatus::Ok);
        }
        for (kind, before) in [(b"saiz", 9), (b"saio", 8)] {
            let with_kinds = boxed(
                kind,
                &[&[0, 0, 0, 1], &[0; 9][..before], &(MOST + 1).to_be_bytes()],
            );
            assert_eq!(
                heif_tables_status(&[ftyp.clone(), with_kinds].concat()),
                native::NativeStatus::CodecFailure
            );
        }
    }

    #[test]
    fn real_animations_pass_the_check() {
        for file in [
            &include_bytes!("fork_animated_avif_fixtures/ffmpeg_muxer.avif")[..],
            include_bytes!("fork_animated_avif_fixtures/libavif_exif_xmp.avif"),
            include_bytes!("fork_animated_avif_fixtures/exiftool_udta_uuid.avif"),
            include_bytes!("fork_animated_avif_fixtures/still.avif"),
        ] {
            assert_eq!(heif_tables_status(file), native::NativeStatus::Ok);
        }
    }
}
