// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: how many parts an image has, which is counted before a library opens it. Some of them keep a
//! list of its parts, and go through all of it for each new one, so that a small file could keep a
//! place for minutes, or take a lot of memory, before anything asks how many there are. Nothing can
//! interrupt them there.
//!
//! - libjpeg keeps the segments with metadata.
//! - libnsgif and libwebp keep the frames, and only then is the limit for an animation applied.

use super::MediaError;
use crate::media_limits::MediaLimits;
use std::iter;

/// As many as upstream's stripper takes (`MAX_HEADER_SEGMENTS` in `strip/jpeg.rs`). A colour profile or
/// Exif data in several parts has some hundreds at most, and a picture at most a hundred scans.
const MOST_JPEG_SEGMENTS: usize = 4096;
const GIF_HEADER_BYTES: usize = 13;
const GIF_IMAGE_BYTES: usize = 9;

/// An error for an image with more parts than that, and nothing for one that ends early.
pub(super) fn refuse_endless_parts(
    input: &[u8],
    media_limits: &MediaLimits,
) -> Result<(), MediaError> {
    let most_frames = media_limits.animated_frames() as usize;
    if let Some(rest) = input.strip_prefix(b"\xFF\xD8") {
        if jpeg_segments(rest).nth(MOST_JPEG_SEGMENTS).is_some() {
            return Err(MediaError::MediaDecodeFailed);
        }
    } else if input.starts_with(b"GIF8") {
        if gif_frames(input, most_frames).is_none() {
            return Err(MediaError::InvalidImageDimensions);
        }
    } else if input.starts_with(b"RIFF")
        && input.get(8..12) == Some(b"WEBP")
        && webp_frames(&input[12..], most_frames).is_none()
    {
        return Err(MediaError::InvalidImageDimensions);
    }
    Ok(())
}

/// The segments of a JPEG, after its first two bytes: the marker of each, and how long it is.
pub(super) fn jpeg_segments(mut rest: &[u8]) -> impl Iterator<Item = (u8, usize)> {
    iter::from_fn(move || {
        // As libjpeg does it: whatever is not part of a segment is skipped, up to the next marker.
        loop {
            let start = rest.iter().position(|&byte| byte == 0xFF)?;
            rest = &rest[start + 1..];
            let (&marker, after) = rest.split_first()?;
            match marker {
                0xFF => continue,
                0x00 | 0x01 | 0xD0..=0xD8 => rest = after,
                0xD9 => return None,
                _ => {
                    let length = after
                        .first_chunk::<2>()
                        .map_or(0, |length| usize::from(u16::from_be_bytes(*length)));
                    // One that is cut short is the last.
                    rest = after.get(length..).unwrap_or_default();
                    return Some((marker, length));
                }
            }
        }
    })
}

/// How many frames a GIF has, or `None` if there are more than `most`.
fn gif_frames(input: &[u8], most: usize) -> Option<usize> {
    let colours = |flags: u8| {
        if flags & 0x80 == 0 {
            0
        } else {
            3 << ((flags & 7) + 1)
        }
    };
    let mut frames = 0;
    let mut offset = GIF_HEADER_BYTES + colours(input.get(10).copied().unwrap_or(0));
    while let Some(&block) = input.get(offset) {
        offset += 1;
        match block {
            0x2C => {
                frames += 1;
                if frames > most {
                    return None;
                }
                let flags = input.get(offset + GIF_IMAGE_BYTES - 1).copied();
                // And how wide the codes are.
                offset += GIF_IMAGE_BYTES + colours(flags.unwrap_or(0)) + 1;
            }
            // What kind of extension it is.
            0x21 => offset += 1,
            0x3B => break,
            // libnsgif looks for the next block.
            _ => continue,
        }
        while let Some(&length) = input.get(offset) {
            offset += 1 + usize::from(length);
            if length == 0 {
                break;
            }
        }
    }
    Some(frames)
}

