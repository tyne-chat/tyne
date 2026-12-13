// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the user agent of link previews. Upstream's names Fluxer's bot and website, so every site
//! Tyne previews a link from would take Tyne for Fluxer (tyne-chat/tyne#1038). The other services
//! send the same string (`fluxer_common/js/fluxer-constants/src/ForkUserAgent.ts`).

pub(super) const FORK_USER_AGENT: &str =
    "Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)";

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[tokio::test]
    async fn link_previews_identify_as_tynebot() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
        let address = listener.local_addr().expect("local address");
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("accept the preview request");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = socket.read(&mut buffer).expect("read the request");
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            socket
                .write_all(b"HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n")
                .expect("answer the request");
            String::from_utf8(request).expect("an ASCII request")
        });
        let client = super::super::base_http_client_builder()
            .no_proxy()
            .build()
            .expect("the preview client");
        client
            .get(format!("http://{address}/"))
            .send()
            .await
            .expect("send the request");
        let request = server.join().expect("the local server");
        let user_agent = request
            .lines()
            .find_map(|line| line.strip_prefix("user-agent: "));
        assert_eq!(
            user_agent,
            Some("Mozilla/5.0 (compatible; Tynebot/1.0; +https://tyne.chat)")
        );
    }
}
