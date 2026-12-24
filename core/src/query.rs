//! TeamSpeak ServerQuery: the admin protocol.
//!
//! Two transports are supported:
//! - Raw TCP (port 10011, TeamSpeak 3): `login`, `use`, then commands as plain text.
//! - WebQuery (port 10080 on TeamSpeak 6 and on TeamSpeak 3 with WebQuery on): one HTTP
//!   POST per command to `/<server id>/<command>` (or `/<command>` for the instance), with
//!   the api key in `x-api-key`. TeamSpeak 6 removed raw TCP. Its SSH query (port 10022)
//!   and HTTPS WebQuery (port 10443) are not supported here yet.
//!
//! Neither transport encrypts the login or api key, so only use them on a network you trust.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

const TIMEOUT: Duration = Duration::from_secs(10);

/// One row of a ServerQuery answer: key to value.
pub type Row = HashMap<String, String>;

/// Escapes a value for a ServerQuery command (spaces, slashes and pipes need it).
pub fn escape(value: &str) -> String {
	let mut out = String::with_capacity(value.len());
	for c in value.chars() {
		match c {
			'\\' => out.push_str("\\\\"),
			' ' => out.push_str("\\s"),
			'/' => out.push_str("\\/"),
			'|' => out.push_str("\\p"),
			'\n' => out.push_str("\\n"),
			'\r' => out.push_str("\\r"),
			'\t' => out.push_str("\\t"),
			'\u{7}' => out.push_str("\\a"),
			'\u{8}' => out.push_str("\\b"),
			'\u{b}' => out.push_str("\\v"),
			'\u{c}' => out.push_str("\\f"),
			other => out.push(other),
		}
	}
	out
}

/// Reverses `escape` for a value read from an answer.
pub fn unescape(value: &str) -> String {
	let mut out = String::with_capacity(value.len());
	let mut chars = value.chars();
	while let Some(c) = chars.next() {
		if c != '\\' {
			out.push(c);
			continue;
		}
		match chars.next() {
			Some('s') => out.push(' '),
			Some('/') => out.push('/'),
			Some('p') => out.push('|'),
			Some('n') => out.push('\n'),
			Some('r') => out.push('\r'),
			Some('t') => out.push('\t'),
			Some('a') => out.push('\u{7}'),
			Some('b') => out.push('\u{8}'),
			Some('v') => out.push('\u{b}'),
			Some('f') => out.push('\u{c}'),
			Some('\\') => out.push('\\'),
			Some(other) => {
				out.push('\\');
				out.push(other);
			}
			None => out.push('\\'),
		}
	}
	out
}

/// Parses a data line such as `cid=1 name=Hello\sWorld|cid=2 name=Other` into rows.
pub fn parse_rows(line: &str) -> Vec<Row> {
	line.split('|')
		.filter(|part| !part.trim().is_empty())
		.map(|part| {
			part.split(' ')
				.filter(|pair| !pair.is_empty())
				.map(|pair| match pair.split_once('=') {
					Some((k, v)) => (k.to_owned(), unescape(v)),
					None => (pair.to_owned(), String::new()),
				})
				.collect()
		})
		.collect()
}

/// Reads the `error id=N msg=...` line and returns the message when it is not `ok`.
fn check_error(line: &str) -> Result<()> {
	let rest = line.strip_prefix("error ").ok_or_else(|| anyhow!("unexpected answer: {line}"))?;
	let row = parse_rows(rest).into_iter().next().unwrap_or_default();
	match row.get("id").map(String::as_str) {
		Some("0") => Ok(()),
		_ => bail!("{}", row.get("msg").cloned().unwrap_or_else(|| "the server refused the command".into())),
	}
}

