// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: how the pictures inside a HEIC or AVIF are really coded, which decides what decoding them
//! takes. The boxes around a picture repeat its size, chroma and bit depth, but the decoder goes by
//! the picture's own sequence header, and nothing makes the two agree. So those are read here.

use libc::{c_int, c_void, size_t};
use std::slice;

/// What libheif holds of an image beside the decoder's frames: its own copy as RGB.
const IMAGE_BYTES_PER_PIXEL: usize = 3;
/// The decoder's frames and libheif's copies of them, in halves: 4.5 coded pictures, measured.
const HALF_PICTURES: usize = 9;

/// The size and coding a sequence header gives its pictures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Coding {
    pixels: usize,
    half_sample_bytes: usize,
}

/// 4:4:4 with two bytes per sample, in halves of a byte for a pixel.
const DEEPEST_HALF_SAMPLE_BYTES: usize = 12;

fn half_sample_bytes(high_bit_depth: bool, chroma_samples_halved: usize) -> usize {
    (2 + chroma_samples_halved) * if high_bit_depth { 2 } else { 1 }
}

impl Coding {
    fn decoder_bytes(self) -> usize {
        self.pixels
            .saturating_mul(self.half_sample_bytes * HALF_PICTURES)
            .div_ceil(2 * 2)
    }
}

/// What decoding a HEIC or AVIF of `pixels` takes, without the input. A picture larger or deeper
/// than the file says counts as what it is, and one whose header cannot be read as the deepest.
pub(super) fn decode_bytes(input: &[u8], pixels: usize) -> usize {
    let mut found = Found {
        pixels,
        most: 0,
        unknown: false,
    };
    declared_codings(input, &mut found);
    let complete = coded_items(input, &mut found);
    if found.unknown || found.most == 0 || !complete {
        found.add(Coding {
            pixels,
            half_sample_bytes: DEEPEST_HALF_SAMPLE_BYTES,
        });
    }
    pixels
        .saturating_mul(IMAGE_BYTES_PER_PIXEL)
        .saturating_add(found.most)
}

struct Found {
    /// Of the whole image.
    pixels: usize,
    /// Bytes for the most demanding coding.
    most: usize,
    /// A header that a decoder may understand and this does not.
    unknown: bool,
}

impl Found {
    /// The tiles of a grid are smaller than the image, and count as if they were not: what they
    /// save has not been measured.
    fn add(&mut self, coding: Coding) {
        let coding = Coding {
            pixels: coding.pixels.max(self.pixels),
            ..coding
        };
        self.most = self.most.max(coding.decoder_bytes());
    }

    fn add_header(&mut self, coding: Option<Coding>) {
        match coding {
            Some(coding) => self.add(coding),
            None => self.unknown = true,
        }
    }

    /// NAL units with four bytes of length each, which is how libheif reads an HEVC item.
    fn add_hevc_picture(&mut self, mut data: &[u8]) {
        while let Some((length, rest)) = data.split_first_chunk::<4>() {
            let length = (u32::from_be_bytes(*length) as usize).min(rest.len());
            let (unit, rest) = rest.split_at(length);
            self.add_hevc_unit(unit);
            data = rest;
        }
    }

    fn add_hevc_unit(&mut self, unit: &[u8]) {
        const SEQUENCE_PARAMETER_SET: u8 = 33;
        if unit
            .first()
            .is_some_and(|header| (header >> 1) & 63 == SEQUENCE_PARAMETER_SET)
        {
            self.add_header(hevc_coding(unit));
        }
    }

    /// The open bitstream units of an AV1 item.
    fn add_av1_picture(&mut self, mut data: &[u8]) {
        const SEQUENCE_HEADER: u8 = 1;
        while let Some((&header, rest)) = data.split_first() {
            let has_extension = header & 4 != 0;
            let has_size = header & 2 != 0;
            let rest = rest.get(usize::from(has_extension)..).unwrap_or_default();
            let (size, rest) = if has_size {
                match leb128(rest) {
                    Some((size, rest)) => (size.min(rest.len()), rest),
                    None => return,
                }
            } else {
                (rest.len(), rest)
            };
            let (unit, rest) = rest.split_at(size);
            if (header >> 3) & 15 == SEQUENCE_HEADER {
                self.add_header(av1_coding(unit));
            }
            data = rest;
        }
    }

