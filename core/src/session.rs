//! One TeamSpeak connection: connect, keep the UI updated with snapshots, and apply
//! actions from the UI (join channel, send chat, mute/deafen, disconnect).
//!
//! Events go out through an mpsc channel, and actions come in through another one.
//! The caller (the Tauri shell later, or the probe binary now) owns both ends.

use anyhow::{anyhow, Context, Result};
use futures::StreamExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, Mutex as AsyncMutex};
use base64::Engine as _;
use tsclientlib::prelude::{M2BChannelEditExt, M2BClientMoveExt, M2BClientUpdateExt};
use tsclientlib::messages::c2s::{OutBanClientPart, OutClientEditPart, OutClientKickPart, OutClientMovePart, OutClientPokeRequestPart, OutFileListRequestPart, OutPrivilegeKeyUsePart, OutChannelCreatePart, OutChannelDeletePart};
use tsclientlib::{ChannelId, ClientId, Connection, Reason, DisconnectOptions, FileDownloadResult, FiletransferHandle, Identity, InMessage, MessageTarget, OutCommandExt, StreamItem, TextMessageTargetMode};

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use tsproto_packets::packets::{AudioData, Direction, Flags, InAudioBuf, OutCommand, PacketType};

use crate::audio::{self, PacketSink, Playback, Sender, TransmitMode};
use crate::protocol::{Action, ChatFrom, ChatMessage, ChatTarget, ConnState, Event, FileEntry, TransmitConfig};
use crate::snapshot::build_snapshot;

/// How many times a connection attempt is tried when the library fails before connecting.
const CONNECT_ATTEMPTS: u32 = 3;
/// Pause between attempts.
const RETRY_DELAY: std::time::Duration = std::time::Duration::from_secs(2);

/// How long to wait for the server's first book before giving up.
const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// A person counts as talking for this long after their last voice packet.
const SPEAK_HOLD: std::time::Duration = std::time::Duration::from_millis(600);
/// How often the talking set is checked.
const SPEAK_TICK: std::time::Duration = std::time::Duration::from_millis(150);
/// File transfer requests go out one at a time. A burst makes the server refuse most of
/// them, so avatars and rank icons would never arrive.
const FETCH_TICK: std::time::Duration = std::time::Duration::from_millis(250);
/// How often the server group list may be asked for again when a new group id shows up.
const GROUP_REFRESH: std::time::Duration = std::time::Duration::from_secs(60);

/// Tracks who is sending voice, for the speaking indicator.
#[derive(Default)]
pub struct Speakers {
	last: HashMap<u16, std::time::Instant>,
	sent: Vec<u16>,
}

impl Speakers {
	/// A voice packet arrived from this client.
	pub fn heard(&mut self, id: u16, now: std::time::Instant) {
		self.last.insert(id, now);
	}

	/// Forgets people who have been quiet for `SPEAK_HOLD`. Returns the new set only when it changed.
	pub fn tick(&mut self, now: std::time::Instant) -> Option<Vec<u16>> {
		self.last.retain(|_, seen| now.duration_since(*seen) < SPEAK_HOLD);
		let mut ids: Vec<u16> = self.last.keys().copied().collect();
		ids.sort_unstable();
		if ids == self.sent {
			return None;
		}
		self.sent = ids.clone();
		Some(ids)
	}
}

#[cfg(test)]
mod speakers_tests {
	use super::*;

	#[test]
	fn talking_set_follows_voice_packets() {
		let mut s = Speakers::default();
		let t0 = std::time::Instant::now();
		assert_eq!(s.tick(t0), None, "nobody talking: nothing to report");
		s.heard(7, t0);
		s.heard(3, t0);
		assert_eq!(s.tick(t0), Some(vec![3, 7]), "sorted, and reported once");
		assert_eq!(s.tick(t0 + SPEAK_TICK), None, "unchanged set is not reported again");
		s.heard(7, t0 + SPEAK_HOLD);
		// 3 has been quiet for the whole hold time; 7 is still talking.
		assert_eq!(s.tick(t0 + SPEAK_HOLD), Some(vec![7]));
		assert_eq!(s.tick(t0 + SPEAK_HOLD * 3), Some(vec![]), "silence after the hold time is reported");
	}
}

/// Largest avatar we send or accept, in bytes (TeamSpeak's own default limit is 500 KB).
const MAX_AVATAR_BYTES: usize = 500 * 1024;
/// Largest file we send or save through the channel file area.
const MAX_FILE_BYTES: usize = 20 * 1024 * 1024;

/// Voice activation level used until the UI chooses one.
const DEFAULT_VOICE_THRESHOLD_DB: f32 = -45.0;

/// Microphone sender and speaker mixer for one connection.
struct AudioState {
	playback: Arc<Mutex<Playback>>,
	sink: PacketSink,
	sender: Sender,
	/// What the speaker plays, used as the echo reference.
	echo_tap: crate::echo::RenderTap,
}

/// Handle the caller keeps to control a running session.
#[derive(Clone)]
pub struct SessionHandle {
	pub actions: mpsc::UnboundedSender<Action>,
}

