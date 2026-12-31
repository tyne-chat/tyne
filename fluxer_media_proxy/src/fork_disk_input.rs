// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: a file that is read to be worked on goes to a temporary file, mapped into memory, when it is
//! large or when others have the memory for files in use (tyne-chat/tyne#885). The kernel keeps as
//! much of it in memory as there is room for and reads the rest again, so many large photos at
//! once cost time and not memory, and no one has to wait for a file that another is slow to send.
//!
//! The file has no name, so nobody else can open it, and it is gone with its last use.

use crate::{
    byte_budget::{BudgetedBytes, ByteBudget, ByteReservation},
    response_body_limit::{self, RESPONSE_BODY_TRANSPORT_CHUNK_BYTES_MAX},
    storage::StorageError,
    upload_relay::SpoolReservation,
};
use bytes::{Bytes, BytesMut};
use futures_util::{StreamExt as _, TryStreamExt as _, stream};
use memmap2::Mmap;
use std::{fs::File, io, os::unix::fs::FileExt as _, path::PathBuf, sync::Arc};
use tokio::{
    io::{AsyncRead, AsyncReadExt as _},
    runtime::{Handle, RuntimeFlavor},
};
use tracing::warn;

const COPY_CHUNK_BYTES: usize = 256 * 1024;

/// Which files go to disk, and where.
#[derive(Clone, Debug)]
pub(crate) struct DiskInputs {
    pub(crate) larger_than: usize,
    pub(crate) directory: PathBuf,
    /// No more than this of all the proxy's temporary files together.
    pub(crate) most_bytes: u64,
}

pub(crate) struct DiskInput {
    file: Arc<File>,
    room: SpoolReservation,
    most_bytes: u64,
    reserved: usize,
}

struct MappedInput {
    map: Mmap,
    _room: SpoolReservation,
}

impl AsRef<[u8]> for MappedInput {
    fn as_ref(&self) -> &[u8] {
        &self.map
    }
}

impl ByteBudget {
    /// Memory for a file and the next piece of it on its way here. Without it the file belongs on
    /// disk, if this budget has one.
    pub(crate) fn fork_reserve_file(
        &self,
        length: usize,
    ) -> Result<(ByteReservation, ByteReservation), Option<&DiskInputs>> {
        if self.fork_belongs_on_disk(length) {
            return Err(self.fork_disk());
        }
        let chunk = self.try_reserve(RESPONSE_BODY_TRANSPORT_CHUNK_BYTES_MAX);
        chunk
            .and_then(|chunk| Some((chunk, self.try_reserve(length)?)))
            .ok_or(self.fork_disk())
    }
}

