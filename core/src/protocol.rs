//! Wire types shared with the UI. They mirror `docs/protocol.md` and `app/src/types.ts`.
//! Keep these three in sync.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConnState {
	Connecting,
	Connected,
	Disconnected,
	Error,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
	pub id: u64,
	pub parent_id: u64,
	/// Position among siblings, 0 is first.
	pub order: u32,
	pub name: String,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub topic: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub max_clients: Option<u16>,
	pub password: bool,
	pub is_spacer: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Client {
	pub id: u16,
	pub channel_id: u64,
	pub nickname: String,
	pub input_muted: bool,
	pub output_muted: bool,
	pub away: bool,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub away_message: Option<String>,
	pub group_ids: Vec<u64>,
	pub is_self: bool,
	/// ServerQuery client (a bot by definition).
	pub is_query: bool,
	/// Stable identity of the person (the avatar name derived from their unique id). Empty if unknown.
	pub avatar_key: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Group {
	pub id: u64,
	pub name: String,
	/// Lower = more important. TeamSpeak's `sortid`.
	pub sort_id: i32,
	/// The server's icon for this group (0 = none). The picture comes as a `GroupIcon` event.
	pub icon_id: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
	pub name: String,
	pub welcome: String,
	pub version: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
	pub self_id: u16,
	pub server: ServerInfo,
	pub groups: Vec<Group>,
	pub channels: Vec<Channel>,
	pub clients: Vec<Client>,
}

/// One item in a channel's file area.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FileEntry {
	pub name: String,
	pub size: u64,
	pub is_file: bool,
	/// Unix time in seconds.
	pub modified: i64,
}

/// Messages from the core to the UI. Serialized as JSON with `type` and `connId`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Event {
	/// Our current whisper targets.
	WhisperTargets {
		conn_id: String,
		client_ids: Vec<u16>,
	},
	/// The files in one folder of our channel's file area (after a `ListFiles` action).
	FileList {
		conn_id: String,
		path: String,
		entries: Vec<FileEntry>,
	},
	Status {
		conn_id: String,
		state: ConnState,
		#[serde(skip_serializing_if = "Option::is_none")]
		message: Option<String>,
	},
	Snapshot {
		conn_id: String,
		#[serde(flatten)]
		snapshot: Snapshot,
	},
	Notice {
		conn_id: String,
		code: String,
		message: String,
	},
	/// Who is sending voice right now, by client id. Sent only when that set changes.
	Talking {
		conn_id: String,
		client_ids: Vec<u16>,
	},
	/// A server group icon, downloaded from the server, as a `data:` URL.
	GroupIcon {
		conn_id: String,
		icon_id: u32,
		data_url: String,
	},
	/// A client's avatar, downloaded from the server, as a `data:` URL.
	Avatar {
		conn_id: String,
		client_id: u16,
		data_url: String,
	},
	/// A chat message from the server. `channel_id` 0 means "server-wide or private".
	Message {
		conn_id: String,
		channel_id: u64,
		/// For a private message: the other person's client id. Absent for channel and server messages.
		#[serde(skip_serializing_if = "Option::is_none")]
		pm_with: Option<u16>,
		message: ChatMessage,
	},
	/// A TeamSpeak 6 stream-signalling event, passed through with decoded fields.
	StreamCommand {
		conn_id: String,
		command: String,
		arguments: Vec<(String, String)>,
	},
}

/// A chat message as the UI shows it (`ChatMessage` in `app/src/types.ts`).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
	pub id: String,
	pub from: ChatFrom,
	pub text: String,
	/// Milliseconds since the Unix epoch.
	pub ts: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatFrom {
	pub id: u16,
	pub nickname: String,
}

/// Requests from the UI to the core. Same shapes as the bridge's JSON messages.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
	Connect {
		conn_id: String,
		address: String,
		port: u16,
		nickname: String,
		#[serde(default)]
		password: Option<String>,
	},
	Disconnect {
		conn_id: String,
	},
}

impl Command {
	pub fn conn_id(&self) -> &str {
		match self {
			Command::Connect { conn_id, .. } | Command::Disconnect { conn_id } => conn_id,
		}
	}
}

/// Where a chat message goes.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ChatTarget {
	/// The channel we are in right now.
	Channel,
	/// The whole server.
	Server,
	/// A private message to one client (TeamSpeak client id).
	Client { client_id: u16 },
}

