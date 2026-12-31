// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: whom a request is for (tyne-chat/tyne#885). A step of the API's for a file that somebody is
//! sending goes before the pictures that somebody looks at, and has memory of its own. The work
//! asks for it deep inside, so it goes with the task.

use super::media_operations::MediaInput;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::server) enum Origin {
    /// A step of the API's, for a file somebody is sending.
    Upload,
    /// A picture somebody looks at, or a link somebody posted.
    Public,
}

tokio::task_local! {
    static ORIGIN: Origin;
}

impl Origin {
    /// Of the request this task answers. A task that others wait for together is the public's.
    pub(in crate::server) fn current() -> Self {
        ORIGIN.try_with(|origin| *origin).unwrap_or(Self::Public)
    }

    /// Anybody can post any number of links, so looking at one is no step of an upload.
    pub(in crate::server) fn of_input(input: &MediaInput) -> Self {
        match input {
            MediaInput::External { .. } => Self::Public,
            _ => Self::current(),
        }
    }

    pub(in crate::server) async fn scope<T>(self, work: impl Future<Output = T>) -> T {
        ORIGIN.scope(self, work).await
    }
}
