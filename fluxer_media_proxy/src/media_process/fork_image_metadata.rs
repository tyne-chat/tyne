// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: what the libraries keep of an image beside its pixels: its colour profile, its Exif data, its
//! texts. They read all of it as soon as they open a file, several copies each. Some of them could be
//! given a limit, but libvips, which opens them, offers no way to. So it is counted first, from the
//! lengths that the file gives.
//!
//! A job looks at its file to say what it needs, and no memory is set aside for it yet. So no image is
//! opened whose metadata takes more than a part of what is left free for that, and those with a lot of
//! it take turns (`look_in_turn`).

use super::{MediaError, PNG_SIGNATURE, fork_part_count::jpeg_segments};
use std::{cell::Cell, collections::HashSet, iter};

/// How often the metadata is in memory: as it is read, as it is handed on, and as it is kept.
/// Measured (`examples/fork_native_memory.rs`): 2 times for a JPEG, up to 6 for a TIFF or a HEIC.
const COPIES: usize = 6;
const PNG_COPIES: usize = 2;
/// What a compressed byte can become.
const MOST_INFLATED: usize = 1032;
/// The most that libvips lets the profile and the texts of a PNG be.
const MOST_PNG_TEXT_BYTES: usize = 60 << 20;
/// What an image may take to be opened. libvips alone keeps a PNG below this.
const MOST_KEPT_BYTES: usize = 128 << 20;
/// What any number of them may take at once.
const LITTLE_KEPT_BYTES: usize = 8 << 20;
/// What may be read of all the pages of a TIFF, which can have the same bytes in each.
const MOST_TIFF_BYTES: usize = 1 << 30;

/// How a job looks at its file.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Turn {
    /// It may open any image.
    Its,
    /// It may open one with a lot of metadata only when it is its turn.
    NotYet,
    /// And it has one of those.
    Wanted,
}

thread_local! {
    static TURN: Cell<Turn> = const { Cell::new(Turn::Its) };
}

/// The image of a job has a lot of metadata: it is to look at it when no other such job does.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WaitsToLook;

/// The memory that the metadata of an image takes while a library has the image open. None of it if
/// it is not to be opened at all.
pub(super) fn kept_bytes(input: &[u8]) -> usize {
    Some(all_bytes(input))
        .filter(|&bytes| bytes <= MOST_KEPT_BYTES)
        .unwrap_or(0)
}

fn all_bytes(input: &[u8]) -> usize {
    if let Some(chunks) = input.strip_prefix(PNG_SIGNATURE) {
        return png_bytes(chunks);
    }
    let bytes = if let Some(rest) = input.strip_prefix(b"\xFF\xD8") {
        jpeg_bytes(rest)
    } else if input.starts_with(b"RIFF") && input.get(8..12) == Some(b"WEBP") {
        webp_bytes(&input[12..])
    } else if input.starts_with(b"\0\0\0\x0cJXL ") {
        jpeg_xl_bytes(input)
    } else if input.get(4..8) == Some(b"ftyp") {
        heif_bytes(input)
    } else {
        Tiff::new(input).map_or(0, |tiff| tiff.metadata_bytes())
    };
    bytes.saturating_mul(COPIES)
}

/// An error for an image that is not to be opened at all.
pub(super) fn refuse_endless_metadata(input: &[u8]) -> Result<(), MediaError> {
    if all_bytes(input) > MOST_KEPT_BYTES {
        return Err(MediaError::TooLargeToProcess);
    }
    Ok(())
}

/// Runs what a job does to say how much memory it needs. Unless `its_turn`, that stops before an
/// image with a lot of metadata is opened. Whoever calls this lets one job at a time have the turn.
pub fn look_in_turn<T>(its_turn: bool, look: impl FnOnce() -> T) -> Result<T, WaitsToLook> {
    TURN.set(if its_turn { Turn::Its } else { Turn::NotYet });
    let looked = look();
    match TURN.replace(Turn::Its) {
        Turn::Wanted => Err(WaitsToLook),
        _ => Ok(looked),
    }
}

