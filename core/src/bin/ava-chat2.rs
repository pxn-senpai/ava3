//! Live chat delivery test: two clients join the same channel, one sends a message,
//! the other one must receive it.

use std::time::Duration;

use ava_core::protocol::{Action, ChatTarget, Event, Snapshot};
use ava_core::session::spawn_session;
use tokio::sync::mpsc;

struct Peer {
	name: String,
	session: ava_core::session::SessionHandle,
	rx: mpsc::UnboundedReceiver<Event>,
	joined: bool,
	ch: u64,
	wanted: u64,
}

fn start(name: &str, address: &str, port: u16, wanted: u64) -> Peer {
	let (tx, rx) = mpsc::unbounded_channel();
	let session = spawn_session(
		name.to_owned(),
		address.to_owned(),
		port,
		name.to_owned(),
		None,
		tsclientlib::Identity::create(),
		tx,
	);
	Peer { name: name.to_owned(), session, rx, joined: false, ch: 0, wanted }
}

impl Peer {
	fn on_snapshot(&mut self, snap: &Snapshot) {
		let me = snap.clients.iter().find(|c| c.is_self);
		self.ch = me.map(|c| c.channel_id).unwrap_or(0);
		if !self.joined && self.ch != 0 && snap.channels.len() > 100 && self.ch != self.wanted {
			let ok = snap.channels.iter().any(|c| c.id == self.wanted && !c.is_spacer && !c.password);
			if ok {
				let _ = self.session.actions.send(Action::Join { channel_id: self.wanted, password: None });
			}
		}
		if self.ch == self.wanted {
			if !self.joined {
				eprintln!("[ok] {} joined {}", self.name, self.wanted);
			}
			self.joined = true;
		}
	}
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
	let args: Vec<String> = std::env::args().skip(1).collect();
	let address = args.first().cloned().unwrap_or_else(|| "46.38.138.68".into());
	let port: u16 = args.get(1).and_then(|p| p.parse().ok()).unwrap_or(7039);
	let channel: u64 = args.get(2).and_then(|p| p.parse().ok()).unwrap_or(221);

	let mut receiver = start("ava-chat-receiver", &address, port, channel);
	let mut sender = start("ava-chat-sender", &address, port, channel);

	let mut sent = false;
	let mut got = false;
	let deadline = tokio::time::Instant::now() + Duration::from_secs(100);
	loop {
		if tokio::time::Instant::now() >= deadline {
			eprintln!("[timeout] sent={sent} got={got}");
			break;
		}
		tokio::select! {
			ev = receiver.rx.recv() => match ev {
				Some(Event::Snapshot { snapshot, .. }) => receiver.on_snapshot(&snapshot),
				Some(Event::Message { message, channel_id, pm_with, .. }) => {
					eprintln!("[recv ch{channel_id} pm{pm_with:?}] {}: {}", message.from.nickname, message.text);
					if message.text.contains("ava chat2 check") && message.from.nickname != receiver.name {
						got = true;
						eprintln!("[ok] receiver got the channel message");
					}
				}
				Some(Event::Notice { code, message, .. }) => eprintln!("[recv notice] {code}: {message}"),
				Some(Event::Status { state, message, .. }) => {
					eprintln!("[recv status] {state:?} {}", message.unwrap_or_default());
					if matches!(state, ava_core::protocol::ConnState::Error) { break; }
				}
				Some(_) => {}
				None => break,
			},
			ev = sender.rx.recv() => match ev {
				Some(Event::Snapshot { snapshot, .. }) => {
					sender.on_snapshot(&snapshot);
					if sender.joined && receiver.joined && !sent {
						eprintln!("[act] sender sends channel message");
						let _ = sender.session.actions.send(Action::Chat {
							target: ChatTarget::Channel,
							text: format!("ava chat2 check: hello from {} at {}", sender.name, now()),
						});
						sent = true;
					}
				}
				Some(Event::Notice { code, message, .. }) => eprintln!("[send notice] {code}: {message}"),
				Some(Event::Status { state, .. }) => {
					if matches!(state, ava_core::protocol::ConnState::Error) { break; }
				}
				Some(_) => {}
				None => break,
			},
			_ = tokio::time::sleep(Duration::from_millis(500)), if sent && !got && false => {}
		}
		if got {
			let _ = receiver.session.actions.send(Action::Disconnect);
			let _ = sender.session.actions.send(Action::Disconnect);
			tokio::time::sleep(Duration::from_millis(600)).await;
			break;
		}
		if sent && !got {
			// Keep going until the deadline, but leave the loop when both are gone.
		}
	}
	eprintln!("[done] sent={sent} got={got}");
	Ok(())
}

fn now() -> String {
	std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_secs().to_string())
		.unwrap_or_default()
}
