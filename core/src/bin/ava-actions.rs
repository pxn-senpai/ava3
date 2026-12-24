//! Live action test: connects, joins a channel, chats, mutes, sets away, disconnects.

use std::time::Duration;

use ava_core::protocol::{Action, ChatTarget, Event, Snapshot};
use ava_core::session::spawn_session;
use tokio::sync::mpsc;

fn pick_channel(snap: &Snapshot) -> u64 {
	// Prefer a normal (non spacer) channel that is not our own, with room.
	snap.channels
		.iter()
		.filter(|c| !c.is_spacer && c.id != snap.channels.iter().find(|c| c.id == 0).map(|_| 0).unwrap_or(0))
		.max_by_key(|c| c.id)
		.map(|c| c.id)
		.unwrap_or(1)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
	let args: Vec<String> = std::env::args().skip(1).collect();
	let address = args.first().cloned().unwrap_or_else(|| "46.38.138.68".into());
	let port: u16 = args.get(1).and_then(|p| p.parse().ok()).unwrap_or(7039);
	let nick = args.get(2).cloned().unwrap_or_else(|| "ava-action-check".into());

	let (tx, mut rx) = mpsc::unbounded_channel();
	let session = spawn_session("probe".into(), address, port, nick, None, tsclientlib::Identity::create(), tx);

	let mut stage = 0u8;
	let mut joined_to = 0u64;
	let mut deadline = tokio::time::Instant::now() + Duration::from_secs(30);
	loop {
		let ev = match tokio::time::timeout_at(deadline, rx.recv()).await {
			Ok(Some(ev)) => ev,
			Ok(None) => break,
			Err(_) => {
				eprintln!("[timeout] stage {stage}");
				break;
			}
		};
		match ev {
			Event::Status { state, message, .. } => {
				eprintln!("[status] {state:?} {}", message.unwrap_or_default());
				if matches!(state, ava_core::protocol::ConnState::Disconnected) && stage == 7 {
					break;
				}
				if matches!(state, ava_core::protocol::ConnState::Error) {
					break;
				}
			}
			Event::Notice { code, message, .. } => eprintln!("[notice] {code}: {message}"),
			Event::Message { channel_id, pm_with, message, .. } => {
				eprintln!("[chat ch{channel_id} pm{pm_with:?}] {}: {}", message.from.nickname, message.text);
			}
			Event::Snapshot { snapshot, .. } => {
				let me = snapshot.clients.iter().find(|c| c.is_self);
				let (me_ch, muted_in, muted_out, away) = me
					.map(|c| (c.channel_id, c.input_muted, c.output_muted, c.away))
					.unwrap_or((0, false, false, false));
				if snapshot.channels.len() % 20 < 4 || snapshot.channels.len() > 200 {
					eprintln!("[snap] stage {stage} self ch={me_ch} inMuted={muted_in} outMuted={muted_out} away={away} chans={} clients={}", snapshot.channels.len(), snapshot.clients.len());
				}
				// Wait until most of the channel list is loaded, so a real channel is picked.
				if stage == 0 && snapshot.clients.iter().any(|c| c.is_self) && snapshot.channels.len() > 100 {
					// find a target channel: a non spacer without password, not our own
					let target = snapshot
						.channels
						.iter()
						.filter(|c| !c.is_spacer && c.id != me_ch && !c.password)
						.max_by_key(|c| c.id)
						.map(|c| c.id)
						.unwrap_or(1);
					joined_to = target;
					eprintln!("[act] join {target}");
					let _ = session.actions.send(Action::Join { channel_id: target, password: None });
					stage = 1;
					deadline = tokio::time::Instant::now() + Duration::from_secs(15);
				} else if stage == 1 && me_ch == joined_to {
					eprintln!("[ok] joined channel {joined_to}");
					eprintln!("[act] chat channel");
					let _ = session.actions.send(Action::Chat { target: ChatTarget::Channel, text: "ava action check: channel message".into() });
					stage = 2;
					deadline = tokio::time::Instant::now() + Duration::from_secs(10);
				} else if stage == 2 {
					eprintln!("[act] set muted input+output");
					let _ = session.actions.send(Action::SetMuted { input_muted: Some(true), output_muted: Some(true) });
					stage = 3;
					deadline = tokio::time::Instant::now() + Duration::from_secs(8);
				} else if stage == 3 && muted_in && muted_out {
					eprintln!("[ok] muted flags reflected in snapshot");
					eprintln!("[act] set away");
					let _ = session.actions.send(Action::SetAway { message: Some("ava action check".into()) });
					stage = 4;
					deadline = tokio::time::Instant::now() + Duration::from_secs(8);
				} else if stage == 4 && away {
					eprintln!("[ok] away reflected in snapshot");
					eprintln!("[act] server chat");
					let _ = session.actions.send(Action::Chat { target: ChatTarget::Server, text: "ava action check: server message".into() });
					stage = 5;
					deadline = tokio::time::Instant::now() + Duration::from_secs(10);
				} else if stage == 5 {
					eprintln!("[act] unmute + clear away");
					let _ = session.actions.send(Action::SetMuted { input_muted: Some(false), output_muted: Some(false) });
					let _ = session.actions.send(Action::SetAway { message: None });
					stage = 6;
					deadline = tokio::time::Instant::now() + Duration::from_secs(8);
				} else if stage == 6 && !muted_in && !muted_out && !away {
					eprintln!("[ok] unmuted and away cleared");
					eprintln!("[act] disconnect");
					let _ = session.actions.send(Action::Disconnect);
					stage = 7;
					deadline = tokio::time::Instant::now() + Duration::from_secs(6);
				}
			}
			_ => {}
		}
	}
	eprintln!("[done] stage {stage}");
	Ok(())
}
