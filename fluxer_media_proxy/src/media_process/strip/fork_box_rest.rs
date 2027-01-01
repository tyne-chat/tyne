// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the boxes of a file in which upstream's strippers look for no metadata, because it is in
//! none of those that they know. Here a file keeps the boxes that an image is made of, and no others.
//!
//! HEIF and AVIF (`heif.rs`): beside the image, XMP, content credentials and what phones add, such as
//! the film of a moving photo, which has its own place and sound. In an animation, what it says about
//! itself, as a video does, with when it was made. They are made empty where they are, so that
//! nothing that is found by its offset moves.
//!
//! JPEG XL (`jxl.rs`): any box of a kind of its own. Nothing in the file is found by its offset.

use super::heif::{BoxSpan, read_box};
use crate::media_process::MediaError;

/// What may be beside each other in a HEIF or AVIF file.
const IMAGE: [&[u8; 4]; 8] = [
    b"ftyp", b"styp", b"meta", b"mdat", b"moov", b"moof", b"mfra", b"sidx",
];
/// The picture in one or several parts, what finds its frames, and its brighter version.
const JPEG_XL: [&[u8; 4]; 7] = [
    b"JXL ", b"ftyp", b"jxll", b"jxlc", b"jxlp", b"jxli", b"jhgm",
];
const JPEG_XL_CONTAINER: &[u8] = b"\0\0\0\x0cJXL ";
/// A file is of a handful of types. A longer list of them has taken other boxes in.
const MOST_TYPES_BYTES: usize = 1024;
/// What a HEIF or AVIF says about its items takes some kilobytes, and upstream's stripper several
/// times their size to go through them. The items themselves may be in there as well, in `idat`.
const MOST_TABLES_BYTES: usize = 1024 * 1024;

/// An error for a HEIF or AVIF with so many items that going through them would take a lot of memory.
pub(super) fn refuse_long_tables(sniffed: &str, input: &[u8]) -> Result<(), MediaError> {
    if !matches!(sniffed, "image/avif" | "image/heic" | "image/heif") {
        return Ok(());
    }
    let mut tables = 0;
    let mut offset = 0;
    while offset < input.len() {
        let span = read_box(input, offset, input.len())?;
        offset = span.end;
        if &span.kind != b"meta" {
            continue;
        }
        let mut inside = span.body + 4;
        while inside < span.end {
            let part = read_box(input, inside, span.end)?;
            inside = part.end;
            if &part.kind != b"idat" {
                tables += part.end - part.start;
            }
        }
    }
    if tables > MOST_TABLES_BYTES {
        return Err(MediaError::MediaDecodeFailed);
    }
    Ok(())
}

/// `sniffed` is the type of the file `input`, and `bytes` are what its stripper made of it.
pub(super) fn without_rest(
    sniffed: &str,
    input: &[u8],
    mut bytes: Vec<u8>,
) -> Result<Vec<u8>, MediaError> {
    match sniffed {
        "image/avif" | "image/heic" | "image/heif" => {
            blank_within(&mut bytes, input, 0, input.len(), false)?;
            Ok(bytes)
        }
        // Without a container, a JPEG XL is its picture and nothing else.
        "image/jxl" if bytes.starts_with(JPEG_XL_CONTAINER) => jpeg_xl_boxes(&bytes),
        _ => Ok(bytes),
    }
}

fn jpeg_xl_boxes(input: &[u8]) -> Result<Vec<u8>, MediaError> {
    let mut output = Vec::with_capacity(input.len());
    let mut offset = 0;
    while offset < input.len() {
        let span = read_box(input, offset, input.len())?;
        offset = span.end;
        if JPEG_XL.contains(&&span.kind) {
            output.extend_from_slice(&input[span.start..span.end]);
        }
    }
    Ok(output)
}

/// The boxes are where they were in `input`. In a damaged file, an item that was made empty can have
/// reached over the start of a box, and what comes after it would go, or stay, by mistake.
fn blank_within(
    bytes: &mut [u8],
    input: &[u8],
    mut offset: usize,
    end: usize,
    in_movie: bool,
) -> Result<(), MediaError> {
    while offset < end {
        let span = read_box(input, offset, end)?;
        offset = span.end;
        let still = read_box(bytes, span.start, end)?;
        // The stripper writes this one again, with fewer items and an empty box for the difference.
        let shorter = !in_movie && &span.kind == b"meta";
        if still.kind != span.kind || (still.end != span.end && !shorter) {
            return Err(MediaError::MediaDecodeFailed);
        }
        match &span.kind {
            kind if !in_movie && !IMAGE.contains(&kind) => make_empty(bytes, &span),
            b"ftyp" | b"styp" if span.end - span.body > MOST_TYPES_BYTES => {
                return Err(MediaError::MediaDecodeFailed);
            }
            b"uuid" | b"free" | b"skip" | b"udta" => make_empty(bytes, &span),
            b"moov" | b"moof" | b"trak" | b"traf" | b"mdia" => {
                blank_within(bytes, input, span.body, span.end, true)?;
            }
            b"mvhd" | b"tkhd" | b"mdhd" => forget_times(bytes, &span)?,
            // Its items can be anywhere in the file.
            b"meta" if in_movie => return Err(MediaError::MediaDecodeFailed),
            _ => {}
        }
    }
    Ok(())
}