/// Comes before an image is opened by a job that has no memory for it yet. The error only ends the
/// look, `look_in_turn` has the reason.
pub(crate) fn ask_to_look(input: &[u8]) -> Result<(), MediaError> {
    if TURN.get() == Turn::Its || kept_bytes(input) <= LITTLE_KEPT_BYTES {
        return Ok(());
    }
    TURN.set(Turn::Wanted);
    Err(MediaError::AllocationFailed)
}

fn png_bytes(mut rest: &[u8]) -> usize {
    let mut texts: usize = 0;
    let mut longest = 0;
    while let Some((&[a, b, c, d, ref kind @ ..], body)) = rest.split_first_chunk::<8>() {
        let length = u32::from_be_bytes([a, b, c, d]) as usize;
        let Some((contents, after)) = body.split_at_checked(length) else {
            break;
        };
        let most = match kind {
            b"iCCP" | b"zTXt" => MOST_INFLATED,
            // After its keyword it says whether it is compressed.
            b"iTXt" => match contents.iter().position(|&byte| byte == 0) {
                Some(end) if contents.get(end + 1) == Some(&0) => 1,
                _ => MOST_INFLATED,
            },
            b"tEXt" | b"eXIf" => 1,
            _ => 0,
        };
        if most > 0 {
            longest = longest.max(length);
        }
        texts = texts.saturating_add(length.saturating_mul(most));
        let Some(next) = after.get(4..) else {
            break;
        };
        rest = next;
    }
    texts.min(MOST_PNG_TEXT_BYTES) * PNG_COPIES + longest
}

/// The four kinds of segments that libvips asks for.
fn jpeg_bytes(rest: &[u8]) -> usize {
    jpeg_segments(rest)
        .filter(|(marker, _)| matches!(marker, 0xE1 | 0xE2 | 0xED | 0xEE))
        .map(|(_, length)| length)
        .sum()
}

fn webp_bytes(mut rest: &[u8]) -> usize {
    let mut bytes = 0;
    while let Some((&[ref kind @ .., a, b, c, d], body)) = rest.split_first_chunk::<8>() {
        let length = u32::from_le_bytes([a, b, c, d]) as usize;
        if matches!(kind, b"ICCP" | b"EXIF" | b"XMP ") {
            bytes += length.min(body.len());
        }
        let Some(next) = body.get(length.saturating_add(length % 2)..) else {
            break;
        };
        rest = next;
    }
    bytes
}

/// Compressed metadata (`brob`) stays compressed (`JxlDecoderSetDecompressBoxes` in
/// fork_job_memory.c).
fn jpeg_xl_bytes(input: &[u8]) -> usize {
    boxes(input)
        .filter(|(kind, _)| matches!(*kind, b"Exif" | b"xml " | b"jumb" | b"brob"))
        .map(|(_, body)| body.len())
        .sum()
}

/// The items of a HEIF or AVIF that are no pictures. libheif reads all of them, whatever they are,
/// and several can be the same bytes of the file.
fn heif_bytes(input: &[u8]) -> usize {
    boxes(input)
        .filter(|(kind, _)| *kind == b"meta")
        .map(|(_, body)| {
            let parts = body.get(4..).unwrap_or_default();
            let of_kind =
                |wanted: &'static [u8; 4]| boxes(parts).filter(move |(kind, _)| *kind == wanted);
            let mut pictures = HashSet::new();
            let mut others = HashSet::new();
            for (_, list) in of_kind(b"iinf") {
                let count_size = if list.first() == Some(&0) { 2 } else { 4 };
                for (_, item) in boxes(list.get(4 + count_size..).unwrap_or_default()) {
                    match picture_item(item) {
                        Some((id, true)) => pictures.insert(id),
                        Some((id, false)) => others.insert(id),
                        None => false,
                    };
                }
            }
            of_kind(b"iloc")
                .map(|(_, places)| {
                    let is_picture = |id| pictures.contains(&id) && !others.contains(&id);
                    item_bytes(places, input.len(), is_picture).unwrap_or(input.len())
                })
                .fold(0, usize::saturating_add)
        })
        .fold(0, usize::saturating_add)
}