/// Starts a connection in a background task. Events arrive on `events`,
/// and the returned handle sends actions back to the session.
pub fn spawn_session(
	conn_id: String,
	address: String,
	port: u16,
	nickname: String,
	password: Option<String>,
	identity: Identity,
	events: mpsc::UnboundedSender<Event>,
) -> SessionHandle {
	let (action_tx, action_rx) = mpsc::unbounded_channel();
	// The action receiver is shared with each attempt, so a retry keeps the same UI actions.
	let actions = Arc::new(AsyncMutex::new(action_rx));
	tokio::spawn(async move {
		for attempt in 1..=CONNECT_ATTEMPTS {
			send_status(&events, &conn_id, ConnState::Connecting, None);
			// Run the attempt in its own task. tsclientlib can panic while connecting, and a
			// panic would otherwise end this task without any status for the UI.
			let inner = tokio::spawn({
				let events = events.clone();
				let conn_id = conn_id.clone();
				let address = address.clone();
				let nickname = nickname.clone();
				let password = password.clone();
				let identity = identity.clone();
				let actions = actions.clone();
				async move {
					run(&conn_id, &address, port, &nickname, password, identity, &events, actions).await
				}
			});
			let result = match inner.await {
				Ok(result) => result,
				Err(join_err) => Err(anyhow!("internal error: {join_err}")),
			};
			match result {
				Ok(()) => {
					send_status(&events, &conn_id, ConnState::Disconnected, None);
					return;
				}
				Err(err) => {
					// Only the failures that come from the library's connect step are retried.
					let msg = format!("{err:#}").to_ascii_lowercase();
					let transient = ["timed out", "timeout", "not acked", "internal error"]
						.iter()
						.any(|pat| msg.contains(pat));
					if transient && attempt < CONNECT_ATTEMPTS {
						tokio::time::sleep(RETRY_DELAY).await;
						continue;
					}
					// Show the plain explanation and the technical detail, so the cause can be reported.
					let detail = format!("{err:#}");
					send_status(
						&events,
						&conn_id,
						ConnState::Error,
						Some(format!("{}\n\nTechnical detail: {detail}", friendly(&err))),
					);
					return;
				}
			}
		}
	});
	SessionHandle { actions: action_tx }
}

fn send_status(
	events: &mpsc::UnboundedSender<Event>,
	conn_id: &str,
	state: ConnState,
	message: Option<String>,
) {
	let _ = events.send(Event::Status {
		conn_id: conn_id.to_owned(),
		state,
		message,
	});
}

fn send_notice(events: &mpsc::UnboundedSender<Event>, conn_id: &str, code: &str, message: String) {
	let _ = events.send(Event::Notice {
		conn_id: conn_id.to_owned(),
		code: code.to_owned(),
		message,
	});
}

