// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: stripping an image that the proxy cannot decode, because it is larger than what it decodes
//! or because libvips cannot read it. Upstream refuses such a file, though most formats are stripped
//! without decoding: their metadata has places of its own, which are left out of the copy.
//!
//! A JPEG that has to be turned is upstream's exception. It is decoded, turned and encoded again,
//! so that nothing of its Exif data stays. One that cannot be keeps a single value of it: how it is
//! to be turned.

use super::{StrippedImage, fork_box_rest, gif, heif, jpeg, jxl, png, strip_image_metadata, webp};
use crate::{
    media_limits::MediaLimits,
    media_process::{
        MediaError, NativeCost, PNG_SIGNATURE,
        fork_image_memory::{IMAGE_FIXED_BYTES, strip_bytes},
        fork_image_metadata::{ask_to_look, kept_bytes},
        image_probe::probe_image_dims,
        native_runtime::ensure_vips_init,
    },
    mime,
};

const PNG_HEADER_BYTES: usize = 13;
/// What a chunk has around its contents: their length, its kind and a checksum.
const PNG_CHUNK_BYTES: usize = 12;
const SOI: [u8; 2] = [0xFF, 0xD8];
const SOS: u8 = 0xDA;
const APP0: u8 = 0xE0;
const APP1: u8 = 0xE1;
const EXIF: &[u8] = b"Exif\0\0";
const ORIENTATION: u16 = 0x0112;
const SHORT: u16 = 3;
const UPRIGHT: u8 = 1;

/// `strip_image_metadata`, and without decoding where that fails. The size of such an image is
/// given as zero.
pub fn fork_strip_image(
    input: &[u8],
    media_limits: &MediaLimits,
    deadline_ms: Option<i64>,
) -> Result<StrippedImage, MediaError> {
    fork_box_rest::refuse_long_tables(mime::sniff(input).mime, input)?;
    match needed_to_strip_as_upstream(input, media_limits) {
        Ok(_) => strip_image_metadata(input, media_limits, deadline_ms)
            .or_else(|refused| strip_undecoded(input, refused)),
        Err(refused) => strip_undecoded(input, refused),
    }
}

/// What `fork_strip_image` needs besides the file.
pub fn fork_strip_cost(input: &[u8], media_limits: &MediaLimits) -> Result<NativeCost, MediaError> {
    ensure_vips_init()?;
    // Without decoding. It was tried, and that keeps what a library has read by then.
    let copies = input
        .len()
        .saturating_mul(2)
        .saturating_add(kept_bytes(input));
    ask_to_look(input)?;
    let needed = needed_to_strip_as_upstream(input, media_limits).unwrap_or(copies);
    Ok(NativeCost::Bytes(IMAGE_FIXED_BYTES.saturating_add(needed)))
}

/// An error if the image cannot be decoded, or takes more memory for it than a job can have.
fn needed_to_strip_as_upstream(
    input: &[u8],
    media_limits: &MediaLimits,
) -> Result<usize, MediaError> {
    let dims = probe_image_dims(media_limits, input)?;
    let needed = strip_bytes(input, mime::sniff(input).mime, dims);
    let most = media_limits
        .native_memory_budget_bytes()
        .saturating_sub(IMAGE_FIXED_BYTES);
    if needed > most {
        return Err(MediaError::TooLargeToProcess);
    }
    Ok(needed)
}

fn strip_undecoded(input: &[u8], refused: MediaError) -> Result<StrippedImage, MediaError> {
    // The next try may well decode it.
    if matches!(
        refused,
        MediaError::AllocationFailed | MediaError::RequestTimeout
    ) {
        return Err(refused);
    }
    let sniffed = mime::sniff(input).mime;
    // libvips reads every JPEG XL, so that this one is damaged, or something else: two bytes are all
    // that it is known by.
    if sniffed == "image/jxl" && refused == MediaError::MediaDecodeFailed {
        return Err(refused);
    }
    let bytes = match sniffed {
        "image/jpeg" => with_orientation(jpeg::strip_segments(input)?, orientation(input))?,
        "image/png" | "image/apng" => png::strip_chunks(whole_png(input)?)?,
        "image/webp" => webp::strip_chunks(input)?,
        "image/gif" => gif::strip_blocks(input)?,
        "image/avif" | "image/heic" | "image/heif" => heif::strip_items(input)?,
        "image/jxl" => jxl::strip_boxes(input)?,
        _ => return Err(refused),
    };
    Ok(StrippedImage {
        bytes: fork_box_rest::without_rest(sniffed, input, bytes)?,
        content_type: sniffed,
        width: 0,
        height: 0,
    })
}