/// The number of an item, and whether it is a picture.
fn picture_item(item: &[u8]) -> Option<(u32, bool)> {
    let mut item = Reader { rest: item };
    let version = item.number(1)?;
    item.number(3)?;
    let id = item.number(if version < 3 { 2 } else { 4 })?;
    item.number(2)?;
    let kind = item.number(4).map(|kind| (kind as u32).to_be_bytes());
    let picture = version >= 2
        && matches!(
            kind.as_ref(),
            Some(b"hvc1" | b"av01" | b"grid" | b"iden" | b"iovl" | b"tmap")
        );
    Some((id as u32, picture))
}

/// The bytes of all items but those, of a file with `most` bytes. `None` if the table ends early.
fn item_bytes(places: &[u8], most: usize, leave: impl Fn(u32) -> bool) -> Option<usize> {
    let mut places = Reader { rest: places };
    let version = places.number(1)?;
    places.number(3)?;
    let sizes = places.number(2)? as usize;
    let size = |shift: usize| (sizes >> shift) & 0x0F;
    let id_size = if version < 2 { 2 } else { 4 };
    let mut bytes: usize = 0;
    for _ in 0..places.number(id_size)? {
        let id = places.number(id_size)? as u32;
        places.number(if version == 0 { 2 } else { 4 })?;
        places.number(size(4))?;
        for _ in 0..places.number(2)? {
            places.number(if version == 0 { 0 } else { size(0) })?;
            places.number(size(12))?;
            let length = usize::try_from(places.number(size(8))?).unwrap_or(most);
            if !leave(id) {
                bytes = bytes.saturating_add(length.min(most));
            }
        }
    }
    Some(bytes)
}

struct Reader<'a> {
    rest: &'a [u8],
}

impl Reader<'_> {
    fn number(&mut self, size: usize) -> Option<u64> {
        let (bytes, rest) = self.rest.split_at_checked(size)?;
        self.rest = rest;
        Some(
            bytes
                .iter()
                .fold(0, |number, &byte| number << 8 | u64::from(byte)),
        )
    }
}

/// The boxes that follow one another, with what is in them. One that says it is longer than the rest
/// is taken to end with it.
fn boxes(mut rest: &[u8]) -> impl Iterator<Item = (&[u8; 4], &[u8])> {
    iter::from_fn(move || {
        let (size, after) = rest.split_first_chunk::<4>()?;
        let (kind, _) = after.split_first_chunk::<4>()?;
        let (header, size) = match u32::from_be_bytes(*size) {
            0 => (8, rest.len()),
            1 => {
                let size = u64::from_be_bytes(*rest.get(8..)?.first_chunk::<8>()?);
                (16, usize::try_from(size).unwrap_or(usize::MAX))
            }
            size => (8, size as usize),
        };
        let (whole, next) = rest.split_at(size.clamp(header, rest.len()));
        rest = next;
        Some((kind, &whole[header..]))
    })
}

struct Tiff<'a> {
    input: &'a [u8],
    little: bool,
    /// Offsets and counts are twice as long in a BigTIFF.
    big: bool,
}

impl<'a> Tiff<'a> {
    fn new(input: &'a [u8]) -> Option<Self> {
        let (little, big) = match input.first_chunk::<4>()? {
            b"II*\0" => (true, false),
            b"MM\0*" => (false, false),
            b"II+\0" => (true, true),
            b"MM\0+" => (false, true),
            _ => return None,
        };
        Some(Self { input, little, big })
    }