async fn run(
	conn_id: &str,
	address: &str,
	port: u16,
	nickname: &str,
	password: Option<String>,
	identity: Identity,
	events: &mpsc::UnboundedSender<Event>,
	actions: Arc<AsyncMutex<mpsc::UnboundedReceiver<Action>>>,
) -> Result<()> {
	// Holding the lock for this attempt only: it is released when the attempt ends or panics.
	let mut actions = actions.lock_owned().await;
	let mut builder = Connection::build(format!("{address}:{port}"))
		.identity(identity)
		.name(nickname.to_owned());
	if let Some(pwd) = password.filter(|p| !p.is_empty()) {
		builder = builder.password(pwd);
	}
	let mut con = builder.connect().context("could not start the connection")?;

	// Audio is optional: without a usable microphone or speaker the text side still works.
	let (playback_obj, sink) = Playback::new();
	let echo_tap = playback_obj.tap.clone();
	let playback = Arc::new(Mutex::new(playback_obj));
	let mut audio_state = AudioState {
		playback: playback.clone(),
		echo_tap,
		sink,
		sender: Sender::new(TransmitMode::VoiceActivation {
			threshold_db: DEFAULT_VOICE_THRESHOLD_DB,
		})?,
	};
	let mut engine = match audio::start(playback, None, None) {
		Ok((engine, warnings)) => {
			for warning in warnings {
				send_notice(events, conn_id, "audio_unavailable", warning);
			}
			Some(engine)
		}
		Err(err) => {
			send_notice(events, conn_id, "audio_unavailable", format!("Audio is off: {err:#}"));
			None
		}
	};

	let mut connected = false;
	// False once every UI handle is gone. The connection then keeps running, and only
	// an explicit Disconnect action (or the connect deadline) ends it.
	let mut actions_open = true;
	let mut encoder_warned = false;
	// tsclientlib 0.2 can panic inside its own connect task (it then never reports
	// anything), so give up if the server has not sent its book within the deadline.
	let connect_deadline = tokio::time::sleep(CONNECT_TIMEOUT);
	tokio::pin!(connect_deadline);
	// File transfers in flight: avatar downloads (by client id) and our own avatar upload.
	let mut downloads: HashMap<FiletransferHandle, u16> = HashMap::new();
	let mut uploads: HashMap<FiletransferHandle, Vec<u8>> = HashMap::new();
	// Channel file transfers: the name of each file, by transfer handle.
	let mut file_downloads: HashMap<FiletransferHandle, String> = HashMap::new();
	let mut file_uploads: HashMap<FiletransferHandle, String> = HashMap::new();
	// Avatars and rank icons wait in these queues and go out one at a time.
	let mut avatar_queue: std::collections::VecDeque<(u16, String)> = Default::default();
	let mut avatar_tries: HashMap<(u16, String), u8> = HashMap::new();
	let mut avatar_handles: HashMap<FiletransferHandle, (u16, String)> = HashMap::new();
	let mut avatar_done: Arc<Mutex<HashSet<u16>>> = Arc::new(Mutex::new(HashSet::new()));
	let mut icon_queue: std::collections::VecDeque<u32> = Default::default();
	let mut icon_tries: HashMap<u32, u8> = HashMap::new();
	let mut icon_downloads: HashMap<FiletransferHandle, u32> = HashMap::new();
	let mut fetch_tick = tokio::time::interval(FETCH_TICK);
	// The server group list is asked for once per connection, and again when the book shows
	// a rank id we do not know yet (a group made after we connected).
	let mut groups_asked_at: Option<std::time::Instant> = None;
	// The return code of our servergrouplist request. Its refusal is expected and not shown.
	let mut group_list_handle: Option<u16> = None;
	let mut speakers = Speakers::default();
	let mut speak_tick = tokio::time::interval(SPEAK_TICK);
	// File list entries arriving for the folder we asked about; sent to the UI at the end.
	let mut file_list: Vec<FileEntry> = Vec::new();
	loop {
		let (frames, audio_errors) = match engine.as_mut() {
			Some(engine) => (Some(&mut engine.frames), Some(&mut engine.errors)),
			None => (None, None),
		};
		// Wait for either the next connection event or the next UI action.
		// The borrow of `con` ends inside this statement, so the arms below may use it.
		let step = tokio::select! {
			step = async {
				match con.events().next().await {
					Some(Ok(StreamItem::BookEvents(_))) => Step::Book,
					Some(Ok(StreamItem::MessageEvent(msg))) => Step::Message(msg),
					Some(Ok(StreamItem::RawCommand(name, args))) => Step::StreamCommand(name, args),
					Some(Ok(StreamItem::MessageResult(handle, Err(_))))
						if group_list_handle == Some(handle.0) =>
					{
						Step::Other
					}
					Some(Ok(StreamItem::MessageResult(_, Err(err)))) => Step::CommandError(err.to_string()),
					Some(Ok(StreamItem::Audio(packet))) => Step::Audio(packet),
					Some(Ok(StreamItem::FileDownload(handle, result))) => Step::Download(handle, result),
					Some(Ok(StreamItem::FileUpload(handle, result))) => Step::Upload(handle, result),
					Some(Ok(StreamItem::FiletransferFailed(handle, _))) => Step::TransferFailed(handle),
					Some(Ok(_)) => Step::Other,
					Some(Err(e)) => Step::Failed(e.to_string()),
					None => Step::Closed,
				}
			} => step,
			action = actions.recv(), if actions_open => Step::Action(action),
			frame = next_frame(frames) => Step::Frame(frame),
			error = next_audio_error(audio_errors) => Step::AudioError(error),
			_ = &mut connect_deadline, if !connected => Step::TimedOut,
			_ = speak_tick.tick() => Step::SpeakTick,
			_ = fetch_tick.tick() => Step::FetchTick,
		};

		match step {
			Step::Book => {
				if groups_asked_at.is_none() {
					// The library does not ask for the group list on its own on every server. Without
					// it the book has no group names, rank order or icon ids, so no ranks show.
					group_list_handle = request_group_list(&mut con);
					groups_asked_at = Some(std::time::Instant::now());
				}
				if !connected {
					connected = true;
					// Like the official client, subscribe to all channels. Without this the
					// server only tells us about people in our own channel.
					let subscribe = con.get_state()?.server.set_subscribed(true);
					subscribe.send(&mut con)?;
					// Without these registrations the server never sends chat
					// (text) notifications, so incoming messages would not arrive.
					con.register_text_notifications()?;
					send_status(events, conn_id, ConnState::Connected, None);
				}
				// Full snapshot after each book update. Simple and always correct;
				// finer-grained patches can come later if the UI needs them.
				let snap = build_snapshot(con.get_state()?);
				// A rank we cannot name yet: ask for the group list again, at most once a minute.
				let known: HashSet<u64> = snap.groups.iter().map(|g| g.id).collect();
				let unknown = snap
					.clients
					.iter()
					.any(|c| !c.is_query && c.group_ids.iter().any(|g| !known.contains(g)));
				if unknown && groups_asked_at.is_some_and(|t| t.elapsed() >= GROUP_REFRESH) {
					group_list_handle = request_group_list(&mut con);
					groups_asked_at = Some(std::time::Instant::now());
				}
				let _ = events.send(Event::Snapshot {
					conn_id: conn_id.to_owned(),
					snapshot: snap,
				});
				queue_avatars(&mut con, &mut avatar_queue, &mut avatar_tries, &avatar_done);
				queue_group_icons(&mut con, &mut icon_queue, &mut icon_tries);
			}
			Step::Message(msg) => {
				match &msg {
					InMessage::FileList(list) => {
						for part in list.iter() {
							file_list.push(FileEntry {
								name: part.name.clone(),
								size: part.size,
								is_file: part.is_file,
								modified: part.date_time.unix_timestamp(),
							});
						}
					}
					InMessage::FileListFinished(done) => {
						let entries = std::mem::take(&mut file_list);
						let path = done.iter().next().map(|p| p.path.clone()).unwrap_or_else(|| "/".to_owned());
						let _ = events.send(Event::FileList {
							conn_id: conn_id.to_owned(),
							path,
							entries,
						});
					}
					_ => {}
				}
				if let InMessage::TextMessage(text) = msg {
					let Ok(state) = con.get_state() else { continue };
					let own_channel = state
						.clients
						.get(&state.own_client)
						.map(|c| c.channel.0)
						.unwrap_or(0);
					for part in text.iter() {
						// A server-wide message has no channel of its own. It is shown in the chat of the
						// channel we are in, with a label, so it is not lost.
						let to_server = matches!(part.target, TextMessageTargetMode::Server);
						let channel_id = match part.target {
							TextMessageTargetMode::Channel | TextMessageTargetMode::Server => own_channel,
							_ => 0,
						};
						// A private message is shown in the conversation with its sender. Our own
						// private messages are added by the UI when we send them.
						let pm_with = match part.target {
							TextMessageTargetMode::Client if part.invoker_id.0 != state.own_client.0 => {
								Some(part.invoker_id.0)
							}
							TextMessageTargetMode::Client => continue,
							_ => None,
						};
						let _ = events.send(Event::Message {
							conn_id: conn_id.to_owned(),
							channel_id,
							pm_with,
							message: ChatMessage {
								id: next_message_id(),
								from: ChatFrom {
									id: part.invoker_id.0,
									nickname: part.invoker_name.clone(),
								},
								text: if to_server {
									format!("[سرور] {}", part.message)
								} else {
									part.message.clone()
								},
								ts: now_millis(),
							},
						});
					}
				}
			}
			Step::StreamCommand(command, arguments) => {
				let _ = events.send(Event::StreamCommand {
					conn_id: conn_id.to_owned(),
					command,
					arguments,
				});
			}
			Step::CommandError(message) => send_notice(events, conn_id, "server_command", message),
			Step::Audio(packet) => {
				// Remember who is sending voice, for the speaking indicator.
				if let AudioData::S2C { from, .. } | AudioData::S2CWhisper { from, .. } = packet.data().data() {
					speakers.heard(*from, std::time::Instant::now());
				}
				// Hand the packet to the speaker thread. Never blocks.
				let _ = audio_state.sink.send(packet);
			}
			Step::SpeakTick => {
				if let Some(ids) = speakers.tick(std::time::Instant::now()) {
					let _ = events.send(Event::Talking {
						conn_id: conn_id.to_owned(),
						client_ids: ids,
					});
				}
			}
			Step::Frame(Some(frame)) => {
				// The microphone can deliver frames while the server is still answering.
				// The library reports "Currently not connected" for those, so such frames are
				// dropped instead of ending the session.
				if let Ok(state) = con.get_state() {
					let muted = state
						.clients
						.get(&state.own_client)
						.map(|c| c.input_muted)
						.unwrap_or(false);
					// One bad frame (encoder error) is dropped; it must not end the whole connection.
					// The user is told once, not for every frame.
					match audio_state.sender.process(&frame, muted) {
						Ok(Some(packet)) => {
							let _ = con.send_audio(packet);
						}
						Ok(None) => {}
						Err(e) => {
							if !encoder_warned {
								encoder_warned = true;
								send_notice(events, conn_id, "audio_encoder_error", format!("{e:#}"));
							}
						}
					}
				}
			}
			Step::Frame(None) => {
				// The microphone stopped. Keep the text side running without audio.
				engine = None;
				send_notice(events, conn_id, "audio_stopped", "The microphone stopped.".into());
			}
			Step::AudioError(Some(message)) => {
				send_notice(events, conn_id, "audio_device_error", message);
			}
			Step::AudioError(None) => {}
			Step::Download(handle, result) => {
				if let Some(client_id) = downloads.remove(&handle) {
					avatar_handles.remove(&handle);
					tokio::spawn(read_avatar(
						events.clone(),
						conn_id.to_owned(),
						client_id,
						result,
						avatar_done.clone(),
					));
				} else if let Some(icon_id) = icon_downloads.remove(&handle) {
					tokio::spawn(read_group_icon(events.clone(), conn_id.to_owned(), icon_id, result));
				} else if let Some(name) = file_downloads.remove(&handle) {
					tokio::spawn(save_file(events.clone(), conn_id.to_owned(), name, result));
				}
			}
			Step::Upload(handle, result) => {
				if let Some(bytes) = uploads.remove(&handle) {
					let name = file_uploads.remove(&handle);
					let events = events.clone();
					let conn_id = conn_id.to_owned();
					tokio::spawn(async move {
						let mut stream = result.stream;
						let ok = stream.write_all(&bytes).await.is_ok() && stream.shutdown().await.is_ok();
						if let (true, Some(name)) = (ok, name) {
							send_notice(&events, &conn_id, "file_sent", name);
						}
					});
				}
			}
			Step::TransferFailed(handle) => {
				// No avatar on the server for that person, or the transfer broke. Show the letter.
				if let Some((client_id, avatar)) = avatar_handles.remove(&handle) {
    					downloads.remove(&handle);
    					let tries = avatar_tries.entry((client_id, avatar.clone())).or_insert(0);
    					if *tries < 2 {
    						*tries += 1;
    						avatar_queue.push_back((client_id, avatar));
    					}
    				}
    				if let Some(icon_id) = icon_downloads.remove(&handle) {
    					let tries = icon_tries.entry(icon_id).or_insert(0);
    					if *tries < 2 {
    						*tries += 1;
    						icon_queue.push_back(icon_id);
    					}
    				}
    				uploads.remove(&handle);
				if let Some(name) = file_downloads.remove(&handle).or_else(|| file_uploads.remove(&handle)) {
					send_notice(events, conn_id, "file_failed", name);
				}
			}
			Step::Action(Some(Action::SendFile { name, data })) => match send_file(&mut con, &name, &data) {
				Ok((handle, bytes, name)) => {
					uploads.insert(handle, bytes);
					file_uploads.insert(handle, name);
				}
				Err(err) => send_notice(events, conn_id, "file_failed", format!("{err:#}")),
			},
			Step::Action(Some(Action::WhisperToggle { client_id })) => {
				let mut ids = audio_state.sender.whisper_targets().to_vec();
				if let Some(pos) = ids.iter().position(|&id| id == client_id) {
					ids.remove(pos);
				} else if ids.len() >= 10 {
					send_notice(events, conn_id, "whisper_full", "at most 10 whisper targets".to_owned());
				} else {
					ids.push(client_id);
				}
				audio_state.sender.set_whisper_targets(ids.clone());
				let _ = events.send(Event::WhisperTargets { conn_id: conn_id.to_owned(), client_ids: ids });
			}
			Step::Action(Some(Action::WhisperClear)) => {
				audio_state.sender.set_whisper_targets(Vec::new());
				let _ = events.send(Event::WhisperTargets { conn_id: conn_id.to_owned(), client_ids: Vec::new() });
			}
			Step::Action(Some(Action::FetchFile { name, path })) => match fetch_file(&mut con, &name, path.as_deref()) {
				Ok(handle) => {
					file_downloads.insert(handle, name);
				}
				Err(err) => send_notice(events, conn_id, "file_failed", format!("{err:#}")),
			},
			Step::Action(Some(Action::SetAvatar { data })) => match upload_avatar(&mut con, &data) {
				Ok((handle, bytes)) => {
					uploads.insert(handle, bytes);
				}
				Err(err) => send_notice(events, conn_id, "avatar_failed", format!("{err:#}")),
			},
			Step::Action(Some(Action::StreamRequest { command, arguments })) => {
				if let Err(err) = send_stream_request(&mut con, &command, &arguments) {
					send_notice(events, conn_id, "stream_error", format!("{err:#}"));
				}
			}
			Step::FetchTick => {
    				if !connected {
    					continue;
    				}
    				if let Some((client_id, avatar)) = avatar_queue.pop_front() {
    					let done = avatar_done.lock().map(|d| d.contains(&client_id)).unwrap_or(true);
    					if !done {
    						if let Ok(handle) = con.download_file(ChannelId(0), &format!("/avatar_{avatar}"), None, None) {
    							downloads.insert(handle, client_id);
    							avatar_handles.insert(handle, (client_id, avatar));
    						}
    					}
    				} else if let Some(icon_id) = icon_queue.pop_front() {
    					if let Ok(handle) = con.download_file(ChannelId(0), &format!("/icon_{icon_id}"), None, None) {
    						icon_downloads.insert(handle, icon_id);
    					}
    				}
    			}
    			Step::Other => {}
			Step::TimedOut => return Err(anyhow!("timed out waiting for the server")),
			Step::Failed(msg) => return Err(anyhow!("connection error: {msg}")),
			Step::Closed => return Err(anyhow!("connection closed by the server")),
			Step::Action(None) => actions_open = false,
			Step::Action(Some(Action::Disconnect)) => {
				con.disconnect(DisconnectOptions::new())?;
				// Let the disconnect packet go out before the task ends, but never wait long.
				let flush = con.events().for_each(|_| futures::future::ready(()));
				let _ = tokio::time::timeout(std::time::Duration::from_secs(2), flush).await;
				return Ok(());
			}
			Step::Action(Some(Action::SetAudioDevices { input, output })) => {
				// Stop the current streams first, then open the new devices.
				drop(engine.take());
				engine = match audio::start(audio_state.playback.clone(), input.as_deref(), output.as_deref()) {
					Ok((engine, warnings)) => {
						for warning in warnings {
							send_notice(events, conn_id, "audio_unavailable", warning);
						}
						Some(engine)
					}
					Err(err) => {
						send_notice(events, conn_id, "audio_unavailable", format!("Audio is off: {err:#}"));
						None
					}
				};
			}
			Step::Action(Some(action)) => {
				if let Err(err) = apply(&mut con, &mut audio_state, action) {
					send_notice(events, conn_id, "action_failed", format!("{err:#}"));
				}
			}
		}
	}
}