/// Things the UI asks a running session to do.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Action {
	Join {
		channel_id: u64,
		#[serde(default)]
		password: Option<String>,
	},
	Chat {
		target: ChatTarget,
		text: String,
	},
	/// Sends a poke (a popup message) to one client.
	Poke {
		client_id: u16,
		message: String,
	},
	/// Kicks a client out of the channel (`from_server` false) or off the server (true).
	Kick {
		client_id: u16,
		#[serde(default)]
		from_server: bool,
		#[serde(default)]
		reason: Option<String>,
	},
	/// Bans a client. `seconds: None` means forever.
	Ban {
		client_id: u16,
		#[serde(default)]
		seconds: Option<u64>,
		#[serde(default)]
		reason: Option<String>,
	},
	/// Moves a client to another channel.
	MoveClient {
		client_id: u16,
		channel_id: u64,
	},
	/// Sets our own away state. `None` clears it.
	SetAway {
		#[serde(default)]
		message: Option<String>,
	},
	/// Asks for talk power in a moderated channel (`on: true`), or cancels the request.
	RequestTalkPower {
		on: bool,
		#[serde(default)]
		message: Option<String>,
	},
	/// Moderator: gives (`granted: true`) or takes back talk power from a client.
	GrantTalkPower {
		client_id: u16,
		granted: bool,
	},
	/// Uses a privilege key (token) to get the rights it gives.
	UsePrivilegeKey {
		token: String,
	},
	/// Creates a channel under `parent_id` (the top level when `None`). Needs admin rights on the server.
	CreateChannel {
		#[serde(default)]
		parent_id: Option<u64>,
		name: String,
		#[serde(default)]
		topic: Option<String>,
		#[serde(default)]
		password: Option<String>,
	},
	/// Changes a channel's name, topic or password. A field left out stays as it is.
	/// An empty password removes it.
	EditChannel {
		channel_id: u64,
		#[serde(default)]
		name: Option<String>,
		#[serde(default)]
		topic: Option<String>,
		#[serde(default)]
		password: Option<String>,
	},
	/// Deletes an empty channel. The server refuses when people are inside.
	DeleteChannel {
		channel_id: u64,
	},
	/// `None` means "leave as it is".
	SetMuted {
		#[serde(default)]
		input_muted: Option<bool>,
		#[serde(default)]
		output_muted: Option<bool>,
	},
	/// Push-to-talk key pressed (`down: true`) or released.
	Ptt {
		down: bool,
	},
	/// Change how the microphone decides when to send.
	SetTransmit {
		mode: TransmitConfig,
	},
	/// Microphone gain as a multiplier: 1.0 is unchanged; the core clamps it to 0..=4.
	SetMicGain {
		gain: f32,
	},
	/// Echo cancellation (removes our speakers' sound from the microphone) on or off.
	SetEchoCancel {
		on: bool,
	},
	/// Noise suppression on or off.
	SetNoiseSuppression {
		on: bool,
	},
	/// Low-frequency filter on the microphone (removes rumble) on or off.
	SetMicHighPass {
		on: bool,
	},
	/// How strongly noise suppression applies: 0.0 (off) to 1.0 (full).
	SetNoiseAmount {
		amount: f32,
	},
	/// Master speaker volume as a multiplier: 1.0 is normal, up to 2.0.
	SetSpeakerVolume {
		volume: f32,
	},
	/// Soft limiter on the speakers on or off.
	SetSpeakerLimiter {
		on: bool,
	},
	/// Upload our own avatar to the server. `data` is base64 of a small image file.
	SetAvatar {
		data: String,
	},
	/// Send a file to the file area of the channel we are in. `data` is base64.
	SendFile {
		name: String,
		data: String,
	},
	/// Play a sound-pad clip (a WAV file, base64) to the channel we are in.
	PlaySound {
		data: String,
	},
	/// Adds or removes a client from our whisper targets (voice that only they hear).
	WhisperToggle {
		client_id: u16,
	},
	/// Stops whispering.
	WhisperClear,
	/// Ask for the list of files in one folder of the channel we are in (default `/`).
	ListFiles {
		#[serde(default)]
		path: Option<String>,
	},
	/// Download a file from the file area of the channel we are in, into the Downloads folder.
	FetchFile {
		name: String,
		/// Folder inside the file area (default `/`).
		#[serde(default)]
		path: Option<String>,
	},
	/// Send one allowlisted TeamSpeak 6 stream-signalling command.
	StreamRequest {
		command: String,
		arguments: Vec<(String, String)>,
	},
	/// Set how loud one speaker is for us, or mute them for us only (nobody else notices).
	SetClientVolume {
		client_id: u16,
		volume: f32,
		#[serde(default)]
		muted: bool,
	},
	/// Choose the microphone and speaker by name. `None` means the system default.
	SetAudioDevices {
		#[serde(default)]
		input: Option<String>,
		#[serde(default)]
		output: Option<String>,
	},
	Disconnect,
}