/// Commands the admin panel may run. Anything else is refused before it reaches the server.
/// The list covers the TeamSpeak 6 WebQuery admin surface: server settings, channels,
/// clients, groups and permissions, bans, tokens/API keys, complaints and instance info.
pub const ALLOWED: &[&str] = &[
	// Instance and server information / settings
	"version",
	"hostinfo",
	"instanceinfo",
	"serverlist",
	"whoami",
	"serverinfo",
	"serveredit",
	"serverrequestconnectioninfo",
	"bindinglist",
	// Channels
	"channellist",
	"channelinfo",
	"channelcreate",
	"channeledit",
	"channeldelete",
	"channelmove",
	"channelfind",
	// Clients
	"clientlist",
	"clientinfo",
	"clientdblist",
	"clientdbinfo",
	"clientdbfind",
	"clientkick",
	"clientmove",
	"clientpoke",
	"sendtextmessage",
	// Server groups and their permissions
	"servergrouplist",
	"servergroupadd",
	"servergroupdel",
	"servergroupcopy",
	"servergrouprename",
	"servergroupaddclient",
	"servergroupdelclient",
	"servergroupclientlist",
	"servergroupsbyclientid",
	"servergrouppermlist",
	"servergroupaddperm",
	"servergroupdelperm",
	// Channel groups and their permissions
	"channelgrouplist",
	"channelgroupadd",
	"channelgroupdel",
	"channelgroupcopy",
	"channelgrouprename",
	"channelgrouppermlist",
	"channelgroupaddperm",
	"channelgroupdelperm",
	"channelgroupclientlist",
	// Channel and channel-client permissions
	"channelpermlist",
	"channeladdperm",
	"channeldelperm",
	"channelclientpermlist",
	"channelclientaddperm",
	"channelclientdelperm",
	// Bans
	"banlist",
	"banadd",
	"banclient",
	"bandel",
	"bandelall",
	// Tokens, privilege keys and API keys
	"privilegekeylist",
	"privilegekeyadd",
	"privilegekeyuse",
	"tokenlist",
	"tokenadd",
	"tokendelete",
	"apikeylist",
	"apikeyadd",
	"apikeydel",
	// Complaints
	"complainlist",
	"complainadd",
	"complaindel",
	"complaindelall",
];

/// Commands and argument names are checked before they are put into a query line or URL.
/// A flag starts with `-` (for example `-permsid` or `-topic`); a normal argument is a name.
fn validate(command: &str, args: &[(String, String)]) -> Result<()> {
	if !ALLOWED.contains(&command) {
		bail!("this command is not allowed from the panel");
	}
	for (name, _) in args {
		let bare = name.strip_prefix('-').unwrap_or(name);
		if bare.is_empty() || !bare.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
			bail!("invalid argument name");
		}
	}
	Ok(())
}

/// TeamSpeak query flags start with `-`: raw TCP sends them alone, WebQuery sends them as a
/// key with an empty value. A normal argument is sent as `name=value`.
fn is_flag(name: &str) -> bool {
	name.starts_with('-')
}

/// Builds one raw TCP command line, escaped the way ServerQuery expects.
fn raw_line(command: &str, args: &[(String, String)]) -> String {
	let mut line = command.to_owned();
	for (name, value) in args {
		line.push(' ');
		if is_flag(name) {
			line.push_str(name);
		} else {
			line.push_str(name);
			line.push('=');
			line.push_str(&escape(value));
		}
	}
	line
}

/// Builds the JSON body of a WebQuery request: `{ "sgid": "4", "-permsid": "" }`.
fn web_body(args: &[(String, String)]) -> Result<String> {
	let mut map = serde_json::Map::new();
	for (name, value) in args {
		let value = if is_flag(name) { String::new() } else { value.clone() };
		map.insert(name.clone(), serde_json::Value::String(value));
	}
	serde_json::to_string(&map).context("could not encode the command")
}

/// Runs one raw TCP ServerQuery command (`login`, `use`, command) with its arguments
/// (`(name, value)` pairs) on the given virtual server.
pub async fn run(
	host: &str,
	port: u16,
	login: &str,
	password: &str,
	server_id: u32,
	command: &str,
	args: &[(String, String)],
) -> Result<Vec<Row>> {
	validate(command, args)?;
	let stream = tokio::time::timeout(TIMEOUT, TcpStream::connect((host, port)))
		.await
		.context("the ServerQuery port did not answer in time")?
		.context("could not connect to the ServerQuery port")?;
	let (read, mut write) = stream.into_split();
	let mut lines = BufReader::new(read).lines();

	// The greeting ("TS3" and a welcome text) comes before the first answer; `read_answer`
	// skips it, because it only stops at the `error` line.
	let send = |line: String| {
		let mut out = line.into_bytes();
		out.push(b'\n');
		out
	};
	let login_line = format!("login {} {}", escape_arg("client_login_name", login), escape_arg("client_login_password", password));
	write.write_all(&send(login_line)).await?;
	read_answer(&mut lines).await?;
	write.write_all(&send(format!("use sid={server_id}"))).await?;
	read_answer(&mut lines).await?;

	write.write_all(&send(raw_line(command, args))).await?;
	let rows = read_answer_rows(&mut lines).await?;
	let _ = write.write_all(&send("quit".to_owned())).await;
	Ok(rows)
}