    /// An `hvcC` property: a coding of its own, and the parameter sets it carries.
    fn add_hevc_configuration(&mut self, configuration: &[u8]) {
        let (Some(chroma), Some(luma), Some(chroma_depth), Some(&arrays)) = (
            configuration.get(16),
            configuration.get(17),
            configuration.get(18),
            configuration.get(22),
        ) else {
            self.unknown = true;
            return;
        };
        self.add(Coding {
            pixels: 0,
            half_sample_bytes: half_sample_bytes(
                (luma | chroma_depth) & 7 != 0,
                hevc_chroma_samples_halved(chroma & 3),
            ),
        });
        let mut rest = &configuration[23..];
        for _ in 0..arrays {
            let Some((&[_, high, low], after)) = rest.split_first_chunk::<3>() else {
                return;
            };
            rest = after;
            for _ in 0..u16::from_be_bytes([high, low]) {
                let Some((length, after)) = rest.split_first_chunk::<2>() else {
                    return;
                };
                let length = usize::from(u16::from_be_bytes(*length)).min(after.len());
                let (unit, after) = after.split_at(length);
                self.add_hevc_unit(unit);
                rest = after;
            }
        }
    }

    /// An `av1C` property, which may repeat the sequence header.
    fn add_av1_configuration(&mut self, configuration: &[u8]) {
        let Some(flags) = configuration.get(2) else {
            self.unknown = true;
            return;
        };
        let monochrome = flags & 0x10 != 0;
        self.add(Coding {
            pixels: 0,
            half_sample_bytes: half_sample_bytes(
                flags & 0x40 != 0,
                av1_chroma_samples_halved(monochrome, flags & 0x08 != 0, flags & 0x04 != 0),
            ),
        });
        self.add_av1_picture(configuration.get(4..).unwrap_or_default());
    }
}

fn hevc_chroma_samples_halved(chroma_format: u8) -> usize {
    match chroma_format {
        0 => 0,
        1 => 1,
        2 => 2,
        _ => 4,
    }
}

fn av1_chroma_samples_halved(monochrome: bool, half_width: bool, half_height: bool) -> usize {
    match (monochrome, half_width, half_height) {
        (true, _, _) => 0,
        (false, true, true) => 1,
        (false, true, false) => 2,
        _ => 4,
    }
}

fn leb128(data: &[u8]) -> Option<(usize, &[u8])> {
    let mut value = 0usize;
    for (index, &byte) in data.iter().take(8).enumerate() {
        value |= usize::from(byte & 127) << (7 * index);
        if byte & 128 == 0 {
            return Some((value, &data[index + 1..]));
        }
    }
    None
}

/// The configurations in the boxes that describe the images, wherever those are in the file.
fn declared_codings(input: &[u8], found: &mut Found) {
    let mut offset = 0;
    while let Some(header) = input.get(offset..offset + 8) {
        let size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
        let size = match size {
            0 => input.len() - offset,
            1 => match input.get(offset + 8..offset + 16) {
                Some(large) => {
                    let large = u64::from_be_bytes(large.try_into().expect("eight bytes"));
                    usize::try_from(large).unwrap_or(usize::MAX)
                }
                None => return,
            },
            size => size,
        };
        if size < 8 {
            return;
        }
        let end = offset.saturating_add(size).min(input.len());
        if matches!(&header[4..8], b"meta" | b"moov") {
            add_configurations(&input[offset..end], found);
        }
        offset = end;
    }
}

fn add_configurations(description: &[u8], found: &mut Found) {
    for (offset, kind) in description.windows(4).enumerate() {
        let is_hevc = kind == b"hvcC";
        if !is_hevc && kind != b"av1C" {
            continue;
        }
        let end = offset
            .checked_sub(4)
            .and_then(|size| description.get(size..offset))
            .map_or(description.len(), |size| {
                let size = u32::from_be_bytes(size.try_into().expect("four bytes")) as usize;
                (offset - 4).saturating_add(size).min(description.len())
            });
        let configuration = description.get(offset + 4..end).unwrap_or_default();
        if is_hevc {
            found.add_hevc_configuration(configuration);
        } else {
            found.add_av1_configuration(configuration);
        }
    }
}