/// Waits for the next microphone frame. Pends forever when there is no audio engine.
async fn next_frame(frames: Option<&mut mpsc::UnboundedReceiver<Vec<f32>>>) -> Option<Vec<f32>> {
	match frames {
		Some(frames) => frames.recv().await,
		None => std::future::pending().await,
	}
}

/// Waits for an asynchronous audio-device error; pends when audio is disabled.
async fn next_audio_error(errors: Option<&mut mpsc::UnboundedReceiver<String>>) -> Option<String> {
	match errors {
		Some(errors) => errors.recv().await,
		None => std::future::pending().await,
	}
}

/// What the connection loop woke up for.
enum Step {
	Book,
	Other,
	Message(InMessage),
	Audio(InAudioBuf),
	Frame(Option<Vec<f32>>),
	AudioError(Option<String>),
	Failed(String),
	Closed,
	TimedOut,
	SpeakTick,
	FetchTick,
	Action(Option<Action>),
	Download(FiletransferHandle, FileDownloadResult),
	Upload(FiletransferHandle, tsclientlib::FileUploadResult),
	TransferFailed(FiletransferHandle),
	StreamCommand(String, Vec<(String, String)>),
	CommandError(String),
}

static MESSAGE_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn next_message_id() -> String {
	let n = MESSAGE_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
	format!("{}-{n}", now_millis())
}