/// Runs one command over TeamSpeak WebQuery (HTTP): `POST /<server_id>/<command>` with the
/// arguments as a JSON object. `server_id` 0 addresses the instance itself (`/version`).
/// TeamSpeak 6 uses this transport because it has no raw TCP ServerQuery.
pub async fn run_web(
	host: &str,
	port: u16,
	api_key: &str,
	server_id: u32,
	command: &str,
	args: &[(String, String)],
) -> Result<Vec<Row>> {
	validate(command, args)?;
	// The host, port and key go into HTTP headers; control characters must not get in.
	if host.is_empty() || host.chars().any(|c| c.is_control() || c.is_whitespace()) {
		bail!("the server address is not valid");
	}
	let api_key = api_key.trim();
	if api_key.chars().any(|c| c.is_control()) {
		bail!("the API key is not valid");
	}
	let path = if server_id == 0 {
		format!("/{command}")
	} else {
		format!("/{server_id}/{command}")
	};
	let body = web_body(args)?;
	let mut request = format!(
		"POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
		body.len()
	);
	if !api_key.is_empty() {
		request.push_str(&format!("x-api-key: {api_key}\r\n"));
	}
	request.push_str("\r\n");
	request.push_str(&body);

	let (status, raw_body) = tokio::time::timeout(TIMEOUT, async {
		let stream = TcpStream::connect((host, port))
			.await
			.context("could not connect to the WebQuery port")?;
		let (mut read, mut write) = stream.into_split();
		write.write_all(request.as_bytes()).await.context("could not send the command")?;
		write.flush().await.ok();
		let mut raw = Vec::new();
		read.read_to_end(&mut raw).await.context("could not read the answer")?;
		parse_http(&raw)
	})
	.await
	.context("the WebQuery port did not answer in time")??;
	let text = String::from_utf8_lossy(&raw_body);
	parse_web_answer(status, &text)
}

/// Splits an HTTP answer into its status code and body. The server sends `Connection: close`
/// without a length, so reading to the end is enough; chunked answers are decoded too.
fn parse_http(raw: &[u8]) -> Result<(u16, Vec<u8>)> {
	let split = raw
		.windows(4)
		.position(|w| w == b"\r\n\r\n")
		.ok_or_else(|| anyhow!("the WebQuery answer is not HTTP"))?;
	let head = String::from_utf8_lossy(&raw[..split]);
	let mut lines = head.lines();
	let status = lines
		.next()
		.and_then(|line| line.split_whitespace().nth(1))
		.and_then(|code| code.parse::<u16>().ok())
		.ok_or_else(|| anyhow!("the WebQuery answer has no HTTP status"))?;
	let chunked = lines.any(|line| {
		let lower = line.to_ascii_lowercase();
		lower.starts_with("transfer-encoding:") && lower.contains("chunked")
	});
	let body = &raw[split + 4..];
	let body = if chunked { decode_chunked(body)? } else { body.to_vec() };
	Ok((status, body))
}

/// Decodes an HTTP `Transfer-Encoding: chunked` body.
fn decode_chunked(mut data: &[u8]) -> Result<Vec<u8>> {
	let mut out = Vec::new();
	loop {
		let line_end = data
			.windows(2)
			.position(|w| w == b"\r\n")
			.ok_or_else(|| anyhow!("the WebQuery answer is cut short"))?;
		let size_text = String::from_utf8_lossy(&data[..line_end]);
		let size_text = size_text.split(';').next().unwrap_or("").trim();
		let size = usize::from_str_radix(size_text, 16)
			.map_err(|_| anyhow!("the WebQuery answer is not valid HTTP"))?;
		data = &data[line_end + 2..];
		if size == 0 {
			break;
		}
		if data.len() < size + 2 {
			bail!("the WebQuery answer is cut short");
		}
		out.extend_from_slice(&data[..size]);
		data = &data[size + 2..];
	}
	Ok(out)
}

