//! Connects to a TeamSpeak 6 server with the ava-ts6 client, joins with a
//! nickname and prints the commands the server sends back.
//!
//! Usage: `cargo run --example probe -- 127.0.0.1:9987 [nickname] [seconds]`

use std::net::SocketAddr;
use std::time::Duration;

use ava_ts6::client::Client;
use ava_ts6::connection::Incoming;
use ava_ts6::identity::Identity;
use ava_ts6::packets::{Direction, Flags, OutCommand, PacketType};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
	let addr: SocketAddr = std::env::args()
		.nth(1)
		.unwrap_or_else(|| "127.0.0.1:9987".into())
		.parse()?;
	let nickname = std::env::args().nth(2).unwrap_or_else(|| "ava-probe".into());
	let seconds: u64 = std::env::args().nth(3).and_then(|s| s.parse().ok()).unwrap_or(5);

	let identity = Identity::create();
	let mut client = Client::bind(addr, identity.key().clone()).await?;
	client.connect().await?;
	println!("connected, client id {:?}", client.client_id());

	let mut init = OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, "clientinit");
	init.write_arg("client_nickname", &nickname);
	init.write_arg("client_version", &"3.?.? [Build: 5680278000]");
	init.write_arg("client_platform", &"Linux");
	init.write_arg("client_input_muted", &0);
	init.write_arg("client_output_muted", &0);
	init.write_arg("client_input_hardware", &1);
	init.write_arg("client_output_hardware", &1);
	init.write_arg("client_default_channel", &"");
	init.write_arg("client_default_channel_password", &"");
	init.write_arg("client_server_password", &"");
	init.write_arg("client_meta_data", &"");
	init.write_arg(
		"client_version_sign",
		&"Hjd+N58Gv3ENhoKmGYy2bNRBsNNgm5kpiaQWxOj5HN2DXttG6REjymSwJtpJ8muC2gSwRuZi0R+8Laan5ts5CQ==",
	);
	init.write_arg("client_key_offset", &identity.counter());
	init.write_arg("client_default_token", &"");
	client.send_command(init).await?;

	let deadline = tokio::time::Instant::now() + Duration::from_secs(seconds);
	while tokio::time::Instant::now() < deadline {
		match tokio::time::timeout(Duration::from_millis(300), client.next()).await {
			Ok(Ok(Incoming::Command(content))) => {
				println!("CMD {}", String::from_utf8_lossy(&content));
			}
			Ok(Ok(Incoming::Audio { from, .. })) => println!("AUDIO from {from}"),
			Ok(Ok(other)) => println!("{other:?}"),
			Ok(Err(e)) => {
				eprintln!("error: {e}");
				break;
			}
			Err(_) => {}
		}
	}
	Ok(())
}