fn now_millis() -> i64 {
	std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_millis() as i64)
		.unwrap_or(0)
}

/// Applies one UI action to the live connection.
fn apply(con: &mut Connection, audio: &mut AudioState, action: Action) -> Result<()> {
	match action {
		Action::Join { channel_id, password } => {
			let state = con.get_state()?;
			let own = state.own_client;
			let me = state
				.clients
				.get(&own)
				.ok_or_else(|| anyhow!("own client is not known yet"))?;
			let pwd = password.filter(|p| !p.is_empty());
			let mut cmd = me.client_move(ChannelId(channel_id));
			if let Some(pwd) = pwd.as_deref() {
				cmd = cmd.set_password(pwd);
			}
			cmd.send(con)?;
		}
		Action::Chat { target, text } => {
			let state = con.get_state()?;
			let msg = match target {
				ChatTarget::Channel => state.send_message(MessageTarget::Channel, &text),
				ChatTarget::Server => state.send_message(MessageTarget::Server, &text),
				ChatTarget::Client { client_id } => {
					state.send_message(MessageTarget::Client(ClientId(client_id)), &text)
				}
			};
			msg.send(con)?;
		}
		Action::SetMuted { input_muted, output_muted } => {
			// Deafen also silences what we hear here, not only what the server sends us.
			if let Some(v) = output_muted {
				if let Ok(mut p) = audio.playback.lock() {
					p.muted = v;
				}
			}
			let state = con.get_state()?;
			let mut update = state.client_update();
			if let Some(v) = input_muted {
				update = update.set_input_muted(v);
			}
			if let Some(v) = output_muted {
				update = update.set_output_muted(v);
			}
			update.send(con)?;
		}
		Action::SetClientVolume { client_id, volume, muted } => {
			if let Ok(mut p) = audio.playback.lock() {
				let gain = crate::audio::ClientGain { volume: volume.clamp(0.0, 2.0), muted };
				p.gains.insert(client_id, gain);
			}
		}
		Action::SetAudioDevices { .. } => {}
		Action::Ptt { down } => audio.sender.set_ptt(down),
		Action::SetTransmit { mode } => audio.sender.set_mode(match mode {
			TransmitConfig::Ptt => TransmitMode::PushToTalk,
			TransmitConfig::Voice { threshold_db } => TransmitMode::VoiceActivation { threshold_db },
		}),
		Action::SetMicGain { gain } => audio.sender.set_gain(gain),
		Action::SetEchoCancel { on } => {
			audio.sender.set_echo_cancel(on.then(|| audio.echo_tap.clone()));
		}
		Action::PlaySound { data } => {
			let bytes = base64::engine::general_purpose::STANDARD
				.decode(data.as_bytes())
				.map_err(|e| anyhow::anyhow!("the sound is not valid base64: {e}"))?;
			let clip = crate::soundpad::decode_wav(&bytes)?;
			audio.sender.queue_pad(&clip);
		}
		Action::SetNoiseSuppression { on } => audio.sender.set_noise_suppression(on),
		Action::SetMicHighPass { on } => audio.sender.set_highpass(on),
		Action::SetNoiseAmount { amount } => audio.sender.set_noise_amount(amount),
		Action::SetSpeakerVolume { volume } => {
			if let Ok(mut p) = audio.playback.lock() {
				p.master = if volume.is_finite() { volume.clamp(0.0, 2.0) } else { 1.0 };
			}
		}
		Action::SetSpeakerLimiter { on } => {
			if let Ok(mut p) = audio.playback.lock() {
				p.limiter_on = on;
			}
		}
		Action::Poke { client_id, message } => {
			OutClientPokeRequestPart { client_id: ClientId(client_id), message: message.into() }.send(con)?;
		}
		Action::Kick { client_id, from_server, reason } => {
			let kind = if from_server { Reason::KickServer } else { Reason::KickChannel };
			OutClientKickPart {
				client_id: ClientId(client_id),
				reason: kind,
				reason_message: reason.filter(|r| !r.is_empty()).map(Into::into),
			}
			.send(con)?;
		}
		Action::Ban { client_id, seconds, reason } => {
			OutBanClientPart {
				client_id: ClientId(client_id),
				time: seconds.map(|s| time::Duration::seconds(s.min(i64::MAX as u64) as i64)),
				ban_reason: reason.filter(|r| !r.is_empty()).map(Into::into),
			}
			.send(con)?;
		}
		Action::MoveClient { client_id, channel_id } => {
			OutClientMovePart {
				client_id: ClientId(client_id),
				channel_id: ChannelId(channel_id),
				channel_password: None,
			}
			.send(con)?;
		}
		Action::CreateChannel { parent_id, name, topic, password } => {
			let name = name.trim().to_owned();
			if name.is_empty() || name.chars().count() > 40 {
				return Err(anyhow!("the channel name must be 1 to 40 characters"));
			}
			let topic = topic.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
			let password = password.filter(|p| !p.is_empty());
			OutChannelCreatePart {
				parent_id: parent_id.map(ChannelId),
				name: name.into(),
				topic: topic.map(Into::into),
				description: None,
				password: password.clone().map(Into::into),
				codec: None,
				codec_quality: None,
				max_clients: None,
				max_family_clients: None,
				order: None,
				has_password: password.as_ref().map(|_| true),
				is_unencrypted: None,
				delete_delay: None,
				is_max_clients_unlimited: None,
				is_max_family_clients_unlimited: None,
				inherits_max_family_clients: None,
				phonetic_name: None,
				is_permanent: None,
				is_semi_permanent: None,
				is_default: None,
			}
			.send(con)?;
		}
		Action::EditChannel { channel_id, name, topic, password } => {
			let state = con.get_state()?;
			let channel = state
				.channels
				.get(&ChannelId(channel_id))
				.ok_or_else(|| anyhow!("this channel is not known"))?;
			let mut part = channel.edit();
			if let Some(n) = name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
				if n.chars().count() > 40 {
					return Err(anyhow!("the channel name must be 1 to 40 characters"));
				}
				part = part.set_name(n);
			}
			if let Some(t) = topic.as_deref() {
				part = part.set_topic(t.trim());
			}
			if let Some(p) = password.as_deref() {
				let p = (!p.is_empty()).then_some(p);
				part = part.set_password(p);
			}
			part.send(con)?;
		}
		Action::DeleteChannel { channel_id } => {
			OutChannelDeletePart { channel_id: ChannelId(channel_id), force: false }.send(con)?;
		}
		Action::ListFiles { path } => {
			let path = path.unwrap_or_else(|| "/".to_owned());
			if !path.starts_with('/') || path.contains("..") || path.len() > 300 {
				return Err(anyhow!("the folder path is not valid"));
			}
			let channel = own_channel(con)?;
			OutFileListRequestPart {
				channel_id: channel,
				channel_password: "".into(),
				path: path.into(),
			}
			.send(con)?;
		}
		Action::RequestTalkPower { on, message } => {
			let state = con.get_state()?;
			let mut update = state.client_update();
			let text = message.as_deref().map(str::trim).filter(|m| !m.is_empty());
			update = update.set_talk_power_request(if on { Some(text.unwrap_or("")) } else { None });
			update.send(con)?;
		}
		Action::GrantTalkPower { client_id, granted } => {
			OutClientEditPart {
				client_id: ClientId(client_id),
				description: None,
				talk_power_granted: Some(granted),
			}
			.send(con)?;
		}
		Action::UsePrivilegeKey { token } => {
			let token = token.trim().to_owned();
			if token.is_empty() || token.len() > 200 {
				return Err(anyhow!("the token is not valid"));
			}
			OutPrivilegeKeyUsePart { token: token.into() }.send(con)?;
		}
		Action::SetAway { message } => {
			let state = con.get_state()?;
			let mut update = state.client_update();
			let text = message.as_deref().map(str::trim).filter(|m| !m.is_empty());
			update = update.set_away(text);
			update.send(con)?;
		}
		Action::Disconnect => {}
		// Handled in the connection loop, where the file transfer can be tracked.
		Action::SetAvatar { .. } => {}
		Action::SendFile { .. } | Action::FetchFile { .. } | Action::WhisperToggle { .. } | Action::WhisperClear => {}
		Action::StreamRequest { .. } => {}
	}
	Ok(())
}

