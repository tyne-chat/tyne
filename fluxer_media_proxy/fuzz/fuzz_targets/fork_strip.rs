#![no_main]
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: whatever an image looks like, metadata put into it is gone from its stripped copy, and
//! stripping the copy changes nothing. How it is run: `fuzz/README.md`.

#[path = "fork_support/mod.rs"]
mod fork_support;

use fluxer_media_proxy::{
    media_process::{self, MediaLimits},
    mime,
};
use fork_support::media;
use libfuzzer_sys::{Corpus, fuzz_mutator, fuzz_target};

const SECRET: &[u8] = b"51.5074N-0.1278W";
/// A larger one would only be slower.
const MOST_PIXELS: usize = 16_000_000;

fuzz_target!(|data: &[u8]| -> Corpus {
    // The first byte is a job's, so that both targets can start from the same files.
    let Some(input) = data.get(1..) else {
        return Corpus::Reject;
    };
    let content_type = mime::sniff(input).mime;
    if !media_process::strips_image(content_type) {
        return Corpus::Reject;
    }
    let limits = MediaLimits::default_from_config();
    let input = match with_metadata(content_type, input) {
        // In the picture itself it would be no metadata.
        Some(_) if holds_secret(input) => return Corpus::Reject,
        Some(input) => input,
        // A HEIF or TIFF, for which the files to start from have it, or a file that ends too early.
        None => input.to_vec(),
    };
    let Ok(cost) = media_process::fork_strip_cost(&input, &limits) else {
        return Corpus::Keep;
    };
    if cost.fork_job(usize::MAX).reserved > MOST_PIXELS * 4 {
        return Corpus::Keep;
    }
    let Ok(stripped) = media_process::fork_strip_image(&input, &limits, None) else {
        return Corpus::Keep;
    };
    assert!(
        !holds_secret(&stripped.bytes),
        "{content_type}: the metadata is still there"
    );
    // These are encoded again, or their parts keep places that only the first strip can fill.
    if !matches!(content_type, "image/jpeg" | "image/tiff") {
        let again = media_process::fork_strip_image(&stripped.bytes, &limits, None)
            .unwrap_or_else(|error| panic!("{content_type}: its own copy fails: {error:?}"));
        assert!(
            again.bytes == stripped.bytes,
            "{content_type}: stripping again changes it"
        );
    }
    Corpus::Keep
});

fuzz_mutator!(|data: &mut [u8], size: usize, max_size: usize, seed: u32| {
    media::mutate(data, size, max_size, seed)
});

/// The bytes are changed before they are compared: libFuzzer puts what it sees compared into its
/// files, anywhere.
fn holds_secret(bytes: &[u8]) -> bool {
    const MASK: u8 = 0xA5;
    const MASKED: [u8; SECRET.len()] = {
        let mut masked = [0; SECRET.len()];
        let mut index = 0;
        while index < masked.len() {
            masked[index] = SECRET[index] ^ MASK;
            index += 1;
        }
        masked
    };
    bytes.windows(SECRET.len()).any(|window| {
        window
            .iter()
            .zip(MASKED)
            .all(|(byte, masked)| byte ^ MASK == masked)
    })
}

/// The file with a secret where programs put such things, early enough that no damage hides it.
fn with_metadata(content_type: &str, input: &[u8]) -> Option<Vec<u8>> {
    match content_type {
        "image/jpeg" => {
            let mut segment = b"\xFF\xE1\0\0Exif\0\0".to_vec();
            segment.extend_from_slice(SECRET);
            let length = u16::try_from(segment.len() - 2).ok()?;
            segment[2..4].copy_from_slice(&length.to_be_bytes());
            Some([&input[..2], &segment, &input[2..]].concat())
        }
        "image/png" | "image/apng" => {
            // After the header, which has a fixed size.
            let header = input.get(..33)?;
            let mut body = b"tEXtLocation\0".to_vec();
            body.extend_from_slice(SECRET);
            let length = u32::try_from(body.len() - 4).ok()?;
            let checksum = media::crc32(&body);
            Some(
                [
                    header,
                    &length.to_be_bytes(),
                    &body,
                    &checksum.to_be_bytes(),
                    &input[33..],
                ]
                .concat(),
            )
        }
        "image/gif" => {
            let flags = *input.get(10)?;
            let colours = if flags & 0x80 == 0 {
                0
            } else {
                3 << ((flags & 7) + 1)
            };
            let header = input.get(..13 + colours)?;
            let length = [u8::try_from(SECRET.len()).ok()?];
            Some(
                [
                    header,
                    b"\x21\xFE",
                    &length,
                    SECRET,
                    b"\0",
                    &input[header.len()..],
                ]
                .concat(),
            )
        }
        "image/webp" => {
            let mut output = [
                &input[..12],
                b"XMP ",
                &(SECRET.len() as u32).to_le_bytes(),
                SECRET,
                &input[12..],
            ]
            .concat();
            let length = u32::try_from(output.len() - 8).ok()?;
            output[4..8].copy_from_slice(&length.to_le_bytes());
            Some(output)
        }
        // Nothing but the picture.
        "image/jxl" if input.starts_with(b"\xFF\x0A") => Some(input.to_vec()),
        "image/jxl" => {
            // After the signature and the type of the file, which come first.
            let kind = u32::from_be_bytes(*input.get(12..)?.first_chunk()?) as usize;
            let (start, rest) = input.split_at_checked(kind.saturating_add(12))?;
            let length = u32::try_from(SECRET.len() + 8).ok()?;
            Some([start, &length.to_be_bytes(), b"Exif", SECRET, rest].concat())
        }
        _ => None,
    }
}