/// Likewise, for a WebP.
fn webp_frames(mut rest: &[u8], most: usize) -> Option<usize> {
    let mut frames = 0;
    while let Some((&[ref kind @ .., a, b, c, d], body)) = rest.split_first_chunk::<8>() {
        if kind == b"ANMF" {
            frames += 1;
            if frames > most {
                return None;
            }
        }
        let length = u32::from_le_bytes([a, b, c, d]) as usize;
        let Some(next) = body.get(length.saturating_add(length % 2)..) else {
            break;
        };
        rest = next;
    }
    Some(frames)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_segments_of_a_jpeg_are_found() {
        let jpeg = |before: usize, after: usize| {
            [
                b"\xFF\xE2\0\x02".repeat(before),
                // A scan with an escaped byte, a restart and fill bytes before the next marker.
                b"\xFF\xDA\0\x03\0scan\xFF\0\xFF\xD0scan\xFF".to_vec(),
                b"\xFF\xE1\0\x03\xFF".repeat(after),
                b"\xFF\xD9".to_vec(),
            ]
            .concat()
        };
        let found = |bytes: &[u8]| jpeg_segments(bytes).collect::<Vec<_>>();
        assert_eq!(
            found(&jpeg(2, 1)),
            [(0xE2, 2), (0xE2, 2), (0xDA, 3), (0xE1, 3)]
        );
        assert_eq!(found(&jpeg(3, 5)).len(), 9);
        // What follows the picture is not read, and a segment hides what is in it.
        let more = b"\xFF\xE2\0\x02".repeat(20);
        assert_eq!(found(&[jpeg(1, 1), more.clone()].concat()).len(), 3);
        let hidden = [&b"\xFF\xE1\0\x52"[..], &more].concat();
        assert_eq!(found(&hidden), [(0xE1, 0x52)]);
        for (end, segments) in [
            (&b"\xFF"[..], 0),
            (b"\xFF\xE1", 1),
            (b"\xFF\xE1\0", 1),
            (b"\xFF\xE1\0\x09", 1),
            (b"\xFF\xE1\0\0", 1),
        ] {
            assert_eq!(found(end).len(), segments);
        }
    }

    #[test]
    fn the_frames_of_an_animation_are_counted() {
        let gif = |frames: usize| {
            [
                &b"GIF89a\x01\0\x01\0\x80\0\0colour"[..],
                b"\x21\xFE\x02,,\0",
                &b"\x21\xF9\x04\0\0\0\0\0,\0\0\0\0\x01\0\x01\0\x80colour\x02\x02,,\0"
                    .repeat(frames),
                b";,,,",
            ]
            .concat()
        };
        assert_eq!(gif_frames(&gif(7), 7), Some(7));
        assert_eq!(gif_frames(&gif(7), 6), None);
        let webp = |frames: usize| {
            [
                &b"VP8X\x03\0\0\0abc\0"[..],
                &b"ANMF\x05\0\0\0ANMF1\0".repeat(frames),
                b"ANMF",
            ]
            .concat()
        };
        assert_eq!(webp_frames(&webp(7), 7), Some(7));
        assert_eq!(webp_frames(&webp(7), 6), None);
        for end in 0..gif(1).len() {
            gif_frames(&gif(1)[..end], 7).expect("it ends early");
        }
        for end in 0..webp(1).len() {
            webp_frames(&webp(1)[..end], 7).expect("it ends early");
        }
    }

    #[test]
    fn a_file_with_too_many_parts_is_refused() {
        let limits = MediaLimits::default_from_config();
        let most = limits.animated_frames() as usize;
        let check = |start: &[u8], part: &[u8], times: usize| {
            refuse_endless_parts(&[start, &part.repeat(times)].concat(), &limits)
        };
        let (start, part) = (b"\xFF\xD8", b"\xFF\xE2\0\x02");
        assert_eq!(check(start, part, MOST_JPEG_SEGMENTS), Ok(()));
        assert_eq!(
            check(start, part, MOST_JPEG_SEGMENTS + 1),
            Err(MediaError::MediaDecodeFailed)
        );
        let (start, part) = (b"GIF89a\0\0\0\0\0\0\0", b",\0\0\0\0\0\0\0\0\0\x02\0");
        assert_eq!(check(start, part, most), Ok(()));
        assert_eq!(
            check(start, part, most + 1),
            Err(MediaError::InvalidImageDimensions)
        );
        let (start, part) = (b"RIFF\0\0\0\0WEBP", b"ANMF\0\0\0\0");
        assert_eq!(check(start, part, most), Ok(()));
        assert_eq!(
            check(start, part, most + 1),
            Err(MediaError::InvalidImageDimensions)
        );
        assert_eq!(check(b"BM", b"\xFF\xE2\0\x02", 9000), Ok(()));
    }
}