unsafe extern "C" {
    fn fluxer_fork_heif_coded_items(
        data: *const c_void,
        length: size_t,
        item: unsafe extern "C" fn(*mut c_void, c_int, *const u8, size_t),
        opaque: *mut c_void,
    ) -> c_int;
}

unsafe extern "C" fn add_item(
    opaque: *mut c_void,
    is_hevc: c_int,
    data: *const u8,
    length: size_t,
) {
    let found = unsafe { &mut *opaque.cast::<Found>() };
    let data = unsafe { slice::from_raw_parts(data, length) };
    if is_hevc != 0 {
        found.add_hevc_picture(data);
    } else {
        found.add_av1_picture(data);
    }
}

/// Every coded item as libheif finds it. `false` where it does not read the file to the end.
fn coded_items(input: &[u8], found: &mut Found) -> bool {
    let opaque = std::ptr::from_mut(found).cast();
    unsafe {
        fluxer_fork_heif_coded_items(input.as_ptr().cast(), input.len(), add_item, opaque) == 0
    }
}

struct Bits<I> {
    bytes: I,
    byte: u8,
    left: u32,
}

impl<I: Iterator<Item = u8>> Bits<I> {
    fn new(bytes: I) -> Self {
        Self {
            bytes,
            byte: 0,
            left: 0,
        }
    }

    fn bit(&mut self) -> Option<bool> {
        if self.left == 0 {
            self.byte = self.bytes.next()?;
            self.left = 8;
        }
        self.left -= 1;
        Some((self.byte >> self.left) & 1 != 0)
    }

    fn take(&mut self, count: u32) -> Option<u32> {
        let mut value = 0;
        for _ in 0..count {
            value = value << 1 | u32::from(self.bit()?);
        }
        Some(value)
    }