/// Sends only the TS6 screen-share commands supported by the stream layer.
fn send_stream_request(
	con: &mut Connection,
	command: &str,
	arguments: &[(String, String)],
) -> Result<()> {
	const ALLOWED: &[&str] = &[
		"setupstream",
		"joinstreamrequest",
		"respondjoinstreamrequest",
		"streamsignaling",
		"stopstream",
		"requeststreaminfo",
	];
	if !ALLOWED.contains(&command) {
		return Err(anyhow!("unsupported stream command"));
	}
	let mut packet = OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, command);
	for (name, value) in arguments {
		if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
			return Err(anyhow!("invalid stream argument name"));
		}
		packet.write_arg(name, value);
	}
	if packet.0.content().len() > 9_000 {
		return Err(anyhow!("screen-share signalling message is too large"));
	}
	let _ = packet.send_with_result(con)?;
	Ok(())
}

/// Fills the avatar queue with everyone in the book who has no picture yet.
fn queue_avatars(
	con: &mut Connection,
	queue: &mut std::collections::VecDeque<(u16, String)>,
	tries: &mut HashMap<(u16, String), u8>,
	done: &Arc<Mutex<HashSet<u16>>>,
) {
	let have = done.lock().map(|d| d.clone()).unwrap_or_default();
	let queued: HashSet<(u16, String)> = queue.iter().cloned().collect();
	let wanted: Vec<(u16, String)> = match con.get_state() {
		Ok(state) => {
			let own = state.own_client;
			state
				.clients
				.iter()
				.filter(|(id, _)| **id != own && !have.contains(&id.0))
				.filter_map(|(id, c)| c.uid.as_ref().map(|uid| (id.0, uid.as_avatar())))
				.collect()
		}
		Err(_) => return,
	};
	for key in wanted {
		if queued.contains(&key) {
			continue;
		}
		if tries.get(&key).copied().unwrap_or(0) > 2 {
			continue;
		}
		queue.push_back(key);
	}
}

