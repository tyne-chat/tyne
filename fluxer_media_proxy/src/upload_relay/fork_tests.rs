// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the count of the space in use for temporary files, which all tests of this process share.

use super::SpoolReservation;

const FAR_MORE_THAN_THE_TESTS_USE: u64 = 1 << 50;

#[test]
fn a_file_refused_for_lack_of_space_gives_none_back() {
    assert!(SpoolReservation::try_new(FAR_MORE_THAN_THE_TESTS_USE, 1).is_none());
    let mut file = SpoolReservation::try_new(1, FAR_MORE_THAN_THE_TESTS_USE)
        .expect("what was refused is not counted");
    assert!(!file.try_grow(FAR_MORE_THAN_THE_TESTS_USE, FAR_MORE_THAN_THE_TESTS_USE));
    assert!(file.try_grow(1, FAR_MORE_THAN_THE_TESTS_USE));
}