    /// Exp-Golomb; what does not fit in 32 bits is not a size.
    fn golomb(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while !self.bit()? {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some(((1u64 << zeros) - 1) as u32 + self.take(zeros)?)
    }
}

/// A unit without the bytes that keep start codes out of it.
fn without_emulation_prevention(unit: &[u8]) -> impl Iterator<Item = u8> {
    let mut zeros = 0;
    unit.iter().copied().filter(move |&byte| {
        if zeros >= 2 && byte == 3 {
            zeros = 0;
            return false;
        }
        zeros = if byte == 0 { zeros + 1 } else { 0 };
        true
    })
}

/// A sequence parameter set (ITU-T H.265, 7.3.2.2) up to the bit depths.
fn hevc_coding(unit: &[u8]) -> Option<Coding> {
    const PROFILE_BITS: u32 = 88;
    const LEVEL_BITS: u32 = 8;
    let mut bits = Bits::new(without_emulation_prevention(unit).skip(2));
    bits.take(4)?;
    let sub_layers = bits.take(3)?;
    bits.take(1)?;
    skip(&mut bits, PROFILE_BITS + LEVEL_BITS)?;
    let mut sub_layer_bits = 0;
    if sub_layers > 0 {
        for index in 0..8 {
            let profile = bits.bit()?;
            let level = bits.bit()?;
            if index < sub_layers {
                sub_layer_bits += if profile { PROFILE_BITS } else { 0 };
                sub_layer_bits += if level { LEVEL_BITS } else { 0 };
            }
        }
    }
    skip(&mut bits, sub_layer_bits)?;
    bits.golomb()?;
    let chroma_format = bits.golomb()?;
    if chroma_format == 3 {
        bits.bit()?;
    }
    let width = bits.golomb()? as usize;
    let height = bits.golomb()? as usize;
    if bits.bit()? {
        for _ in 0..4 {
            bits.golomb()?;
        }
    }
    let luma_depth = bits.golomb()?;
    let chroma_depth = bits.golomb()?;
    Some(Coding {
        pixels: width.saturating_mul(height),
        half_sample_bytes: half_sample_bytes(
            luma_depth != 0 || chroma_depth != 0,
            hevc_chroma_samples_halved(u8::try_from(chroma_format).unwrap_or(u8::MAX)),
        ),
    })
}

fn skip<I: Iterator<Item = u8>>(bits: &mut Bits<I>, count: u32) -> Option<()> {
    for _ in 0..count {
        bits.bit()?;
    }
    Some(())
}

/// A sequence header (AV1 specification, 5.5) up to its colour.
fn av1_coding(unit: &[u8]) -> Option<Coding> {
    let mut bits = Bits::new(unit.iter().copied());
    let profile = bits.take(3)?;
    bits.bit()?;
    let reduced = bits.bit()?;
    if reduced {
        bits.take(5)?;
    } else {
        skip_av1_operating_points(&mut bits)?;
    }
    let width_bits = bits.take(4)? + 1;
    let height_bits = bits.take(4)? + 1;
    let width = bits.take(width_bits)? as usize + 1;
    let height = bits.take(height_bits)? as usize + 1;
    if !reduced && bits.bit()? {
        bits.take(4 + 3)?;
    }
    bits.take(3)?;
    if !reduced {
        skip_av1_tools(&mut bits)?;
    }
    bits.take(3)?;
    let (high_bit_depth, chroma_samples_halved) = av1_colour(&mut bits, profile)?;
    Some(Coding {
        pixels: width.saturating_mul(height),
        half_sample_bytes: half_sample_bytes(high_bit_depth, chroma_samples_halved),
    })
}

fn skip_av1_operating_points<I: Iterator<Item = u8>>(bits: &mut Bits<I>) -> Option<()> {
    let mut decoder_model_bits = None;
    if bits.bit()? {
        bits.take(32)?;
        bits.take(32)?;
        if bits.bit()? {
            let mut zeros = 0;
            while !bits.bit()? {
                zeros += 1;
            }
            if zeros < 32 {
                bits.take(zeros)?;
            }
        }
        if bits.bit()? {
            decoder_model_bits = Some(bits.take(5)? + 1);
            bits.take(32)?;
            bits.take(5 + 5)?;
        }
    }
    let display_delay = bits.bit()?;
    for _ in 0..=bits.take(5)? {
        bits.take(12)?;
        if bits.take(5)? > 7 {
            bits.bit()?;
        }
        if let Some(delay_bits) = decoder_model_bits
            && bits.bit()?
        {
            bits.take(delay_bits)?;
            bits.take(delay_bits)?;
            bits.bit()?;
        }
        if display_delay && bits.bit()? {
            bits.take(4)?;
        }
    }
    Some(())
}

fn skip_av1_tools<I: Iterator<Item = u8>>(bits: &mut Bits<I>) -> Option<()> {
    bits.take(4)?;
    let order_hint = bits.bit()?;
    if order_hint {
        bits.take(2)?;
    }
    let chosen_per_frame = bits.bit()?;
    if (chosen_per_frame || bits.bit()?) && !bits.bit()? {
        bits.bit()?;
    }
    if order_hint {
        bits.take(3)?;
    }
    Some(())
}

/// Whether samples take two bytes, and the chroma samples of a pixel.
fn av1_colour<I: Iterator<Item = u8>>(bits: &mut Bits<I>, profile: u32) -> Option<(bool, usize)> {
    let high_bit_depth = bits.bit()?;
    let twelve_bit = profile == 2 && high_bit_depth && bits.bit()?;
    let monochrome = profile != 1 && bits.bit()?;
    let is_rgb = if bits.bit()? {
        let (primaries, transfer, matrix) = (bits.take(8)?, bits.take(8)?, bits.take(8)?);
        (primaries, transfer, matrix) == (1, 13, 0)
    } else {
        false
    };
    let (half_width, half_height) = if monochrome {
        (true, true)
    } else if is_rgb {
        (false, false)
    } else {
        bits.bit()?;
        match profile {
            0 => (true, true),
            1 => (false, false),
            _ if twelve_bit => {
                let half_width = bits.bit()?;
                (half_width, half_width && bits.bit()?)
            }
            _ => (true, false),
        }
    };
    Some((
        high_bit_depth,
        av1_chroma_samples_halved(monochrome, half_width, half_height),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEIC_420: &[u8] = include_bytes!("../../tests/fork_job_memory_fixtures/heic_420.heic");
    const HEIC_444_10: &[u8] =
        include_bytes!("../../tests/fork_job_memory_fixtures/heic_444_10.heic");
    const AVIF_444_12: &[u8] =
        include_bytes!("../../tests/fork_job_memory_fixtures/avif_444_12.avif");
    const PIXELS: usize = 4032 * 3024;

    fn bytes(pixels: usize, half_sample_bytes: usize) -> usize {
        pixels * 3 + pixels * half_sample_bytes * 9 / 4
    }

    /// What the first unit after `start` says.
    fn coding_after(
        input: &[u8],
        start: &[u8],
        read: fn(&[u8]) -> Option<Coding>,
    ) -> Option<Coding> {
        let unit = input
            .windows(start.len())
            .position(|window| window == start);
        read(&input[unit.expect("a sequence header")..])
    }

    #[test]
    fn sequence_headers_of_real_encoders_are_read() {
        let coding = |half_sample_bytes| {
            Some(Coding {
                pixels: PIXELS,
                half_sample_bytes,
            })
        };
        let parameter_set = [0x42, 0x01, 0x01];
        assert_eq!(
            coding_after(HEIC_420, &parameter_set, hevc_coding),
            coding(3)
        );
        assert_eq!(
            coding_after(HEIC_444_10, &parameter_set, hevc_coding),
            coding(12)
        );
        assert_eq!(
            coding_after(AVIF_444_12, &[0x0A], |unit| av1_coding(&unit[2..])),
            coding(12)
        );
    }

    #[test]
    fn a_photo_takes_what_its_coding_takes() {
        assert_eq!(decode_bytes(HEIC_420, PIXELS), bytes(PIXELS, 3));
        assert_eq!(decode_bytes(HEIC_444_10, PIXELS), bytes(PIXELS, 12));
        assert_eq!(decode_bytes(AVIF_444_12, PIXELS), bytes(PIXELS, 12));
    }

    #[test]
    fn the_picture_decides_and_not_the_boxes() {
        // The boxes give a size of one pixel, and the picture is as large as it is.
        assert_eq!(decode_bytes(HEIC_420, 1), 3 + PIXELS * 3 * 9 / 4);
        for (input, kind, at, flags) in [
            (HEIC_444_10, b"hvcC", 16, &[0xFD, 0xF8, 0xF8][..]),
            (AVIF_444_12, b"av1C", 2, &[0x0C][..]),
        ] {
            let mut input = input.to_vec();
            let position = input.windows(4).position(|window| window == kind).unwrap() + 4 + at;
            input[position..position + flags.len()].copy_from_slice(flags);
            assert_eq!(decode_bytes(&input, PIXELS), bytes(PIXELS, 12));
        }
    }

    #[test]
    fn what_cannot_be_read_counts_as_the_deepest() {
        assert_eq!(
            decode_bytes(b"\0\0\0\x10ftypheic\0\0\0\0", 100),
            bytes(100, 12)
        );
        for input in [HEIC_420, HEIC_444_10, AVIF_444_12] {
            for length in 0..input.len().min(700) {
                assert!(decode_bytes(&input[..length], PIXELS) >= bytes(PIXELS, 3));
            }
        }
    }

    #[test]
    fn numbers_of_unknown_length_are_read() {
        let mut bits = Bits::new([0b1010_0110, 0b0100_0010, 0b1000_0000].into_iter());
        assert_eq!(bits.golomb(), Some(0));
        assert_eq!(bits.golomb(), Some(1));
        assert_eq!(bits.golomb(), Some(2));
        assert_eq!(bits.golomb(), Some(3));
        assert_eq!(bits.golomb(), Some(4));
        assert_eq!(bits.golomb(), None);
        assert_eq!(Bits::new([0; 9].into_iter()).golomb(), None);
        assert_eq!(leb128(&[0x80, 0x01, 7]), Some((128, &[7][..])));
        assert_eq!(leb128(&[0x80]), None);
        assert_eq!(leb128(&[0x80; 9]), None);
    }

    #[test]
    fn bytes_against_start_codes_are_left_out() {
        let unit: Vec<u8> =
            without_emulation_prevention(&[1, 0, 0, 3, 1, 0, 0, 3, 0, 0, 3, 3]).collect();
        assert_eq!(unit, [1, 0, 0, 1, 0, 0, 0, 0, 3]);
    }
}