/// The same PNG if its chunks follow one another as they should. In a damaged one, a chunk that is
/// kept may reach over others that are not, and would take them along.
fn whole_png(input: &[u8]) -> Result<&[u8], MediaError> {
    let mut rest = input
        .strip_prefix(PNG_SIGNATURE)
        .ok_or(MediaError::MediaDecodeFailed)?;
    let mut first = true;
    while let Some((&[a, b, c, d, ref kind @ ..], _)) = rest.split_first_chunk::<8>() {
        let length = u32::from_be_bytes([a, b, c, d]) as usize;
        let known = match kind {
            b"IHDR" => first && length == PNG_HEADER_BYTES,
            b"PLTE" | b"IDAT" | b"IEND" => !first,
            // A decoder may leave these out, and it cannot read a picture with any other.
            _ => !first && kind[0].is_ascii_lowercase() && kind.is_ascii(),
        };
        let chunk = length.saturating_add(PNG_CHUNK_BYTES);
        if !known || chunk > rest.len() {
            break;
        }
        if kind == b"IEND" {
            return Ok(input);
        }
        first = false;
        rest = &rest[chunk..];
    }
    Err(MediaError::MediaDecodeFailed)
}

/// How the first Exif data of a JPEG says it is to be turned.
fn orientation(input: &[u8]) -> u8 {
    let mut offset = SOI.len();
    while let Some((marker, segment)) = segment_at(input, &mut offset) {
        if marker == APP1
            && let Some(tiff) = segment.strip_prefix(EXIF)
        {
            return tiff_orientation(tiff).unwrap_or(UPRIGHT);
        }
    }
    UPRIGHT
}

/// The marker and the contents of the segment at `offset`, which moves behind it. `None` where the
/// picture begins.
fn segment_at<'a>(input: &'a [u8], offset: &mut usize) -> Option<(u8, &'a [u8])> {
    while input.get(*offset..*offset + 2)? == [0xFF, 0xFF] {
        *offset += 1;
    }
    let &[0xFF, marker, high, low] = input.get(*offset..*offset + 4)? else {
        return None;
    };
    if marker == SOS {
        return None;
    }
    let start = *offset + 4;
    let end = *offset + 2 + usize::from(u16::from_be_bytes([high, low]));
    *offset = end;
    Some((marker, input.get(start..end)?))
}

fn tiff_orientation(tiff: &[u8]) -> Option<u8> {
    let little = match tiff.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let short = |at: usize| -> Option<u16> {
        let bytes = tiff.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    };
    let bytes = tiff.get(4..8)?.try_into().ok()?;
    let directory = usize::try_from(if little {
        u32::from_le_bytes(bytes)
    } else {
        u32::from_be_bytes(bytes)
    })
    .ok()?;
    let entry = (0..usize::from(short(directory)?))
        .map_while(|index| directory.checked_add(2 + index * 12))
        .find(|entry| short(*entry) == Some(ORIENTATION))?;
    if short(entry.checked_add(2)?)? != SHORT {
        return None;
    }
    let value = u8::try_from(short(entry.checked_add(8)?)?).ok()?;
    (1..=8).contains(&value).then_some(value)
}

/// A JPEG without Exif data, with this in it.
fn with_orientation(mut stripped: Vec<u8>, orientation: u8) -> Result<Vec<u8>, MediaError> {
    if orientation == UPRIGHT {
        return Ok(stripped);
    }
    let mut at = SOI.len();
    let mut next = at;
    while let Some((APP0, _)) = segment_at(&stripped, &mut next) {
        at = next;
    }
    let segment = orientation_segment(orientation);
    stripped
        .try_reserve_exact(segment.len())
        .map_err(|_| MediaError::AllocationFailed)?;
    stripped.splice(at..at, segment);
    Ok(stripped)
}

