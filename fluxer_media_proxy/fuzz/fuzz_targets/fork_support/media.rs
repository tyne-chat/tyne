// SPDX-License-Identifier: AGPL-3.0-or-later

//! Media files as a fuzzer needs them.

use fluxer_media_proxy::mime;
use libfuzzer_sys::fuzzer_mutate;

pub fn is_svg(input: &[u8]) -> bool {
    mime::sniff(input).mime == "image/svg+xml"
}

/// Sizes, counts and offsets that make a difference.
const NUMBERS: [u32; 15] = [
    0,
    1,
    2,
    16,
    64,
    1080,
    1920,
    4096,
    8192,
    16_384,
    65_535,
    1 << 20,
    1 << 24,
    1 << 28,
    u32::MAX,
];

/// libFuzzer's own changes and, as often, a number written over some place near the start, where
/// the headers are. The first byte is the choice of a job. A PNG gets its checksums back, without
/// which nothing behind the first change would be read.
pub fn mutate(data: &mut [u8], size: usize, max_size: usize, seed: u32) -> usize {
    let mut random = seed;
    let mut next = |below: usize| {
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (random >> 8) as usize % below.max(1)
    };
    let size = if next(2) == 0 || size < 16 {
        fuzzer_mutate(data, size, max_size)
    } else {
        for _ in 0..=next(3) {
            let place = 1 + next(size.min(4096) - 8);
            let number = NUMBERS[next(NUMBERS.len())];
            match next(4) {
                0 => data[place..place + 4].copy_from_slice(&number.to_be_bytes()),
                1 => data[place..place + 4].copy_from_slice(&number.to_le_bytes()),
                2 => data[place..place + 2].copy_from_slice(&(number as u16).to_be_bytes()),
                _ => data[place..place + 2].copy_from_slice(&(number as u16).to_le_bytes()),
            }
        }
        size
    };
    if let Some(file) = data.get_mut(1..size) {
        repair_png(file);
    }
    size
}

pub fn repair_png(file: &mut [u8]) {
    if !file.starts_with(b"\x89PNG\r\n\x1a\n") {
        return;
    }
    let mut offset = 8;
    while let Some(length) = file.get(offset..offset + 4) {
        let length = u32::from_be_bytes(length.try_into().expect("four bytes")) as usize;
        let end = offset.saturating_add(8).saturating_add(length);
        let Some(body) = file.get(offset + 4..end) else {
            return;
        };
        let checksum = crc32(body).to_be_bytes();
        let Some(place) = file.get_mut(end..end + 4) else {
            return;
        };
        place.copy_from_slice(&checksum);
        offset = end + 4;
    }
}

pub fn crc32(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(u32::MAX, |crc, &byte| {
        (0..8).fold(crc ^ u32::from(byte), |crc, _| {
            (crc >> 1) ^ if crc & 1 != 0 { 0xEDB8_8320 } else { 0 }
        })
    })
}