fn json_value_text(value: &serde_json::Value) -> String {
	match value {
		serde_json::Value::String(s) => s.clone(),
		serde_json::Value::Null => String::new(),
		other => other.to_string(),
	}
}

/// Reads a WebQuery answer `{ "body": [rows], "status": { "code", "message", ... } }`.
/// Code 1281 (database empty result set) is not a failure: TeamSpeak sends it for an empty
/// ban list and other lists with no rows.
fn parse_web_answer(http_status: u16, body: &str) -> Result<Vec<Row>> {
	let value: serde_json::Value = serde_json::from_str(body)
		.map_err(|_| anyhow!("the WebQuery answer is not valid JSON (HTTP {http_status})"))?;
	let status = value
		.get("status")
		.ok_or_else(|| anyhow!("the WebQuery answer has no status (HTTP {http_status})"))?;
	let code = status.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
	let message = status
		.get("message")
		.and_then(|m| m.as_str())
		.unwrap_or("the server refused the command");
	if code == 0 {
		let mut rows = Vec::new();
		if let Some(serde_json::Value::Array(items)) = value.get("body") {
			for item in items {
				if let serde_json::Value::Object(map) = item {
					let row: Row = map.iter().map(|(k, v)| (k.clone(), json_value_text(v))).collect();
					rows.push(row);
				}
			}
		}
		return Ok(rows);
	}
	if code == 1281 {
		return Ok(Vec::new());
	}
	let mut detail = message.to_owned();
	if let Some(extra) = status.get("extra_message").and_then(|m| m.as_str()).filter(|m| !m.is_empty()) {
		if extra != message {
			detail.push_str(&format!(" ({extra})"));
		}
	}
	if let Some(perm) = status.get("failed_permission").and_then(|m| m.as_str()).filter(|m| !m.is_empty()) {
		detail.push_str(&format!(" [permission: {perm}]"));
	}
	bail!("{detail}")
}

fn escape_arg(name: &str, value: &str) -> String {
	format!("{name}={}", escape(value))
}

async fn read_answer<R>(lines: &mut tokio::io::Lines<BufReader<R>>) -> Result<()>
where
	R: tokio::io::AsyncRead + Unpin,
{
	read_answer_rows(lines).await.map(|_| ())
}