    fn number(&self, at: usize, size: usize) -> Option<usize> {
        let bytes = self.input.get(at..at.checked_add(size)?)?;
        let add = |number: u64, &byte: &u8| number << 8 | u64::from(byte);
        let number = if self.little {
            bytes.iter().rev().fold(0, add)
        } else {
            bytes.iter().fold(0, add)
        };
        usize::try_from(number).ok()
    }

    /// Of the page that has most. They are open one after the other.
    fn metadata_bytes(&self) -> usize {
        let word = if self.big { 8 } else { 4 };
        let mut most = 0;
        let mut all: usize = 0;
        let mut next = self.number(word, word);
        // No two pages begin at the same place, unless they go round in circles.
        let mut seen = HashSet::new();
        while let Some(page) = next.filter(|&page| page != 0 && seen.insert(page)) {
            let (bytes, after) = self.page_bytes(page, word);
            most = most.max(bytes);
            all = all.saturating_add(bytes);
            if all > MOST_TIFF_BYTES {
                return usize::MAX;
            }
            next = after.and_then(|after| self.number(after, word));
        }
        most
    }

    /// What the tags of a page have, and where the place of the next page is.
    fn page_bytes(&self, page: usize, word: usize) -> (usize, Option<usize>) {
        let count_size = if self.big { 8 } else { 2 };
        let entry_size = 4 + 2 * word;
        let Some(count) = self.number(page, count_size) else {
            return (0, None);
        };
        let entries = page + count_size;
        let mut bytes: usize = 0;
        for index in 0..count.min(self.input.len() / entry_size) {
            let entry = entries + index * entry_size;
            let (Some(kind), Some(values)) =
                (self.number(entry + 2, 2), self.number(entry + 4, word))
            else {
                break;
            };
            let size = match kind {
                3 | 8 => 2,
                4 | 9 | 11 | 13 => 4,
                5 | 10 | 12 | 16..=18 => 8,
                _ => 1,
            };
            bytes = bytes.saturating_add(values.saturating_mul(size).min(self.input.len()));
        }
        let after = count
            .checked_mul(entry_size)
            .and_then(|length| entries.checked_add(length));
        (bytes, after)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut output = PNG_SIGNATURE.to_vec();
        for (kind, contents) in chunks {
            output.extend((contents.len() as u32).to_be_bytes());
            output.extend(*kind);
            output.extend(*contents);
            output.extend(b"csum");
        }
        output
    }

    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        [&(body.len() as u32 + 8).to_be_bytes()[..], kind, body].concat()
    }

    #[test]
    fn a_png_keeps_its_texts_and_its_profile() {
        let picture = (b"IDAT", &[7; 5000][..]);
        let plain = (b"tEXt", &b"key\0value"[..]);
        let compressed = (b"iTXt", &b"key\0\x01\0\0\0abc"[..]);
        let uncompressed = (b"iTXt", &b"key\0\0\0\0\0abc"[..]);
        let profile = (b"iCCP", &b"name\0\0abcd"[..]);
        assert_eq!(kept_bytes(&png(&[picture])), 0);
        assert_eq!(kept_bytes(&png(&[plain, picture])), 2 * 9 + 9);
        assert_eq!(kept_bytes(&png(&[uncompressed])), 2 * 11 + 11);
        assert_eq!(kept_bytes(&png(&[compressed])), 2 * 11 * MOST_INFLATED + 11);
        let both = png(&[profile, picture, plain]);
        assert_eq!(kept_bytes(&both), 2 * (10 * MOST_INFLATED + 9) + 10);
        let long = png(&[(b"zTXt", &[1; 100_000])]);
        assert_eq!(kept_bytes(&long), 2 * MOST_PNG_TEXT_BYTES + 100_000);
        assert_eq!(kept_bytes(&both[1..]), 0, "not a PNG");
    }

    #[test]
    fn a_jpeg_and_a_webp_keep_what_libvips_asks_for() {
        let jpeg = b"\xFF\xD8\xFF\xE1\0\x08Exif\0\0\xFF\xE5\0\x04ab\xFF\xE2\0\x05abc\xFF\xD9";
        assert_eq!(kept_bytes(jpeg), (8 + 5) * COPIES);
        let webp =
            b"RIFF\0\0\0\0WEBPVP8X\x02\0\0\0abICCP\x03\0\0\0abc\0XMP \x02\0\0\0abEXIF\xFF\0\0\0a";
        assert_eq!(kept_bytes(webp), (3 + 2 + 1) * COPIES);
    }

    #[test]
    fn a_jpeg_xl_keeps_its_boxes_as_they_are() {
        let input = [
            boxed(b"JXL ", b"\r\n\x87\n"),
            boxed(b"Exif", &[0; 100]),
            boxed(b"jxlp", &[0; 1000]),
            boxed(b"brob", b"xml compressed"),
            b"\0\0\0\0xml rest".to_vec(),
        ]
        .concat();
        assert_eq!(kept_bytes(&input), (100 + 14 + 4) * COPIES);
    }

    /// With items of these kinds, as long as they say.
    fn heif(version: u8, items: &[(&[u8; 4], u32)]) -> Vec<u8> {
        let mut names = vec![version, 0, 0, 0];
        let mut places = vec![version, 0, 0, 0, 0x44, 0];
        let wide = version == 2;
        let count = items.len() as u32;
        if version == 0 {
            names.extend((count as u16).to_be_bytes());
        } else {
            names.extend(count.to_be_bytes());
        }
        let number = |value: u32| value.to_be_bytes()[if wide { 0 } else { 2 }..].to_vec();
        places.extend(number(count));
        for (id, (kind, length)) in (1..).zip(items) {
            let info = [
                &[if wide { 3 } else { 2 }, 0, 0, 0][..],
                &number(id),
                &[0; 2],
                *kind,
            ];
            names.extend(boxed(b"infe", &info.concat()));
            places.extend(number(id));
            places.extend(vec![0; if version == 0 { 2 } else { 4 }]);
            places.extend([0, 1, 0, 0, 0, 0]);
            places.extend(length.to_be_bytes());
        }
        let meta = [vec![0; 4], boxed(b"iinf", &names), boxed(b"iloc", &places)].concat();
        [
            boxed(b"ftyp", b"heic\0\0\0\0"),
            boxed(b"meta", &meta),
            boxed(b"mdat", &[0; 2000]),
        ]
        .concat()
    }

    #[test]
    fn a_heif_keeps_every_item_that_is_no_picture() {
        for version in 0..3 {
            let input = heif(
                version,
                &[(b"hvc1", 1500), (b"Exif", 100), (b"mime", 50), (b"what", 7)],
            );
            assert_eq!(kept_bytes(&input), 157 * COPIES, "version {version}");
            // The same bytes count each time.
            let input = heif(version, &[(b"Exif", 2000); 9]);
            assert_eq!(kept_bytes(&input), 9 * 2000 * COPIES);
            let longer = heif(version, &[(b"Exif", u32::MAX)]);
            assert_eq!(kept_bytes(&longer), longer.len() * COPIES);
        }
        let mut input = heif(0, &[(b"Exif", 1)]);
        let places = input.windows(4).position(|name| name == b"iloc").unwrap();
        input[places + 10..places + 12].fill(0xFF);
        assert_eq!(kept_bytes(&input), input.len() * COPIES, "it ends early");
    }

    /// Pages with tags of a type and a number of values, and where the next page is.
    fn tiff(little: bool, big: bool, pages: &[(&[(u16, u64)], u64)]) -> Vec<u8> {
        let order = |mut bytes: Vec<u8>| {
            if little {
                bytes.reverse();
            }
            bytes
        };
        let short = |value: u16| order(value.to_be_bytes().to_vec());
        let word = |value: u64| {
            let bytes = value.to_be_bytes();
            order(bytes[if big { 0 } else { 4 }..].to_vec())
        };
        let mut output = if little { b"II" } else { b"MM" }.to_vec();
        output.extend(short(if big { 43 } else { 42 }));
        if big {
            output.extend([short(8), short(0)].concat());
        }
        output.extend(word(100));
        for (index, (tags, next)) in pages.iter().enumerate() {
            output.resize(100 * (index + 1), 0);
            output.extend(if big {
                word(tags.len() as u64)
            } else {
                short(tags.len() as u16)
            });
            for &(kind, count) in *tags {
                output.extend([short(700), short(kind), word(count), word(0)].concat());
            }
            output.extend(word(*next));
        }
        output.resize(100_000, 0);
        output
    }

    #[test]
    fn a_tiff_keeps_the_tags_of_a_page() {
        for (little, big) in [(true, false), (false, false), (true, true), (false, true)] {
            let few: &[(u16, u64)] = &[(1, 10)];
            let many: &[(u16, u64)] = &[(3, 10), (4, 10), (5, 10)];
            let input = tiff(little, big, &[(few, 200), (many, 300), (few, 0)]);
            assert_eq!(kept_bytes(&input), 140 * COPIES, "{little} {big}");
            let round = tiff(little, big, &[(few, 200), (many, 100)]);
            assert_eq!(kept_bytes(&round), 140 * COPIES);
            let endless: &[(u16, u64)] = &[(1, u64::from(u32::MAX))];
            let input = tiff(little, big, &[(endless, u64::from(u32::MAX))]);
            assert_eq!(kept_bytes(&input), input.len() * COPIES);
        }
    }

    #[test]
    fn a_file_that_ends_early_is_no_trouble() {
        let tags: &[(u16, u64)] = &[(1, 10), (16, 10)];
        for whole in [
            png(&[(b"iTXt", b"key"), (b"tEXt", b"key\0value")]),
            heif(0, &[(b"hvc1", 5), (b"Exif", 5)]),
            heif(2, &[(b"Exif", 5)]),
            tiff(true, false, &[(tags, 200), (tags, 0)])[..300].to_vec(),
            tiff(false, true, &[(tags, 200), (tags, 0)])[..300].to_vec(),
        ] {
            for length in 0..whole.len() {
                all_bytes(&whole[..length]);
            }
        }
    }

    #[test]
    fn an_image_with_too_much_is_not_opened_and_others_take_turns() {
        let with = |length: usize| png(&[(b"tEXt", &vec![b'x'; length][..])]);
        let most = with(MOST_KEPT_BYTES / (PNG_COPIES + 1));
        assert_eq!(refuse_endless_metadata(&most), Ok(()));
        assert!(kept_bytes(&most) > 0);
        let more = with(MOST_KEPT_BYTES / (PNG_COPIES + 1) + 1);
        assert_eq!(
            refuse_endless_metadata(&more),
            Err(MediaError::TooLargeToProcess)
        );
        assert_eq!(kept_bytes(&more), 0);
        let little = with(LITTLE_KEPT_BYTES / (PNG_COPIES + 1));
        for input in [&little, &more] {
            assert_eq!(look_in_turn(false, || ask_to_look(input)), Ok(Ok(())));
        }
        assert_eq!(look_in_turn(false, || ask_to_look(&most)), Err(WaitsToLook));
        assert_eq!(look_in_turn(true, || ask_to_look(&most)), Ok(Ok(())));
        assert_eq!(ask_to_look(&most), Ok(()), "whoever keeps no turns");
    }

    #[test]
    fn a_tiff_whose_pages_share_a_lot_is_not_opened() {
        // Each page is read for itself, which takes minutes with thousands of them.
        let tag: &[(u16, u64)] = &[(1, 10_000_000)];
        let pages: Vec<_> = (2..=200).map(|page| (tag, page * 100)).collect();
        let mut input = tiff(true, false, &pages);
        input.resize(10_000_000, 0);
        assert!(refuse_endless_metadata(&input).is_err());
        assert!(refuse_endless_metadata(&tiff(true, false, &pages)).is_ok());
    }
}