fn orientation_segment(orientation: u8) -> [u8; 36] {
    let mut segment =
        *b"\xFF\xE1\0\x22Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\0\0\0\0\0\0\0";
    segment[29] = orientation;
    segment
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"51.5074N-0.1278W";

    fn limits() -> MediaLimits {
        MediaLimits::default_from_config()
    }

    fn holds(haystack: &[u8], needle: &[u8]) -> bool {
        haystack
            .windows(needle.len())
            .any(|window| window == needle)
    }

    fn segment(marker: u8, body: &[u8]) -> Vec<u8> {
        let length = u16::try_from(body.len() + 2).expect("it is short");
        [&[0xFF, marker], &length.to_be_bytes()[..], body].concat()
    }

    /// Exif data as cameras write it, with the place after the orientation.
    fn exif(little: bool, orientation: u16) -> Vec<u8> {
        let short = |value: u16| {
            if little {
                value.to_le_bytes()
            } else {
                value.to_be_bytes()
            }
        };
        let long = |value: u32| {
            if little {
                value.to_le_bytes()
            } else {
                value.to_be_bytes()
            }
        };
        [
            EXIF,
            if little { b"II*\0" } else { b"MM\0*" },
            &long(8),
            &short(2),
            &[short(0x010F), short(2)].concat(),
            &[long(16), long(38)].concat(),
            &[short(ORIENTATION), short(SHORT)].concat(),
            &long(1),
            &[short(orientation), [0, 0]].concat(),
            &long(0),
            SECRET,
        ]
        .concat()
    }

    /// A JPEG as large as its header says, which nobody could decode.
    fn jpeg(width: u16, height: u16, exif: &[u8]) -> Vec<u8> {
        let frame = [
            &[8][..],
            &height.to_be_bytes(),
            &width.to_be_bytes(),
            &[1, 1, 0x11, 0],
        ]
        .concat();
        [
            &SOI[..],
            &segment(APP0, b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0"),
            &segment(APP1, exif),
            &segment(0xDB, &[&[0][..], &[1; 64]].concat()),
            &segment(0xC0, &frame),
            &segment(0xC4, &[&[0][..], &[1], &[0; 15], &[0]].concat()),
            &segment(0xC4, &[&[0x10][..], &[1], &[0; 15], &[0]].concat()),
            &segment(SOS, &[1, 1, 0, 0, 63, 0]),
            &[0; 64],
            &[0xFF, 0xD9],
        ]
        .concat()
    }

    #[test]
    fn a_jpeg_too_large_to_decode_keeps_only_how_it_is_turned() {
        for (little, turned) in [(true, 6), (false, 8), (false, 1), (true, 9)] {
            let input = jpeg(65_000, 40_000, &exif(little, turned));
            assert!(probe_image_dims(&limits(), &input).is_err());
            let stripped = fork_strip_image(&input, &limits(), None).expect("it is stripped");
            assert!(!holds(&stripped.bytes, SECRET));
            assert_eq!((stripped.width, stripped.height), (0, 0));
            let expected = if turned == 6 || turned == 8 {
                turned
            } else {
                1
            };
            assert_eq!(u16::from(orientation(&stripped.bytes)), expected);
            assert_eq!(holds(&stripped.bytes, EXIF), expected != 1);
            assert_eq!(
                stripped.bytes[2..20],
                input[2..20],
                "the JFIF segment is still first"
            );
            assert_eq!(
                stripped.bytes[stripped.bytes.len() - 90..],
                input[input.len() - 90..]
            );
            let again = fork_strip_image(&stripped.bytes, &limits(), None).expect("again");
            assert_eq!(again.bytes, stripped.bytes);
        }
    }

    #[test]
    fn a_turned_jpeg_is_not_decoded_if_that_takes_too_much() {
        let input = jpeg(4000, 3000, &exif(true, 6));
        assert!(needed_to_strip_as_upstream(&input, &limits()).is_ok());
        let little = limits().with_native_memory_budget(IMAGE_FIXED_BYTES + (20 << 20));
        assert_eq!(
            needed_to_strip_as_upstream(&input, &little),
            Err(MediaError::TooLargeToProcess)
        );
        let stripped = fork_strip_image(&input, &little, None).expect("it is stripped");
        assert!(!holds(&stripped.bytes, SECRET));
        assert_eq!(orientation(&stripped.bytes), 6);
        let upright = jpeg(4000, 3000, &exif(true, 1));
        assert!(needed_to_strip_as_upstream(&upright, &little).is_ok());
    }

    #[test]
    fn exif_data_that_makes_no_sense_turns_nothing() {
        let whole = exif(true, 6);
        let tiff = &whole[EXIF.len()..];
        assert_eq!(tiff_orientation(tiff), Some(6));
        for length in 0..tiff.len() - SECRET.len() - 6 {
            assert_eq!(tiff_orientation(&tiff[..length]), None, "{length}");
        }
        let mut far = tiff.to_vec();
        far[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(tiff_orientation(&far), None);
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let chunk = |kind: &[u8], body: &[u8]| {
            let length = u32::try_from(body.len()).expect("it is short");
            [&length.to_be_bytes()[..], kind, body, &[0; 4]].concat()
        };
        let header = [
            &width.to_be_bytes()[..],
            &height.to_be_bytes(),
            &[8, 2, 0, 0, 0],
        ]
        .concat();
        [
            b"\x89PNG\r\n\x1a\n".to_vec(),
            chunk(b"IHDR", &header),
            chunk(b"tEXt", &[b"Location\0", SECRET].concat()),
            chunk(b"IDAT", b"pixels"),
            chunk(b"IEND", b""),
        ]
        .concat()
    }

    #[test]
    fn other_formats_too_large_to_decode_are_stripped() {
        let input = png(40_000, 40_000);
        let stripped = fork_strip_image(&input, &limits(), None).expect("it is stripped");
        assert!(holds(&input, SECRET) && !holds(&stripped.bytes, SECRET));
        assert!(holds(&stripped.bytes, b"pixels"));
    }

    #[test]
    fn a_damaged_png_that_cannot_be_decoded_is_refused() {
        let whole = png(40_000, 40_000);
        let header = PNG_SIGNATURE.len();
        let text = header + PNG_CHUNK_BYTES + PNG_HEADER_BYTES;
        let damaged = [
            (
                header,
                &[0x61, 0x4D, 0x4D, 0x4D][..],
                "a header of any length",
            ),
            (header + 4, b"IDAT", "no header"),
            (text + 4, b"TEXT", "a kind that no decoder knows"),
            (text, &[0, 0, 1, 0], "a text that ends after the file"),
        ];
        for (at, bytes, name) in damaged {
            let mut input = whole.clone();
            input[at..at + bytes.len()].copy_from_slice(bytes);
            assert!(fork_strip_image(&input, &limits(), None).is_err(), "{name}");
        }
        for length in 0..whole.len() {
            assert!(
                fork_strip_image(&whole[..length], &limits(), None).is_err(),
                "{length}"
            );
        }
    }

    #[test]
    fn a_jpeg_xl_that_cannot_be_decoded_is_refused() {
        let starts = [
            &b"\xff\x0a\xff\xff"[..],
            // The second box ends with the file, and would take the rest along.
            b"\0\0\0\x0cJXL \r\n\x87\n\0\0\0\0ftypjxl ",
        ];
        for start in starts {
            let input = [start, SECRET].concat();
            assert_eq!(mime::sniff(&input).mime, "image/jxl");
            assert!(fork_strip_image(&input, &limits(), None).is_err());
        }
    }

    #[test]
    fn a_tiff_that_cannot_be_decoded_is_refused() {
        let input = b"II*\0\x08\0\0\0\0\0\0\0\0\0";
        assert!(fork_strip_image(input, &limits(), None).is_err());
    }
}