/// What a job has made.
impl ByteBudget {
    pub(crate) fn fork_store(&self, bytes: &[u8]) -> Option<BudgetedBytes> {
        let disk = self.fork_disk()?;
        // On a thread that answers requests, others take over its work for as long as this takes.
        let on_a_worker = Handle::try_current()
            .is_ok_and(|handle| handle.runtime_flavor() == RuntimeFlavor::MultiThread);
        let stored = if on_a_worker {
            tokio::task::block_in_place(|| store(disk, bytes))
        } else {
            store(disk, bytes)
        };
        match stored {
            Ok(stored) => Some(BudgetedBytes::unbudgeted(stored)),
            Err(error) => {
                warn!(%error, length = bytes.len(), "a result could not be kept on disk");
                None
            }
        }
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(io::Error::other)?
}

fn disk_is_full() -> io::Error {
    io::Error::new(
        io::ErrorKind::StorageFull,
        "the space for temporary files is in use",
    )
}

fn map(file: &File, length: usize, room: SpoolReservation) -> io::Result<Bytes> {
    if length == 0 {
        return Ok(Bytes::new());
    }
    if file.metadata()?.len() != length as u64 {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    // Nobody else has the file, and here it is not written to again.
    let map = unsafe { Mmap::map(file)? };
    Ok(Bytes::from_owner(MappedInput { map, _room: room }))
}

fn store(disk: &DiskInputs, bytes: &[u8]) -> io::Result<Bytes> {
    let room =
        SpoolReservation::try_new(bytes.len() as u64, disk.most_bytes).ok_or_else(disk_is_full)?;
    let file = tempfile::tempfile_in(&disk.directory)?;
    file.write_all_at(bytes, 0)?;
    map(&file, bytes.len(), room)
}

impl DiskInput {
    /// `length` as far as it is known.
    pub(crate) async fn new(disk: &DiskInputs, length: usize) -> io::Result<Self> {
        let room =
            SpoolReservation::try_new(length as u64, disk.most_bytes).ok_or_else(disk_is_full)?;
        let directory = disk.directory.clone();
        let file = blocking(move || tempfile::tempfile_in(directory)).await?;
        Ok(Self {
            file: Arc::new(file),
            room,
            most_bytes: disk.most_bytes,
            reserved: length,
        })
    }

    /// Makes room for a file that turns out longer than it was known to be.
    pub(crate) fn grow_to(&mut self, length: usize) -> io::Result<()> {
        let additional = length.saturating_sub(self.reserved);
        if additional > 0 && !self.room.try_grow(additional as u64, self.most_bytes) {
            return Err(disk_is_full());
        }
        self.reserved += additional;
        Ok(())
    }

    pub(crate) async fn write(&self, offset: usize, bytes: Bytes) -> io::Result<()> {
        let file = Arc::clone(&self.file);
        blocking(move || file.write_all_at(&bytes, offset as u64)).await
    }

    /// The whole file, as if it were in memory.
    pub(crate) async fn finish(self, length: usize) -> io::Result<BudgetedBytes> {
        let Self { file, room, .. } = self;
        blocking(move || map(&file, length, room))
            .await
            .map(BudgetedBytes::unbudgeted)
    }

    /// One response, which is all of the file or a part of it.
    async fn write_response(
        &self,
        mut response: reqwest::Response,
        offset: usize,
        length: usize,
    ) -> Result<(), StorageError> {
        let mut written = 0;
        let mut empty_chunks = response_body_limit::response_body_chunk_limit(length as u64);
        while let Some(chunk) = response.chunk().await? {
            if chunk.is_empty() {
                empty_chunks = empty_chunks
                    .checked_sub(1)
                    .ok_or(StorageError::ObjectChanged)?;
                continue;
            }
            let end = written + chunk.len();
            if end > length {
                return Err(StorageError::ObjectChanged);
            }
            self.write(offset + written, chunk)
                .await
                .map_err(storage_error)?;
            written = end;
        }
        if written != length {
            return Err(StorageError::ObjectChanged);
        }
        Ok(())
    }
}

/// Without room on the disk the file can still be read later, as without room in memory.
fn storage_error(error: io::Error) -> StorageError {
    if error.kind() == io::ErrorKind::StorageFull {
        StorageError::BufferBudgetExhausted
    } else {
        error.into()
    }
}

/// A stored file from the answer to one request.
pub(crate) async fn read_response(
    disk: Option<&DiskInputs>,
    response: reqwest::Response,
    length: usize,
) -> Result<BudgetedBytes, StorageError> {
    let disk = disk.ok_or(StorageError::BufferBudgetExhausted)?;
    let input = DiskInput::new(disk, length).await.map_err(storage_error)?;
    input.write_response(response, 0, length).await?;
    Ok(input.finish(length).await?)
}

/// A stored file from the answers to several requests for its parts, a few at a time.
pub(crate) async fn read_response_parts<F>(
    disk: Option<&DiskInputs>,
    first: reqwest::Response,
    rest: Vec<F>,
    parallel_parts: usize,
    part_bytes: usize,
    length: usize,
) -> Result<BudgetedBytes, StorageError>
where
    F: Future<Output = Result<reqwest::Response, StorageError>>,
{
    let disk = disk.ok_or(StorageError::BufferBudgetExhausted)?;
    let input = DiskInput::new(disk, length).await.map_err(storage_error)?;
    let reads: Vec<_> = rest
        .into_iter()
        .enumerate()
        .map(|(index, response)| {
            let offset = (index + 1) * part_bytes;
            let input = &input;
            async move {
                let length = part_bytes.min(length.saturating_sub(offset));
                input.write_response(response.await?, offset, length).await
            }
        })
        .collect();
    let rest = stream::iter(reads)
        .buffer_unordered(parallel_parts.saturating_sub(1).max(1))
        .try_collect::<()>();
    futures_util::try_join!(input.write_response(first, 0, part_bytes.min(length)), rest)?;
    Ok(input.finish(length).await?)
}

/// A file on this machine.
pub(crate) async fn copy(
    disk: Option<&DiskInputs>,
    mut reader: impl AsyncRead + Unpin,
    length: usize,
) -> Result<BudgetedBytes, StorageError> {
    let disk = disk.ok_or(StorageError::BufferBudgetExhausted)?;
    let input = DiskInput::new(disk, length).await.map_err(storage_error)?;
    let mut written = 0;
    loop {
        let mut chunk = BytesMut::with_capacity(COPY_CHUNK_BYTES);
        if reader.read_buf(&mut chunk).await? == 0 {
            break;
        }
        let end = written + chunk.len();
        if end > length {
            return Err(StorageError::ObjectChanged);
        }
        input
            .write(written, chunk.freeze())
            .await
            .map_err(storage_error)?;
        written = end;
    }
    if written != length {
        return Err(StorageError::ObjectChanged);
    }
    Ok(input.finish(length).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn disk(most_bytes: u64) -> (tempfile::TempDir, DiskInputs) {
        let directory = tempfile::tempdir().expect("a folder");
        let disk = DiskInputs {
            larger_than: 4 << 20,
            directory: directory.path().to_owned(),
            most_bytes,
        };
        (directory, disk)
    }

    #[test]
    fn a_file_goes_to_disk_if_it_is_large_or_the_memory_is_in_use() {
        let (_directory, disk) = disk(u64::MAX);
        let budget = ByteBudget::new(6 << 20);
        assert!(matches!(budget.fork_reserve_file(7 << 20), Err(None)));
        assert!(budget.fork_reserve_file(5 << 20).is_ok(), "it has no disk");
        let with_disk = budget.fork_with_disk(disk);
        assert!(matches!(with_disk.fork_reserve_file(5 << 20), Err(Some(_))));
        let first = with_disk.fork_reserve_file(4 << 20).expect("there is room");
        assert!(matches!(with_disk.fork_reserve_file(4 << 20), Err(Some(_))));
        assert!(
            budget.try_reserve(4 << 20).is_none(),
            "it is the same budget"
        );
        drop(first);
        assert!(
            budget.try_reserve(6 << 20).is_some(),
            "nothing is left over"
        );
    }

    #[tokio::test]
    async fn a_file_is_read_as_it_was_written_and_leaves_nothing() {
        let (directory, disk) = disk(u64::MAX);
        let mut input = DiskInput::new(&disk, 4).await.expect("there is room");
        input
            .write(4, Bytes::from_static(b"late"))
            .await
            .expect("it can be written");
        input
            .write(0, Bytes::from_static(b"soon"))
            .await
            .expect("it can be written");
        input.grow_to(8).expect("there is room");
        let bytes = input.finish(8).await.expect("it can be mapped");
        assert_eq!(&bytes[..], b"soonlate");
        let stored = store(&disk, b"made here").expect("there is room");
        assert_eq!(&stored[..], b"made here");
        assert!(store(&disk, b"").expect("nothing to store").is_empty());
        assert_eq!(
            std::fs::read_dir(directory.path())
                .expect("a folder")
                .count(),
            0
        );
    }

    #[tokio::test]
    async fn a_file_of_another_length_is_none() {
        let (_directory, disk) = disk(u64::MAX);
        let content: &[u8] = b"content";
        for length in [content.len() - 1, content.len() + 1] {
            assert!(matches!(
                copy(Some(&disk), content, length).await,
                Err(StorageError::ObjectChanged)
            ));
        }
        let copied = copy(Some(&disk), content, content.len()).await;
        assert_eq!(&copied.expect("the same")[..], content);
    }

    #[tokio::test]
    async fn without_space_it_can_be_tried_again() {
        let (_directory, disk) = disk(0);
        let content: &[u8] = b"content";
        for disk in [Some(&disk), None] {
            assert!(matches!(
                copy(disk, content, content.len()).await,
                Err(StorageError::BufferBudgetExhausted)
            ));
        }
        let refused = store(&disk, content).expect_err("no space");
        assert_eq!(refused.kind(), io::ErrorKind::StorageFull);
    }
}
