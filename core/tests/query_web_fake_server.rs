//! Runs the WebQuery client against a small fake HTTP server that answers like TeamSpeak 6.

use std::sync::{Arc, Mutex};

use hamseda_core::query;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Clone, Default)]
struct Seen {
	request_line: String,
	api_key: Option<String>,
	body: String,
}

async fn fake_server() -> (u16, Arc<Mutex<Seen>>) {
	let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
	let port = listener.local_addr().unwrap().port();
	let seen = Arc::new(Mutex::new(Seen::default()));
	let seen_task = seen.clone();
	tokio::spawn(async move {
		loop {
			let (mut stream, _) = listener.accept().await.unwrap();
			let seen = seen_task.clone();
			tokio::spawn(async move {
				let mut raw = Vec::new();
				let mut buf = [0u8; 1024];
				// Read the headers first, then exactly Content-Length bytes of body.
				let header_end = loop {
					let n = stream.read(&mut buf).await.unwrap_or(0);
					if n == 0 {
						return;
					}
					raw.extend_from_slice(&buf[..n]);
					if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
						break pos;
					}
				};
				let head = String::from_utf8_lossy(&raw[..header_end]).to_string();
				let length: usize = head
					.lines()
					.find_map(|l| {
						let (k, v) = l.split_once(':')?;
						k.eq_ignore_ascii_case("content-length").then(|| v.trim().parse().ok())?
					})
					.unwrap_or(0);
				while raw.len() < header_end + 4 + length {
					let n = stream.read(&mut buf).await.unwrap_or(0);
					if n == 0 {
						break;
					}
					raw.extend_from_slice(&buf[..n]);
				}
				let request_line = head.lines().next().unwrap_or("").to_string();
				let api_key = head.lines().find_map(|l| {
					let (k, v) = l.split_once(':')?;
					k.eq_ignore_ascii_case("x-api-key").then(|| v.trim().to_string())
				});
				let body = String::from_utf8_lossy(&raw[header_end + 4..]).to_string();
				{
					let mut guard = seen.lock().unwrap();
					guard.request_line = request_line.clone();
					guard.api_key = api_key.clone();
					guard.body = body;
				}

				let answer = if request_line.contains("/1/banlist") {
					r#"{"status":{"code":1281,"message":"database empty result set"}}"#.to_string()
				} else if request_line.contains("/1/servergrouplist") {
					r#"{"body":[{"name":"Guest Server Query","type":"2"},{"name":"Server Admin","type":"0"}],"status":{"code":0,"message":"ok"}}"#.to_string()
				} else if request_line.contains("/1/servergrouppermlist") {
					r#"{"body":[{"permsid":"b_virtualserver_info_view","permvalue":"1"},{"permsid":"b_client_poke","permvalue":"1"}],"status":{"code":0,"message":"ok"}}"#.to_string()
				} else if request_line.contains("/version") {
					r#"{"body":[{"version":"6.0.0-beta15.1"}],"status":{"code":0,"message":"ok"}}"#.to_string()
				} else if api_key.as_deref() != Some("secret") {
					r#"{"status":{"code":5122,"extra_message":"invalid api key","message":"invalid apikey"}}"#.to_string()
				} else {
					r#"{"body":[{"clid":"1","client_nickname":"Hello World"}],"status":{"code":0,"message":"ok"}}"#.to_string()
				};
				let response = format!(
					"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{answer}"
				);
				let _ = stream.write_all(response.as_bytes()).await;
			});
		}
	});
	(port, seen)
}

#[tokio::test]
async fn sends_json_post_and_reads_rows() {
	let (port, seen) = fake_server().await;

	let rows = query::run_web("127.0.0.1", port, "secret", 1, "clientlist", &[]).await.unwrap();
	assert_eq!(rows.len(), 1);
	assert_eq!(rows[0]["client_nickname"], "Hello World");
	{
		let guard = seen.lock().unwrap();
		assert_eq!(guard.request_line, "POST /1/clientlist HTTP/1.1");
		assert_eq!(guard.api_key.as_deref(), Some("secret"));
		assert_eq!(guard.body, "{}");
	}

	// Flags become JSON keys with an empty string, like TeamSpeak's own WebQuery example.
	let rows = query::run_web(
		"127.0.0.1",
		port,
		"secret",
		1,
		"servergrouppermlist",
		&[("sgid".into(), "4".into()), ("-permsid".into(), String::new())],
	)
	.await
	.unwrap();
	assert_eq!(rows.len(), 2);
	let body: serde_json::Value = serde_json::from_str(&seen.lock().unwrap().body).unwrap();
	assert_eq!(body["sgid"], "4");
	assert_eq!(body["-permsid"], "");

	// Server id 0 addresses the instance, without a server id in the path.
	let rows = query::run_web("127.0.0.1", port, "secret", 0, "version", &[]).await.unwrap();
	assert_eq!(rows[0]["version"], "6.0.0-beta15.1");
	assert_eq!(seen.lock().unwrap().request_line, "POST /version HTTP/1.1");

	// An empty list (code 1281) is an empty answer, not an error.
	let rows = query::run_web("127.0.0.1", port, "secret", 1, "banlist", &[]).await.unwrap();
	assert!(rows.is_empty());

	// A wrong key is reported with the server's message.
	let err = query::run_web("127.0.0.1", port, "wrong", 1, "clientlist", &[])
		.await
		.unwrap_err()
		.to_string();
	assert!(err.contains("invalid apikey"), "{err}");

	// Commands and header values are checked before anything is sent.
	assert!(query::run_web("127.0.0.1", port, "secret", 1, "serverstop", &[]).await.is_err());
	assert!(query::run_web("127.0.0.1\r\nX: y", port, "secret", 1, "clientlist", &[]).await.is_err());
	assert!(query::run_web("127.0.0.1", port, "secret\r\nX: y", 1, "clientlist", &[]).await.is_err());
}