fn make_empty(bytes: &mut [u8], span: &BoxSpan) {
    bytes[span.start + 4..span.start + 8].copy_from_slice(b"free");
    bytes[span.body..span.end].fill(0);
}

/// When a movie, track or media was made, and changed.
fn forget_times(bytes: &mut [u8], span: &BoxSpan) -> Result<(), MediaError> {
    let body = &mut bytes[span.body..span.end];
    let both = if body.first() == Some(&1) { 16 } else { 8 };
    body.get_mut(4..4 + both)
        .ok_or(MediaError::MediaDecodeFailed)?
        .fill(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"GPS59.33";

    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let length = u32::try_from(body.len() + 8).expect("it is short");
        [&length.to_be_bytes()[..], kind, body].concat()
    }

    fn secrets(bytes: &[u8]) -> usize {
        bytes
            .windows(SECRET.len())
            .filter(|window| *window == SECRET)
            .count()
    }

    #[test]
    fn metadata_outside_of_items_goes_and_nothing_moves() {
        let image = boxed(b"mdat", b"the picture");
        let input = [
            boxed(b"ftyp", b"heic\0\0\0\0"),
            boxed(b"uuid", SECRET),
            boxed(b"free", SECRET),
            boxed(b"mpvd", &boxed(b"ftyp", SECRET)),
            boxed(
                b"moov",
                &[
                    boxed(b"udta", SECRET),
                    boxed(
                        b"trak",
                        &[
                            boxed(b"tkhd", &[&[0; 4][..], SECRET, b"track"].concat()),
                            boxed(b"udta", SECRET),
                        ]
                        .concat(),
                    ),
                ]
                .concat(),
            ),
            image.clone(),
        ]
        .concat();
        assert_eq!(secrets(&input), 6);
        let output = without_rest("image/heic", &input, input.clone()).expect("it is whole");
        assert_eq!(secrets(&output), 0);
        assert_eq!(output.len(), input.len());
        assert!(output.ends_with(&image));
        assert!(output.windows(5).any(|window| window == b"track"));
        assert_eq!(
            without_rest("image/heic", &output, output.clone()).expect("again"),
            output
        );
        assert_eq!(
            without_rest("image/png", &input, input.clone()).expect("left alone"),
            input
        );
    }

    #[test]
    fn a_jpeg_xl_keeps_what_its_picture_is_made_of() {
        let signature = boxed(b"JXL ", b"\r\n\x87\n");
        let parts = [
            boxed(b"ftyp", b"jxl \0\0\0\0jxl "),
            boxed(b"jxll", &[10]),
            boxed(b"jxlc", b"\xff\x0athe picture"),
        ]
        .concat();
        let input = [
            signature.clone(),
            boxed(b"uuid", SECRET),
            parts.clone(),
            boxed(b"avif", SECRET),
        ]
        .concat();
        let output = without_rest("image/jxl", &input, input.clone()).expect("it is whole");
        assert_eq!(output, [signature, parts].concat());
        assert!(without_rest("image/jxl", &input, input[..input.len() - 1].to_vec()).is_err());
        let bare = b"\xff\x0athe picture".to_vec();
        assert_eq!(
            without_rest("image/jxl", &bare, bare.clone()).expect("no boxes"),
            bare
        );
    }

    #[test]
    fn a_list_of_types_that_goes_on_is_refused() {
        let whole = [boxed(b"ftyp", b"heic\0\0\0\0"), boxed(b"uuid", &[1; 2000])].concat();
        assert!(without_rest("image/heic", &whole, whole.clone()).is_ok());
        // A length of zero reaches to the end of the file.
        let damaged = [&[0; 4], &whole[4..]].concat();
        assert!(without_rest("image/heic", &damaged, damaged.clone()).is_err());
    }

    #[test]
    fn a_box_whose_start_was_made_empty_is_refused() {
        let input = [
            boxed(b"ftyp", b"heic\0\0\0\0"),
            boxed(b"mdat", b"the picture"),
            boxed(
                b"moov",
                &[boxed(b"trak", b""), boxed(b"udta", SECRET)].concat(),
            ),
        ]
        .concat();
        assert!(without_rest("image/heic", &input, input.clone()).is_ok());
        for damaged in [16..24, 16..20, 35..43, 43..51] {
            let mut bytes = input.clone();
            bytes[damaged.clone()].fill(0);
            assert!(
                without_rest("image/heic", &input, bytes).is_err(),
                "{damaged:?}"
            );
        }
    }

    #[test]
    fn a_heif_with_endless_tables_is_refused() {
        let with = |kind, length| {
            let inside = [&[0; 4][..], &boxed(kind, &vec![0; length])].concat();
            [boxed(b"ftyp", b"heic\0\0\0\0"), boxed(b"meta", &inside)].concat()
        };
        let long = MOST_TABLES_BYTES + 1;
        assert!(refuse_long_tables("image/heic", &with(b"iinf", 5000)).is_ok());
        assert!(refuse_long_tables("image/heic", &with(b"idat", long)).is_ok());
        assert!(refuse_long_tables("image/heic", &with(b"iinf", long)).is_err());
        assert!(refuse_long_tables("image/png", &with(b"iinf", long)).is_ok());
    }

    #[test]
    fn items_of_a_movie_are_refused() {
        let input = boxed(b"moov", &boxed(b"meta", b"\0\0\0\0"));
        assert!(without_rest("image/heif", &input, input.clone()).is_err());
    }
}