async fn read_answer_rows<R>(lines: &mut tokio::io::Lines<BufReader<R>>) -> Result<Vec<Row>>
where
	R: tokio::io::AsyncRead + Unpin,
{
	let mut rows = Vec::new();
	loop {
		let line = tokio::time::timeout(TIMEOUT, lines.next_line())
			.await
			.context("the server did not answer in time")?
			.context("the connection was closed")?
			.ok_or_else(|| anyhow!("the connection was closed"))?;
		let line = line.trim_end();
		if line.starts_with("error ") {
			check_error(line)?;
			return Ok(rows);
		}
		if !line.is_empty() {
			rows.extend(parse_rows(line));
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn escape_and_unescape_round_trip() {
		for text in ["plain", "with space", "a/b|c", "back\\slash", "line\nbreak\ttab"] {
			assert_eq!(unescape(&escape(text)), text);
		}
		assert_eq!(escape("a b"), "a\\sb");
	}

	#[test]
	fn parses_rows_and_values() {
		let rows = parse_rows("cid=1 client_nickname=Hello\\sWorld|cid=2 client_nickname=Other");
		assert_eq!(rows.len(), 2);
		assert_eq!(rows[0]["client_nickname"], "Hello World");
		assert_eq!(rows[1]["cid"], "2");
	}

	#[test]
	fn error_line_decides_success() {
		assert!(check_error("error id=0 msg=ok").is_ok());
		let err = check_error("error id=1024 msg=invalid\\sclientID").unwrap_err();
		assert!(err.to_string().contains("invalid clientID"));
	}

	#[test]
	fn commands_outside_the_allowlist_are_refused() {
		let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
		let result = rt.block_on(run("127.0.0.1", 1, "u", "p", 1, "serverstop", &[]));
		assert!(result.is_err());
	}

	#[test]
	fn flags_are_allowed_but_bad_names_are_refused() {
		assert!(validate("channellist", &[("-topic".into(), String::new())]).is_ok());
		assert!(validate("servergrouppermlist", &[("sgid".into(), "4".into()), ("-permsid".into(), String::new())]).is_ok());
		assert!(validate("channellist", &[("bad name".into(), "x".into())]).is_err());
		assert!(validate("channellist", &[("--".into(), String::new())]).is_err());
		assert!(validate("serverstop", &[]).is_err());
	}

	#[test]
	fn raw_line_sends_flags_alone_and_escapes_values() {
		let line = raw_line(
			"servergroupaddclient",
			&[("sgid".into(), "6".into()), ("-permsid".into(), String::new()), ("cldbid".into(), "3".into())],
		);
		assert_eq!(line, "servergroupaddclient sgid=6 -permsid cldbid=3");
		assert_eq!(raw_line("servergrouppermlist", &[("sgid".into(), "4".into())]), "servergrouppermlist sgid=4");
	}

	#[test]
	fn web_body_is_a_json_object_with_flags_as_empty_strings() {
		let body = web_body(&[("sgid".into(), "4".into()), ("-permsid".into(), String::new())]).unwrap();
		let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
		assert_eq!(parsed["sgid"], "4");
		assert_eq!(parsed["-permsid"], "");
	}

	#[test]
	fn web_answer_reads_rows_and_converts_numbers() {
		let rows = parse_web_answer(
			200,
			r#"{"body":[{"clid":"1","cid":2,"client_nickname":"Hello World"}],"status":{"code":0,"message":"ok"}}"#,
		)
		.unwrap();
		assert_eq!(rows.len(), 1);
		assert_eq!(rows[0]["clid"], "1");
		assert_eq!(rows[0]["cid"], "2");
		assert_eq!(rows[0]["client_nickname"], "Hello World");

		// No body at all (for example a successful edit).
		assert!(parse_web_answer(200, r#"{"status":{"code":0,"message":"ok"}}"#).unwrap().is_empty());
	}

	#[test]
	fn web_empty_result_is_not_an_error() {
		let rows = parse_web_answer(200, r#"{"status":{"code":1281,"message":"database empty result set"}}"#).unwrap();
		assert!(rows.is_empty());
	}

	#[test]
	fn web_errors_keep_the_team_speak_message() {
		let perm = parse_web_answer(
			200,
			r#"{"status":{"code":2568,"message":"insufficient client permissions","failed_permission":"b_virtualserver_client_list"}}"#,
		)
		.unwrap_err()
		.to_string();
		assert!(perm.contains("insufficient client permissions"), "{perm}");
		assert!(perm.contains("b_virtualserver_client_list"), "{perm}");

		let key = parse_web_answer(401, r#"{"status":{"code":5122,"extra_message":"invalid api key","message":"invalid apikey"}}"#)
			.unwrap_err()
			.to_string();
		assert!(key.contains("invalid apikey"), "{key}");
		assert!(key.contains("invalid api key"), "{key}");

		let unknown = parse_web_answer(
			400,
			r#"{"status":{"code":1538,"extra_message":"unknown command","message":"invalid parameter"}}"#,
		)
		.unwrap_err()
		.to_string();
		assert!(unknown.contains("unknown command"), "{unknown}");
	}

	#[test]
	fn web_answer_that_is_not_json_is_reported_with_its_http_code() {
		let err = parse_web_answer(404, "<html>not found</html>").unwrap_err().to_string();
		assert!(err.contains("HTTP 404"), "{err}");
		assert!(parse_web_answer(200, "{}").unwrap_err().to_string().contains("no status"));
	}

	#[test]
	fn http_answer_is_split_and_chunked_bodies_are_decoded() {
		let (status, body) = parse_http(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"a\":1}").unwrap();
		assert_eq!(status, 200);
		assert_eq!(body, b"{\"a\":1}");

		let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"a\"\r\n3\r\n:1}\r\n0\r\n\r\n";
		let (status, body) = parse_http(chunked).unwrap();
		assert_eq!(status, 200);
		assert_eq!(body, b"{\"a\":1}");

		assert!(parse_http(b"no headers here").is_err());
	}
}