/// Asks the server for its full server group list, so the book gets the name, rank order
/// and icon id of every group. A refusal needs no message: the screen then has no ranks.
fn request_group_list(con: &mut Connection) -> Option<u16> {
	let packet = OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, "servergrouplist");
	packet.send_with_result(con).ok().map(|h| h.0)
}

/// Fills the queue with the picture of every visible group that has one.
fn queue_group_icons(
	con: &mut Connection,
	queue: &mut std::collections::VecDeque<u32>,
	tries: &mut HashMap<u32, u8>,
) {
	let queued: HashSet<u32> = queue.iter().copied().collect();
	let wanted: Vec<u32> = match con.get_state() {
		Ok(state) => state
			.server_groups
			.values()
			.filter(|g| crate::snapshot::is_normal_group(g) && g.icon.0 != 0)
			.map(|g| g.icon.0)
			.collect(),
		Err(_) => return,
	};
	for icon_id in wanted {
		if queued.contains(&icon_id) || tries.get(&icon_id).copied().unwrap_or(0) > 2 {
			continue;
		}
		queue.push_back(icon_id);
	}
}

/// Reads one downloaded group icon and sends it to the UI as a data URL.
async fn read_group_icon(
	events: mpsc::UnboundedSender<Event>,
	conn_id: String,
	icon_id: u32,
	result: FileDownloadResult,
) {
	let size = result.size as usize;
	if size == 0 || size > MAX_AVATAR_BYTES {
		return;
	}
	let mut stream = result.stream;
	let mut bytes = vec![0u8; size];
	match tokio::time::timeout(std::time::Duration::from_secs(20), stream.read_exact(&mut bytes)).await {
		Ok(Ok(_)) => {}
		_ => return,
	}
	let _ = events.send(Event::GroupIcon {
		conn_id,
		icon_id,
		data_url: data_url(&bytes),
	});
}

/// Reads one downloaded avatar and sends it to the UI as a data URL.
async fn read_avatar(
	events: mpsc::UnboundedSender<Event>,
	conn_id: String,
	client_id: u16,
	result: FileDownloadResult,
	done: Arc<Mutex<HashSet<u16>>>,
) {
	let size = result.size as usize;
	if size == 0 || size > MAX_AVATAR_BYTES {
		return;
	}
	let mut stream = result.stream;
	let mut bytes = vec![0u8; size];
	// A server that stops sending must not keep this task (and its connection) open forever.
	match tokio::time::timeout(std::time::Duration::from_secs(20), stream.read_exact(&mut bytes)).await {
		Ok(Ok(_)) => {}
		_ => return,
	}
	if let Ok(mut d) = done.lock() {
		d.insert(client_id);
	}
	let _ = events.send(Event::Avatar {
		conn_id,
		client_id,
		data_url: data_url(&bytes),
	});
}