/// Transmit mode as the UI sends it.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum TransmitConfig {
	Ptt,
	Voice { threshold_db: f32 },
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn status_event_uses_camel_case_fields() {
		let ev = Event::Status {
			conn_id: "a".into(),
			state: ConnState::Connected,
			message: None,
		};
		let json = serde_json::to_value(&ev).unwrap();
		assert_eq!(json["type"], "status");
		assert_eq!(json["connId"], "a");
		assert_eq!(json["state"], "connected");
		assert!(json.get("message").is_none());
	}

	#[test]
	fn snapshot_event_is_flat_like_the_ui_expects() {
		let ev = Event::Snapshot {
			conn_id: "a".into(),
			snapshot: Snapshot {
				self_id: 3,
				server: ServerInfo { name: "s".into(), welcome: String::new(), version: String::new() },
				groups: vec![],
				channels: vec![],
				clients: vec![],
			},
		};
		let json = serde_json::to_value(&ev).unwrap();
		assert_eq!(json["type"], "snapshot");
		assert_eq!(json["connId"], "a");
		assert_eq!(json["selfId"], 3);
		assert_eq!(json["server"]["name"], "s");
		assert!(json["channels"].is_array());
	}

	#[test]
	fn message_event_matches_the_ui_shape() {
		let ev = Event::Message {
			conn_id: "a".into(),
			channel_id: 9,
			pm_with: None,
			message: ChatMessage {
				id: "1".into(),
				from: ChatFrom { id: 2, nickname: "Ali".into() },
				text: "hi".into(),
				ts: 1000,
			},
		};
		let json = serde_json::to_value(&ev).unwrap();
		assert_eq!(json["type"], "message");
		assert_eq!(json["connId"], "a");
		assert_eq!(json["channelId"], 9);
		assert_eq!(json["message"]["from"]["nickname"], "Ali");
		assert_eq!(json["message"]["ts"], 1000);
	}

	#[test]
	fn ui_actions_parse() {
		let join: Action = serde_json::from_str(r#"{"type":"join","channelId":12}"#).unwrap();
		assert!(matches!(join, Action::Join { channel_id: 12, password: None }));

		let mute: Action =
			serde_json::from_str(r#"{"type":"setMuted","inputMuted":true,"outputMuted":null}"#).unwrap();
		assert!(matches!(mute, Action::SetMuted { input_muted: Some(true), output_muted: None }));

		let chat: Action =
			serde_json::from_str(r#"{"type":"chat","target":{"kind":"channel"},"text":"hi"}"#).unwrap();
		assert!(matches!(chat, Action::Chat { target: ChatTarget::Channel, .. }));

		let ptt: Action = serde_json::from_str(r#"{"type":"ptt","down":true}"#).unwrap();
		assert!(matches!(ptt, Action::Ptt { down: true }));

		let mode: Action =
			serde_json::from_str(r#"{"type":"setTransmit","mode":{"kind":"voice","thresholdDb":-40.0}}"#)
				.unwrap();
		assert!(matches!(mode, Action::SetTransmit { mode: TransmitConfig::Voice { .. } }));
		let gain: Action = serde_json::from_str(r#"{"type":"setMicGain","gain":1.5}"#).unwrap();
		assert!(matches!(gain, Action::SetMicGain { gain } if (gain - 1.5).abs() < 1e-6));
		let ns: Action = serde_json::from_str(r#"{"type":"setNoiseSuppression","on":true}"#).unwrap();
		assert!(matches!(ns, Action::SetNoiseSuppression { on: true }));
		let hp: Action = serde_json::from_str(r#"{"type":"setMicHighPass","on":false}"#).unwrap();
		assert!(matches!(hp, Action::SetMicHighPass { on: false }));
		let na: Action = serde_json::from_str(r#"{"type":"setNoiseAmount","amount":0.5}"#).unwrap();
		assert!(matches!(na, Action::SetNoiseAmount { amount } if (amount - 0.5).abs() < 1e-6));
		let sv: Action = serde_json::from_str(r#"{"type":"setSpeakerVolume","volume":1.5}"#).unwrap();
		assert!(matches!(sv, Action::SetSpeakerVolume { volume } if (volume - 1.5).abs() < 1e-6));
		let sl: Action = serde_json::from_str(r#"{"type":"setSpeakerLimiter","on":false}"#).unwrap();
		assert!(matches!(sl, Action::SetSpeakerLimiter { on: false }));

		let devs: Action =
			serde_json::from_str(r#"{"type":"setAudioDevices","input":"Mic","output":null}"#).unwrap();
		assert!(matches!(devs, Action::SetAudioDevices { input: Some(_), output: None }));
	}
}