/// The bytes as a `data:` URL, with the type taken from the file's first bytes.
fn data_url(bytes: &[u8]) -> String {
	let mime = if bytes.starts_with(b"\x89PNG") {
		"image/png"
	} else if bytes.starts_with(b"GIF8") {
		"image/gif"
	} else {
		"image/jpeg"
	};
	format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Decodes our avatar from the UI and starts the upload. The bytes are written later,
/// when the library reports that the transfer is ready.
/// The channel we are in, where channel files live.
fn own_channel(con: &Connection) -> Result<ChannelId> {
	let state = con.get_state().map_err(|_| anyhow!("not connected"))?;
	let channel = state
		.clients
		.get(&state.own_client)
		.map(|c| c.channel.0)
		.context("we are not in a channel")?;
	Ok(ChannelId(channel))
}

/// Keeps only a plain file name: no folders, no hidden or empty names, at most 100 characters.
fn safe_file_name(name: &str) -> Result<String> {
	let base = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
	let cleaned: String = base
		.chars()
		.map(|c| if c.is_alphanumeric() || " .-_()".contains(c) { c } else { '_' })
		.collect();
	let cleaned = cleaned.trim_start_matches('.').to_owned();
	if cleaned.is_empty() || cleaned.chars().count() > 100 {
		return Err(anyhow!("the file name is not valid"));
	}
	Ok(cleaned)
}

/// Starts uploading a file to the channel we are in. Returns the bytes to send once the
/// server accepts the transfer. An existing file with the same name is not overwritten.
fn send_file(con: &mut Connection, name: &str, data: &str) -> Result<(FiletransferHandle, Vec<u8>, String)> {
	let name = safe_file_name(name)?;
	let bytes = base64::engine::general_purpose::STANDARD
		.decode(data.trim())
		.context("the file is not valid base64")?;
	if bytes.is_empty() || bytes.len() > MAX_FILE_BYTES {
		return Err(anyhow!("the file must be between 1 byte and 20 MB"));
	}
	let channel = own_channel(con)?;
	let handle = con
		.upload_file(channel, &format!("/{name}"), None, bytes.len() as u64, false, false)
		.context("could not start the file upload")?;
	Ok((handle, bytes, name))
}

/// Starts downloading a file from the channel we are in.
fn fetch_file(con: &mut Connection, name: &str, folder: Option<&str>) -> Result<FiletransferHandle> {
	let name = safe_file_name(name)?;
	let folder = folder.unwrap_or("/");
	if !folder.starts_with('/') || folder.contains("..") || folder.len() > 300 {
		return Err(anyhow!("the folder path is not valid"));
	}
	let dir = if folder.ends_with('/') { folder.to_owned() } else { format!("{folder}/") };
	let channel = own_channel(con)?;
	con.download_file(channel, &format!("{dir}{name}"), None, None)
		.context("could not start the file download")
}

/// The Downloads folder of this user, or the home folder when there is none.
fn downloads_dir() -> std::path::PathBuf {
	let home = std::env::var_os("USERPROFILE")
		.or_else(|| std::env::var_os("HOME"))
		.map(std::path::PathBuf::from)
		.unwrap_or_else(|| std::path::PathBuf::from("."));
	let dir = home.join("Downloads");
	if dir.is_dir() { dir } else { home }
}

/// A path in `dir` for `name` that does not exist yet: "a.png", then "a (2).png", and so on.
fn free_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
	let first = dir.join(name);
	if !first.exists() {
		return first;
	}
	let (stem, ext) = match name.rsplit_once('.') {
		Some((s, e)) if !s.is_empty() => (s.to_owned(), format!(".{e}")),
		_ => (name.to_owned(), String::new()),
	};
	(2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap()
}

/// Reads a downloaded file and saves it to the Downloads folder, then tells the UI where.
async fn save_file(
	events: mpsc::UnboundedSender<Event>,
	conn_id: String,
	name: String,
	result: FileDownloadResult,
) {
	let size = result.size as usize;
	if size == 0 || size > MAX_FILE_BYTES {
		send_notice(&events, &conn_id, "file_failed", name);
		return;
	}
	let mut stream = result.stream;
	let mut bytes = vec![0u8; size];
	match tokio::time::timeout(std::time::Duration::from_secs(120), stream.read_exact(&mut bytes)).await {
		Ok(Ok(_)) => {}
		_ => {
			send_notice(&events, &conn_id, "file_failed", name);
			return;
		}
	}
	let path = free_path(&downloads_dir(), &name);
	match std::fs::write(&path, &bytes) {
		Ok(()) => send_notice(&events, &conn_id, "file_saved", path.display().to_string()),
		Err(err) => send_notice(&events, &conn_id, "file_failed", format!("{name}: {err}")),
	}
}

fn upload_avatar(con: &mut Connection, data: &str) -> Result<(FiletransferHandle, Vec<u8>)> {
	let bytes = base64::engine::general_purpose::STANDARD
		.decode(data.trim())
		.context("the avatar is not valid base64")?;
	if bytes.is_empty() || bytes.len() > MAX_AVATAR_BYTES {
		return Err(anyhow!("the avatar must be between 1 byte and 500 KB"));
	}
	let handle = con
		.upload_file(ChannelId(0), "/avatar", None, bytes.len() as u64, true, false)
		.context("could not start the avatar upload")?;
	Ok((handle, bytes))
}

fn friendly(err: &anyhow::Error) -> String {
	let msg = format!("{err:#}");
	let lower = msg.to_ascii_lowercase();
	if lower.contains("password") {
		"The server password is wrong, or the server needs one.".into()
	} else if lower.contains("timed out") || lower.contains("timeout") {
		"Timed out. The server may be offline or blocked by a firewall.".into()
	} else if lower.contains("resolve") || lower.contains("lookup") || lower.contains("not known") {
		"Address not found. Check the spelling of the server address.".into()
	} else {
		msg
	}
}

#[cfg(test)]
mod file_tests {
	use super::*;

	#[test]
	fn file_names_are_made_safe() {
		assert_eq!(safe_file_name("report.pdf").unwrap(), "report.pdf");
		assert_eq!(safe_file_name("C:\\Users\\me\\عکس.png").unwrap(), "عکس.png");
		assert_eq!(safe_file_name("../../etc/passwd").unwrap(), "passwd");
		assert_eq!(safe_file_name("a/b:c*d?.txt").unwrap(), "b_c_d_.txt");
		assert_eq!(safe_file_name(".hidden").unwrap(), "hidden");
		assert!(safe_file_name("").is_err());
		assert!(safe_file_name("..").is_err());
		assert!(safe_file_name(&"x".repeat(101)).is_err());
	}

	#[test]
	fn free_path_adds_a_number_when_taken() {
		let dir = std::env::temp_dir().join(format!("ava-free-{}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let first = free_path(&dir, "a.txt");
		assert_eq!(first, dir.join("a.txt"));
		std::fs::write(&first, b"x").unwrap();
		assert_eq!(free_path(&dir, "a.txt"), dir.join("a (2).txt"));
		std::fs::remove_dir_all(&dir).unwrap();
	}
}
