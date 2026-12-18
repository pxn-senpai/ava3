//! Voice audio: microphone capture, Opus encoding, the transmit gate (push-to-talk or
//! voice activation), decoding incoming voice, and playback.
//!
//! Device I/O (cpal) lives on its own thread, because cpal streams are not always `Send`.
//! The rest of the code only sees channels and a shared `Playback` object.

use std::sync::{mpsc as std_mpsc, Arc, Mutex};

use anyhow::{anyhow, Result};
use audiopus::coder::Encoder as OpusEncoder;
use audiopus::{Application, Bitrate, Channels, SampleRate};
use tokio::sync::mpsc;
use nnnoiseless::DenoiseState;
use tsclientlib::audio::AudioHandler;
use tsproto_packets::packets::InAudioBuf;
use tsproto_packets::packets::{AudioData, CodecType, OutAudio, OutPacket};

/// TeamSpeak voice is 48 kHz. We do not resample yet, so devices must support 48 kHz.
pub const SAMPLE_RATE: u32 = 48_000;
/// 20 ms of mono audio at 48 kHz. Opus is happiest with this frame size.
pub const FRAME_SAMPLES: usize = 960;
/// How many silent frames to keep sending after speech stops (about 200 ms).
const HANGOVER_FRAMES: u32 = 10;
/// Upper bound for one encoded Opus frame.
const MAX_OPUS_BYTES: usize = 1275;

/// How the microphone decides when to send.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TransmitMode {
	/// Send only while the push-to-talk key is held.
	PushToTalk,
	/// Send when the input level is above `threshold_db` (dBFS, usually around -40).
	VoiceActivation { threshold_db: f32 },
}

/// Opus encoder for mono 48 kHz voice.
pub struct Encoder {
	inner: OpusEncoder,
}

impl Encoder {
	pub fn new() -> Result<Self> {
		let mut inner = OpusEncoder::new(SampleRate::Hz48000, Channels::Mono, Application::Voip)
			.map_err(|e| anyhow!("could not start the Opus encoder: {e}"))?;
		// Clear speech at a modest bitrate, and tuned for networks that lose some packets.
		inner
			.set_bitrate(Bitrate::BitsPerSecond(64_000))
			.map_err(|e| anyhow!("could not set the Opus bitrate: {e}"))?;
		inner
			.set_complexity(10)
			.map_err(|e| anyhow!("could not set the Opus complexity: {e}"))?;
		// Forward error correction: each packet carries a copy of the previous frame, so a lost
		// packet can be rebuilt. Without this switch the loss setting below does nothing.
		inner
			.set_inband_fec(true)
			.map_err(|e| anyhow!("could not turn on Opus error correction: {e}"))?;
		inner
			.set_packet_loss_perc(10)
			.map_err(|e| anyhow!("could not set the Opus loss tolerance: {e}"))?;
		Ok(Self { inner })
	}

	/// Encodes one frame of `FRAME_SAMPLES` samples. Returns the encoded bytes.
	pub fn encode(&mut self, pcm: &[f32], out: &mut [u8]) -> Result<usize> {
		self.inner
			.encode_float(pcm, out)
			.map_err(|e| anyhow!("Opus encode failed: {e}"))
	}
}

/// Level of one frame in dBFS (0 is full scale, silence is very negative).
pub fn level_db(frame: &[f32]) -> f32 {
	let mean = frame.iter().map(|s| s * s).sum::<f32>() / frame.len().max(1) as f32;
	10.0 * mean.max(1e-12).log10()
}

/// Largest microphone gain the user can pick (×4, about +12 dB).
pub const MIC_GAIN_MAX: f32 = 4.0;

/// Above this level a signal is gently compressed instead of hard-clipped, so loud peaks
/// sound less harsh. Quiet audio (below the knee) passes through unchanged.
const LIMIT_KNEE: f32 = 0.8;

/// Soft limiter: linear up to `LIMIT_KNEE`, then a smooth curve that never reaches 1.0.
pub fn soft_limit(x: f32) -> f32 {
	let a = x.abs();
	if a <= LIMIT_KNEE {
		return x;
	}
	let over = (a - LIMIT_KNEE) / (1.0 - LIMIT_KNEE);
	// `min` keeps the output strictly below full scale even for huge inputs (tanh saturates to 1.0).
	let y = (LIMIT_KNEE + (1.0 - LIMIT_KNEE) * over.tanh()).min(0.9999);
	y.copysign(x)
}

/// Level above which the speaker output is smoothly rounded instead of cut flat.
const GUARD_KNEE: f32 = 0.95;

/// Peak guard for the speaker output. Normal voices pass through unchanged; only the
/// last 5% of full scale is rounded off. This is what stops several voices mixed together
/// from turning into harsh flat-topped distortion.
pub fn peak_guard(x: f32) -> f32 {
	let a = x.abs();
	if a <= GUARD_KNEE {
		return x;
	}
	let over = (a - GUARD_KNEE) / (1.0 - GUARD_KNEE);
	let y = (GUARD_KNEE + (1.0 - GUARD_KNEE) * over.tanh()).min(0.9999);
	y.copysign(x)
}

/// Multiplies every sample by `gain` and keeps the result in the valid range (-1..1),
/// so a loud microphone cannot wrap around or distort the encoder.
pub fn apply_gain(frame: &mut [f32], gain: f32) {
	// Hard clip to full scale, as before: the soft limiter bent every peak above 80%, even at 100% gain.
	for s in frame.iter_mut() {
		*s = (*s * gain).clamp(-1.0, 1.0);
	}
}

/// Runs noise suppression over `frame` in place. The frame is split into the chunks the
/// denoiser needs; a frame whose length is not a multiple of that size is left unchanged
/// for the leftover samples. The denoiser works on 16-bit scale numbers, so samples are
/// scaled up before and down after.
pub fn denoise_frame(denoiser: &mut DenoiseState<'static>, frame: &mut [f32]) {
	const SCALE: f32 = 32768.0;
	let mut input = [0.0f32; nnnoiseless::FRAME_SIZE];
	let mut output = [0.0f32; nnnoiseless::FRAME_SIZE];
	for chunk in frame.chunks_exact_mut(nnnoiseless::FRAME_SIZE) {
		for (dst, src) in input.iter_mut().zip(chunk.iter()) {
			*dst = src * SCALE;
		}
		denoiser.process_frame(&mut output, &input);
		for (dst, src) in chunk.iter_mut().zip(output.iter()) {
			*dst = src / SCALE;
		}
	}
}

/// Decides, frame by frame, whether the microphone audio should be sent.
pub struct Gate {
	mode: TransmitMode,
	ptt_down: bool,
	hangover: u32,
}

impl Gate {
	pub fn new(mode: TransmitMode) -> Self {
		Self {
			mode,
			ptt_down: false,
			hangover: 0,
		}
	}

	pub fn set_mode(&mut self, mode: TransmitMode) {
		self.mode = mode;
		self.hangover = 0;
	}

	pub fn set_ptt(&mut self, down: bool) {
		self.ptt_down = down;
	}

	/// True if this frame should be sent.
	pub fn allow(&mut self, frame: &[f32]) -> bool {
		match self.mode {
			TransmitMode::PushToTalk => self.ptt_down,
			TransmitMode::VoiceActivation { threshold_db } => {
				if level_db(frame) >= threshold_db {
					self.hangover = HANGOVER_FRAMES;
					true
				} else if self.hangover > 0 {
					self.hangover -= 1;
					true
				} else {
					false
				}
			}
		}
	}
}

/// First-order high-pass filter. Removes rumble, desk knocks and DC offset from the
/// microphone, so the voice codec spends its bits on speech. It keeps its state between
/// frames, so the sound stays continuous.
pub struct HighPass {
	a: f32,
	prev_x: f32,
	prev_y: f32,
}

impl HighPass {
	/// `cutoff_hz` is the frequency below which sound is reduced (here 80 Hz).
	pub fn new(sample_rate: f32, cutoff_hz: f32) -> Self {
		let rc = 1.0 / (2.0 * std::f32::consts::PI * cutoff_hz);
		let dt = 1.0 / sample_rate;
		Self { a: rc / (rc + dt), prev_x: 0.0, prev_y: 0.0 }
	}

	/// Filters `frame` in place.
	pub fn apply(&mut self, frame: &mut [f32]) {
		for x in frame.iter_mut() {
			let y = self.a * (self.prev_y + *x - self.prev_x);
			self.prev_x = *x;
			self.prev_y = y;
			*x = y;
		}
	}
}

/// Turns microphone frames into TeamSpeak voice packets.
pub struct Sender {
	encoder: Encoder,
	gate: Gate,
	highpass: HighPass,
	/// Microphone gain: 1.0 leaves the level unchanged.
	gain: f32,
	/// Noise suppression state, present only while the option is on.
	denoiser: Option<Box<DenoiseState<'static>>>,
	/// Whether the low-frequency filter (removes rumble and handling noise) is applied.
	highpass_on: bool,
	/// Echo canceller, present only while the option is on.
	echo: Option<crate::echo::EchoCancel>,
	/// How much of the denoised signal is used: 0.0 keeps the raw voice, 1.0 is fully denoised.
	noise_amount: f32,
	packet_id: u16,
	buf: Vec<u8>,
	/// Sound-pad audio waiting to be sent (48 kHz mono). While it has samples, the microphone is ignored.
	pad: std::collections::VecDeque<f32>,
	/// Clients that hear our voice only (whisper). Empty means normal voice to the channel.
	whisper_to: Vec<u16>,
	/// True while voice packets are going out. When it ends, one empty packet tells the server
	/// (and the other users) that we stopped talking.
	sending: bool,
}

impl Sender {
	pub fn new(mode: TransmitMode) -> Result<Self> {
		Ok(Self {
			encoder: Encoder::new()?,
			gate: Gate::new(mode),
			highpass: HighPass::new(SAMPLE_RATE as f32, 80.0),
			gain: 1.0,
			pad: std::collections::VecDeque::new(),
			whisper_to: Vec::new(),
			denoiser: None,
			highpass_on: true,
			echo: None,
			noise_amount: 1.0,
			packet_id: 0,
			buf: vec![0; MAX_OPUS_BYTES],
			sending: false,
		})
	}

	pub fn set_mode(&mut self, mode: TransmitMode) {
		self.gate.set_mode(mode);
	}

	pub fn set_ptt(&mut self, down: bool) {
		self.gate.set_ptt(down);
	}

	/// Sets the microphone gain. Values outside 0..=MIC_GAIN_MAX are clamped; NaN resets to 1.0.
	pub fn set_gain(&mut self, gain: f32) {
		self.gain = if gain.is_finite() { gain.clamp(0.0, MIC_GAIN_MAX) } else { 1.0 };
	}

	/// Turns noise suppression on or off. Turning it on starts with a fresh denoiser.
	pub fn set_noise_suppression(&mut self, on: bool) {
		self.denoiser = if on { Some(DenoiseState::new()) } else { None };
	}

	/// Turns echo cancellation on or off. `tap` is the playback side's record of what is
	/// played; pass `None` to turn it off. Turning it on starts with a fresh canceller.
	pub fn set_echo_cancel(&mut self, tap: Option<crate::echo::RenderTap>) {
		self.echo = tap.map(crate::echo::EchoCancel::new);
	}

	/// Turns the low-frequency filter on or off.
	pub fn set_highpass(&mut self, on: bool) {
		self.highpass_on = on;
	}

	/// Sets how strongly noise suppression is applied (0..=1). NaN resets to full strength.
	pub fn set_noise_amount(&mut self, amount: f32) {
		self.noise_amount = if amount.is_finite() { amount.clamp(0.0, 1.0) } else { 1.0 };
	}

	/// Returns a voice packet to send, or `None` when the frame is muted or gated out.
	/// Queues a sound-pad clip (48 kHz mono) to be sent after whatever is already queued.
	pub fn queue_pad(&mut self, samples: &[f32]) {
		self.pad.extend(samples.iter().map(|s| s.clamp(-1.0, 1.0)));
	}

	/// Sets who hears our voice only (up to 10 clients). Empty turns whisper off.
	pub fn set_whisper_targets(&mut self, ids: Vec<u16>) {
		self.whisper_to = ids;
	}

	/// The clients we are whispering to right now.
	pub fn whisper_targets(&self) -> &[u16] {
		&self.whisper_to
	}

	/// A voice packet for the channel, or for the whisper targets when whisper is on.
	fn voice_packet(&self, id: u16, data: &[u8]) -> OutPacket {
		if self.whisper_to.is_empty() {
			OutAudio::new(&AudioData::C2S { id, codec: CodecType::OpusVoice, data })
		} else {
			OutAudio::new(&AudioData::C2SWhisper {
				id,
				codec: CodecType::OpusVoice,
				channels: Vec::new(),
				clients: self.whisper_to.clone(),
				data,
			})
		}
	}

	/// Samples of sound-pad audio still waiting to go out.
	pub fn pad_remaining(&self) -> usize {
		self.pad.len()
	}

	pub fn process(&mut self, frame: &[f32], input_muted: bool) -> Result<Option<OutPacket>> {
		// A sound-pad clip goes out in place of the microphone, whatever the gate says.
		if !self.pad.is_empty() {
			let mut clip = vec![0.0f32; FRAME_SAMPLES];
			for s in clip.iter_mut() {
				match self.pad.pop_front() {
					Some(v) => *s = v,
					None => break,
				}
			}
			let n = self.encoder.encode(&clip, &mut self.buf)?;
			self.sending = true;
			let id = self.packet_id;
			self.packet_id = self.packet_id.wrapping_add(1);
			return Ok(Some(OutAudio::new(&AudioData::C2S {
				id,
				codec: CodecType::OpusVoice,
				data: &self.buf[..n],
			})));
		}
		// The filter runs on every frame, so its state stays correct while the gate is closed.
		let mut filtered = frame.to_vec();
		if self.highpass_on {
			self.highpass.apply(&mut filtered);
		} else {
			// Keep the filter's memory in step, so turning it back on does not click.
			let mut ignored = filtered.clone();
			self.highpass.apply(&mut ignored);
		}
		// Echo cancellation runs before the gain, so the reference level matches the speaker.
		if let Some(echo) = self.echo.as_mut() {
			echo.process(&mut filtered);
		}
		apply_gain(&mut filtered, self.gain);
		if let Some(denoiser) = self.denoiser.as_mut() {
			let dry = filtered.clone();
			denoise_frame(denoiser, &mut filtered);
			let wet = self.noise_amount;
			if wet < 1.0 {
				for (out, raw) in filtered.iter_mut().zip(dry.iter()) {
					*out = raw * (1.0 - wet) + *out * wet;
				}
			}
		}
		if input_muted || !self.gate.allow(&filtered) {
			if !self.sending {
				return Ok(None);
			}
			// Talking just ended: an empty voice packet is the protocol's "end of speech" mark.
			self.sending = false;
			let id = self.packet_id;
			self.packet_id = self.packet_id.wrapping_add(1);
			return Ok(Some(self.voice_packet(id, &[])));
		}
		let n = self.encoder.encode(&filtered, &mut self.buf)?;
		self.sending = true;
		let id = self.packet_id;
		self.packet_id = self.packet_id.wrapping_add(1);
		Ok(Some(self.voice_packet(id, &self.buf[..n])))
	}
}

/// Where the connection sends incoming voice packets. Sending never blocks the
/// connection, and the speaker decodes them in its own thread.
pub type PacketSink = std::sync::mpsc::Sender<InAudioBuf>;

/// Decodes and mixes the voices we receive. Only the speaker thread touches it, so the
/// connection task never waits for the audio thread (and the other way round).
pub struct Playback {
	handler: AudioHandler<u16>,
	inbox: std::sync::mpsc::Receiver<InAudioBuf>,
	/// When true we are deafened: nothing is played.
	pub muted: bool,
	/// Our own volume and mute for single speakers, by client id. Only this computer hears it.
	pub gains: std::collections::HashMap<u16, ClientGain>,
	/// Master speaker volume: 1.0 is normal, up to 2.0.
	pub master: f32,
	/// Soft limiter on the output (on). When off, peaks are only hard-clipped at full scale.
	pub limiter_on: bool,
	/// What is played, for the echo canceller to remove from the microphone.
	pub tap: crate::echo::RenderTap,
}

/// How loud one speaker is for us: `volume` 1.0 is normal, 2.0 is double. `muted` silences them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClientGain {
	pub volume: f32,
	pub muted: bool,
}

impl Default for ClientGain {
	fn default() -> Self {
		Self { volume: 1.0, muted: false }
	}
}

impl Playback {
	/// Returns the playback object for the speaker, and the sink the connection pushes into.
	pub fn new() -> (Self, PacketSink) {
		let (tx, rx) = std::sync::mpsc::channel();
		let playback = Self {
			handler: AudioHandler::new(slog::Logger::root(slog::Discard, slog::o!())),
			inbox: rx,
			muted: false,
			gains: std::collections::HashMap::new(),
			master: 1.0,
			// Off by default: the peak guard only touches the very top of the range.
			limiter_on: false,
			tap: crate::echo::RenderTap::new(),
		};
		(playback, tx)
	}

	/// Decodes the packets queued so far, then fills `out` (interleaved stereo, 48 kHz).
	/// Silence when deafened.
	pub fn fill(&mut self, out: &mut [f32]) {
		while let Ok(packet) = self.inbox.try_recv() {
			let from = match packet.data().data() {
				AudioData::S2C { from, .. } | AudioData::S2CWhisper { from, .. } => *from,
				_ => continue,
			};
			let _ = self.handler.handle_packet(from, packet);
		}
		// Apply each speaker's own volume (queues are created on their first packet).
		for (id, queue) in self.handler.get_mut_queues().iter_mut() {
			let gain = self.gains.get(id).copied().unwrap_or_default();
			queue.volume = if gain.muted { 0.0 } else { gain.volume };
		}
		out.iter_mut().for_each(|s| *s = 0.0);
		if !self.muted {
			self.handler.fill_buffer(out);
			let limit = |x: f32| if self.limiter_on { soft_limit(x) } else { peak_guard(x) };
			for s in out.iter_mut() {
				*s = limit(*s * self.master);
			}
		}
		// Record the output (silence when deafened) as the echo reference.
		self.tap.push_stereo(out);
	}
}

/// Buffer underruns and overruns happen when the sound card is briefly late.
/// They are not shown to the user; the stream keeps running.
fn is_transient_glitch(err: &impl std::fmt::Display) -> bool {
	let text = err.to_string().to_lowercase();
	text.contains("underrun") || text.contains("overrun")
}

/// Running microphone and speaker streams. Dropping it stops them.
pub struct Engine {
	/// Mono microphone frames of `FRAME_SAMPLES` samples each.
	pub frames: mpsc::UnboundedReceiver<Vec<f32>>,
	/// Device stream errors that should be shown to the user.
	pub errors: mpsc::UnboundedReceiver<String>,
	_stop: std_mpsc::Sender<()>,
}

/// Names of the audio devices on this computer, for the settings screen.
#[derive(Debug, Clone, serde::Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevices {
	pub inputs: Vec<String>,
	pub outputs: Vec<String>,
}

/// Lists the microphones and speakers the system reports.
pub fn list_devices() -> AudioDevices {
	use cpal::traits::{DeviceTrait, HostTrait};

	let host = cpal::default_host();
	let names = |devices: Result<Vec<cpal::Device>, cpal::Error>| -> Vec<String> {
		devices
			.map(|list| {
				list.iter()
					.filter_map(|d| d.description().ok().map(|x| x.name().to_owned()))
					.collect()
			})
			.unwrap_or_default()
	};
	AudioDevices {
		inputs: names(host.input_devices().map(|it| it.collect())),
		outputs: names(host.output_devices().map(|it| it.collect())),
	}
}

/// Starts the microphone and speaker. `None` means the system default device.
/// Errors if a device is missing or unusable.
pub fn start(
	playback: Arc<Mutex<Playback>>,
	input: Option<&str>,
	output: Option<&str>,
) -> Result<(Engine, Vec<String>)> {
	let (frame_tx, frame_rx) = mpsc::unbounded_channel();
	let (error_tx, error_rx) = mpsc::unbounded_channel();
	let (stop_tx, stop_rx) = std_mpsc::channel::<()>();
	let (ready_tx, ready_rx) = std_mpsc::channel::<Result<Vec<String>, String>>();

	let input = input.map(str::to_owned);
	let output = output.map(str::to_owned);
	std::thread::spawn(move || {
		let keep_frames_alive = frame_tx.clone();
		let keep_errors_alive = error_tx.clone();
		match open_devices(frame_tx, error_tx.clone(), playback, input.as_deref(), output.as_deref()) {
			Ok((input_stream, output_stream, warnings)) => {
				let _ = ready_tx.send(Ok(warnings));
				// Keep the streams alive until the engine is dropped.
				let _streams = (input_stream, output_stream);
				let _keep_frames_alive = keep_frames_alive;
				let _keep_errors_alive = keep_errors_alive;
				let _ = stop_rx.recv();
			}
			Err(e) => {
				let _ = ready_tx.send(Err(format!("{e:#}")));
			}
		}
	});

	match ready_rx.recv() {
		Ok(Ok(warnings)) => Ok((
			Engine {
				frames: frame_rx,
				errors: error_rx,
				_stop: stop_tx,
			},
			warnings,
		)),
		Ok(Err(msg)) => Err(anyhow!(msg)),
		Err(_) => Err(anyhow!("the audio thread stopped unexpectedly")),
	}
}

/// The first device whose name matches `name`.
fn find_device(devices: Vec<cpal::Device>, name: &str) -> Option<cpal::Device> {
	use cpal::traits::DeviceTrait;

	devices
		.into_iter()
		.find(|d| d.description().map(|x| x.name() == name).unwrap_or(false))
}

fn build_input_stream<T>(
	device: &cpal::Device,
	config: cpal::StreamConfig,
	frame_tx: mpsc::UnboundedSender<Vec<f32>>,
	error_tx: mpsc::UnboundedSender<String>,
	channels: usize,
	rate: u32,
) -> Result<cpal::Stream>
where
	T: cpal::SizedSample + Copy + Send + 'static,
	f32: cpal::FromSample<T>,
{
	use cpal::traits::DeviceTrait;

	let mut to_48k = Resampler::new(rate, SAMPLE_RATE);
	let mut pending: Vec<f32> = Vec::with_capacity(FRAME_SAMPLES * 2);
	let mut mono: Vec<f32> = Vec::new();
	let mut converted: Vec<f32> = Vec::new();
	device
		.build_input_stream(
			config,
			move |data: &[T], _: &cpal::InputCallbackInfo| {
				mono.clear();
				for chunk in data.chunks(channels.max(1)) {
					let sum = chunk
						.iter()
						.map(|sample| <f32 as cpal::FromSample<T>>::from_sample_(*sample))
						.sum::<f32>();
					mono.push(sum / chunk.len() as f32);
				}
				converted.clear();
				to_48k.process(&mono, &mut converted);
				pending.extend_from_slice(&converted);
				while pending.len() >= FRAME_SAMPLES {
					let frame: Vec<f32> = pending.drain(..FRAME_SAMPLES).collect();
					let _ = frame_tx.send(frame);
				}
			},
			move |err| {
				// A short underrun or overrun is a brief hiccup in the sound card, not a broken microphone.
				if is_transient_glitch(&err) {
					eprintln!("microphone glitch ignored: {err}");
				} else {
					let _ = error_tx.send(format!("Microphone stream error: {err}"));
				}
			},
			None,
		)
		.map_err(Into::into)
}

fn build_output_stream<T>(
	device: &cpal::Device,
	config: cpal::StreamConfig,
	playback: Arc<Mutex<Playback>>,
	error_tx: mpsc::UnboundedSender<String>,
	channels: usize,
	rate: u32,
) -> Result<cpal::Stream>
where
	T: cpal::SizedSample + Copy + Send + 'static + cpal::FromSample<f32>,
{
	use cpal::traits::DeviceTrait;

	let mut to_device = Resampler::new(SAMPLE_RATE, rate);
	let mut stereo: Vec<f32> = Vec::new();
	let mut mono48: Vec<f32> = Vec::new();
	let mut device_mono: Vec<f32> = Vec::new();
	let mut device_queue: std::collections::VecDeque<f32> = std::collections::VecDeque::new();
	device
		.build_output_stream(
			config,
			move |out: &mut [T], _: &cpal::OutputCallbackInfo| {
				let frames = out.len() / channels.max(1);
				while device_queue.len() < frames {
					stereo.resize(480 * 2, 0.0);
					match playback.lock() {
						Ok(mut p) => p.fill(&mut stereo),
						Err(_) => stereo.iter_mut().for_each(|s| *s = 0.0),
					}
					mono48.clear();
					mono48.extend(stereo.chunks_exact(2).map(|lr| (lr[0] + lr[1]) * 0.5));
					device_mono.clear();
					to_device.process(&mono48, &mut device_mono);
					device_queue.extend(device_mono.iter().copied());
				}
				for frame in out.chunks_mut(channels.max(1)) {
					let sample = device_queue.pop_front().unwrap_or(0.0);
					let converted = <T as cpal::FromSample<f32>>::from_sample_(sample);
					frame.iter_mut().for_each(|s| *s = converted);
				}
			},
			move |err| {
				if is_transient_glitch(&err) {
					eprintln!("speaker glitch ignored: {err}");
				} else {
					let _ = error_tx.send(format!("Speaker stream error: {err}"));
				}
			},
			None,
		)
		.map_err(Into::into)
}

fn build_input_for_format(
	device: &cpal::Device,
	config: cpal::StreamConfig,
	format: cpal::SampleFormat,
	tx: mpsc::UnboundedSender<Vec<f32>>,
	error_tx: mpsc::UnboundedSender<String>,
	channels: usize,
	rate: u32,
) -> Result<cpal::Stream> {
	macro_rules! run { ($sample:ty) => { build_input_stream::<$sample>(device, config.clone(), tx, error_tx, channels, rate) }; }
	match format {
		cpal::SampleFormat::F32 => run!(f32),
		cpal::SampleFormat::F64 => run!(f64),
		cpal::SampleFormat::I8 => run!(i8),
		cpal::SampleFormat::I16 => run!(i16),
		cpal::SampleFormat::I24 => run!(cpal::I24),
		cpal::SampleFormat::I32 => run!(i32),
		cpal::SampleFormat::I64 => run!(i64),
		cpal::SampleFormat::U8 => run!(u8),
		cpal::SampleFormat::U16 => run!(u16),
		cpal::SampleFormat::U24 => run!(cpal::U24),
		cpal::SampleFormat::U32 => run!(u32),
		cpal::SampleFormat::U64 => run!(u64),
		other => Err(anyhow!("unsupported microphone sample format: {other}")),
	}
}

fn build_output_for_format(
	device: &cpal::Device,
	config: cpal::StreamConfig,
	format: cpal::SampleFormat,
	playback: Arc<Mutex<Playback>>,
	error_tx: mpsc::UnboundedSender<String>,
	channels: usize,
	rate: u32,
) -> Result<cpal::Stream> {
	macro_rules! run { ($sample:ty) => { build_output_stream::<$sample>(device, config.clone(), playback, error_tx, channels, rate) }; }
	match format {
		cpal::SampleFormat::F32 => run!(f32),
		cpal::SampleFormat::F64 => run!(f64),
		cpal::SampleFormat::I8 => run!(i8),
		cpal::SampleFormat::I16 => run!(i16),
		cpal::SampleFormat::I24 => run!(cpal::I24),
		cpal::SampleFormat::I32 => run!(i32),
		cpal::SampleFormat::I64 => run!(i64),
		cpal::SampleFormat::U8 => run!(u8),
		cpal::SampleFormat::U16 => run!(u16),
		cpal::SampleFormat::U24 => run!(cpal::U24),
		cpal::SampleFormat::U32 => run!(u32),
		cpal::SampleFormat::U64 => run!(u64),
		other => Err(anyhow!("unsupported speaker sample format: {other}")),
	}
}

/// Converts audio between sample rates with cubic (Catmull-Rom) interpolation. It keeps
/// the last three samples between calls, so frames join smoothly. Cleaner than linear
/// interpolation: fewer harsh edges in the high frequencies.
pub struct Resampler {
	step: f64,
	pos: f64,
	/// The last three input samples, oldest first.
	hist: [f32; 3],
}

impl Resampler {
	pub fn new(from: u32, to: u32) -> Self {
		Self {
			step: from as f64 / to as f64,
			pos: 3.0,
			hist: [0.0; 3],
		}
	}

	/// Appends the converted samples of `input` to `out`.
	pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
		if (self.step - 1.0).abs() < f64::EPSILON {
			out.extend_from_slice(input);
			return;
		}
		// v = the three samples from before, then this block.
		let mut v = Vec::with_capacity(input.len() + 3);
		v.extend_from_slice(&self.hist);
		v.extend_from_slice(input);
		while self.pos + 2.0 < v.len() as f64 {
			let i = self.pos.floor() as usize;
			let t = (self.pos - i as f64) as f32;
			let (p0, p1, p2, p3) = (v[i - 1], v[i], v[i + 1], v[i + 2]);
			let a = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3;
			let b = p0 - 2.5 * p1 + 2.0 * p2 - 0.5 * p3;
			let c = -0.5 * p0 + 0.5 * p2;
			out.push(((a * t + b) * t + c) * t + p1);
			self.pos += self.step;
		}
		let n = v.len();
		self.hist = [v[n - 3], v[n - 2], v[n - 1]];
		// The next block starts at the kept samples, so move the position back by that much.
		self.pos -= (n - 3) as f64;
	}
}

/// Opens the microphone and speaker. The returned streams must stay alive.
///
/// Devices may run at any rate; audio is converted to 48 kHz for Opus and back.
fn open_devices(
	frame_tx: mpsc::UnboundedSender<Vec<f32>>,
	error_tx: mpsc::UnboundedSender<String>,
	playback: Arc<Mutex<Playback>>,
	input: Option<&str>,
	output: Option<&str>,
) -> Result<(Option<cpal::Stream>, Option<cpal::Stream>, Vec<String>)> {
	use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

	let host = cpal::default_host();

	// Keep capture and playback independent: one missing device should not disable the other.
	let input_result = (|| -> Result<cpal::Stream> {
		let mic = match input {
			Some(name) => find_device(host.input_devices()?.collect(), name)
				.ok_or_else(|| anyhow!("the microphone '{name}' was not found"))?,
			None => host
				.default_input_device()
				.ok_or_else(|| anyhow!("no microphone was found"))?,
		};
		let config = mic
			.default_input_config()
			.map_err(|e| anyhow!("microphone error: {e}"))?;
		build_input_for_format(
			&mic,
			config.config(),
			config.sample_format(),
			frame_tx,
			error_tx.clone(),
			config.channels() as usize,
			config.sample_rate(),
		)
	})();
	let (input, input_error) = match input_result {
		Ok(stream) => (Some(stream), None),
		Err(err) => (None, Some(format!("Microphone unavailable: {err:#}"))),
	};

	// Speaker: pull 48 kHz stereo from the decoder, mix to mono, convert to the device rate.
	let output_result = (|| -> Result<cpal::Stream> {
		let speaker = match output {
			Some(name) => find_device(host.output_devices()?.collect(), name)
				.ok_or_else(|| anyhow!("the speaker '{name}' was not found"))?,
			None => host
				.default_output_device()
			.ok_or_else(|| anyhow!("no speaker or headphones were found"))?,
		};
		let config = speaker
			.default_output_config()
			.map_err(|e| anyhow!("speaker error: {e}"))?;
		build_output_for_format(
			&speaker,
			config.config(),
			config.sample_format(),
			playback,
			error_tx,
			config.channels() as usize,
			config.sample_rate(),
		)
	})();
	let (output, output_error) = match output_result {
		Ok(stream) => (Some(stream), None),
		Err(err) => (None, Some(format!("Speaker unavailable: {err:#}"))),
	};

	let mut warnings: Vec<String> = [input_error, output_error].into_iter().flatten().collect();
	let input = input.and_then(|stream| match stream.play() {
		Ok(()) => Some(stream),
		Err(err) => {
			warnings.push(format!("Microphone could not start: {err}"));
			None
		}
	});
	let output = output.and_then(|stream| match stream.play() {
		Ok(()) => Some(stream),
		Err(err) => {
			warnings.push(format!("Speaker could not start: {err}"));
			None
		}
	});
	if input.is_none() && output.is_none() {
		return Err(anyhow!(warnings.join("\n")));
	}

	Ok((input, output, warnings))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn silence_is_very_quiet_and_a_tone_is_loud() {
		let silence = vec![0.0f32; FRAME_SAMPLES];
		let tone: Vec<f32> = (0..FRAME_SAMPLES)
			.map(|i| 0.5 * (i as f32 * 2.0 * std::f32::consts::PI * 440.0 / 48_000.0).sin())
			.collect();
		assert!(level_db(&silence) < -100.0);
		assert!(level_db(&tone) > -20.0);
	}

	#[test]
	fn push_to_talk_only_sends_while_held() {
		let mut gate = Gate::new(TransmitMode::PushToTalk);
		let frame = vec![0.5f32; FRAME_SAMPLES];
		assert!(!gate.allow(&frame));
		gate.set_ptt(true);
		assert!(gate.allow(&frame));
		gate.set_ptt(false);
		assert!(!gate.allow(&frame));
	}

	#[test]
	fn voice_activation_has_a_hangover() {
		let mut gate = Gate::new(TransmitMode::VoiceActivation { threshold_db: -40.0 });
		let loud = vec![0.5f32; FRAME_SAMPLES];
		let quiet = vec![0.0f32; FRAME_SAMPLES];
		assert!(gate.allow(&loud));
		// Silence right after speech is still sent for a short while.
		assert!(gate.allow(&quiet));
		let mut sent_after = 0;
		while gate.allow(&quiet) {
			sent_after += 1;
		}
		assert_eq!(sent_after, HANGOVER_FRAMES - 1);
	}

	#[test]
	fn opus_round_trip_keeps_the_signal_roughly() {
		use audiopus::coder::Decoder;

		let mut enc = Encoder::new().unwrap();
		let frame: Vec<f32> = (0..FRAME_SAMPLES)
			.map(|i| 0.4 * (i as f32 * 2.0 * std::f32::consts::PI * 300.0 / 48_000.0).sin())
			.collect();
		let mut bytes = vec![0u8; MAX_OPUS_BYTES];
		let n = enc.encode(&frame, &mut bytes).unwrap();
		assert!(n > 0 && n < 400, "a 20 ms voice frame should be small, got {n} bytes");

		let mut dec = Decoder::new(SampleRate::Hz48000, Channels::Mono).unwrap();
		let mut out = vec![0f32; FRAME_SAMPLES];
		let decoded = dec
			.decode_float(Some(&bytes[..n]), &mut out[..], false)
			.unwrap();
		assert_eq!(decoded, FRAME_SAMPLES);
		assert!(level_db(&out) > -25.0, "decoded frame should still have energy");
	}

	#[test]
	fn high_pass_removes_a_constant_offset() {
		let mut hp = HighPass::new(48_000.0, 80.0);
		let mut frame = vec![0.5f32; FRAME_SAMPLES * 50];
		hp.apply(&mut frame);
		let tail = &frame[frame.len() - FRAME_SAMPLES..];
		assert!(tail.iter().all(|s| s.abs() < 0.01), "DC should fade out, got {:?}", &tail[..4]);
	}

	#[test]
	fn resampler_keeps_length_and_pitch() {
		// 1 kHz tone at 44.1 kHz, converted to 48 kHz in several small blocks.
		let from = 44_100u32;
		let mut rs = Resampler::new(from, SAMPLE_RATE);
		let total: Vec<f32> = (0..from as usize / 2)
			.map(|i| (i as f32 * 2.0 * std::f32::consts::PI * 1000.0 / from as f32).sin())
			.collect();
		let mut out = Vec::new();
		for block in total.chunks(441) {
			rs.process(block, &mut out);
		}
		let expected = total.len() as f64 * SAMPLE_RATE as f64 / from as f64;
		assert!((out.len() as f64 - expected).abs() < 4.0, "got {}, expected about {}", out.len(), expected);
		// Zero crossings per second should match the 1 kHz tone (about 2000 per second).
		let crossings = out.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
		let seconds = out.len() as f64 / SAMPLE_RATE as f64;
		let freq = crossings as f64 / seconds;
		assert!((freq - 1000.0).abs() < 20.0, "measured {freq} Hz");
	}
}

#[cfg(test)]
mod priority1_tests {
	use super::*;

	/// Deterministic white-ish noise in -amp..amp (a small linear congruential generator).
	fn noise(len: usize, amp: f32, seed: u32) -> Vec<f32> {
		let mut state = seed;
		(0..len)
			.map(|_| {
				state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
				let unit = (state >> 8) as f32 / (1u32 << 24) as f32; // 0..1
				(unit * 2.0 - 1.0) * amp
			})
			.collect()
	}

	fn energy(x: &[f32]) -> f32 {
		x.iter().map(|s| s * s).sum::<f32>() / x.len().max(1) as f32
	}

	#[test]
	fn gain_scales_and_clamps_to_full_scale() {
		let mut frame = vec![0.25, -0.25, 0.9];
		apply_gain(&mut frame, 2.0);
		// 1.8 is clipped to full scale; quiet samples are only scaled.
		assert_eq!(frame, vec![0.5, -0.5, 1.0]);
		let mut unity = vec![0.95, -0.9];
		apply_gain(&mut unity, 1.0);
		assert_eq!(unity, vec![0.95, -0.9]); // 100% gain leaves loud voices untouched
		let mut silent = vec![0.5, -0.5];
		apply_gain(&mut silent, 0.0);
		assert_eq!(silent, vec![0.0, 0.0]);
	}

	#[test]
	fn gain_one_leaves_audio_unchanged() {
		let original = noise(FRAME_SAMPLES, 0.3, 7);
		let mut frame = original.clone();
		apply_gain(&mut frame, 1.0);
		assert_eq!(frame, original);
	}

	#[test]
	fn sender_gain_setter_clamps_and_rejects_nan() {
		let mut sender = Sender::new(TransmitMode::PushToTalk).expect("encoder");
		sender.set_gain(10.0);
		assert_eq!(sender.gain, MIC_GAIN_MAX);
		sender.set_gain(-3.0);
		assert_eq!(sender.gain, 0.0);
		sender.set_gain(f32::NAN);
		assert_eq!(sender.gain, 1.0);
	}

	#[test]
	fn noise_suppression_reduces_steady_noise() {
		let mut denoiser = DenoiseState::new();
		let len = nnnoiseless::FRAME_SIZE * 200; // about 2 seconds at 48 kHz
		let input = noise(len, 0.05, 42);
		let mut output = input.clone();
		denoise_frame(&mut denoiser, &mut output);
		// Compare the last second, after the denoiser has settled.
		let tail = len - 48_000;
		let before = energy(&input[tail..]);
		let after = energy(&output[tail..]);
		assert!(
			after < before * 0.5,
			"noise energy should drop by more than half: before {before}, after {after}"
		);
	}

	#[test]
	fn denoise_keeps_length_and_handles_partial_chunks() {
		let mut denoiser = DenoiseState::new();
		let mut frame = noise(FRAME_SAMPLES, 0.05, 3);
		denoise_frame(&mut denoiser, &mut frame);
		assert_eq!(frame.len(), FRAME_SAMPLES);
		// A frame shorter than one chunk is left as it is (nothing to process).
		let mut short = vec![0.1f32; 100];
		denoise_frame(&mut denoiser, &mut short);
		assert!(short.iter().all(|s| (*s - 0.1).abs() < 1e-6));
	}

	#[test]
	fn voice_threshold_decides_what_is_sent() {
		let quiet = vec![0.01f32; FRAME_SAMPLES]; // about -40 dBFS
		let mut strict = Gate::new(TransmitMode::VoiceActivation { threshold_db: -20.0 });
		assert!(!strict.allow(&quiet));
		let mut lenient = Gate::new(TransmitMode::VoiceActivation { threshold_db: -50.0 });
		assert!(lenient.allow(&quiet));
	}
}


#[cfg(test)]
mod end_packet_tests {
	use super::*;

	#[test]
	fn one_end_packet_is_sent_when_talking_stops() {
		let mut sender = Sender::new(TransmitMode::PushToTalk).unwrap();
		let tone: Vec<f32> = (0..FRAME_SAMPLES).map(|i| (i as f32 * 0.1).sin() * 0.5).collect();
		// Nothing is sent while the key is up.
		assert!(sender.process(&tone, false).unwrap().is_none());
		sender.set_ptt(true);
		assert!(sender.process(&tone, false).unwrap().is_some());
		assert!(sender.process(&tone, false).unwrap().is_some());
		sender.set_ptt(false);
		// The first frame after release carries the end mark, then silence again.
		assert!(sender.process(&tone, false).unwrap().is_some(), "end packet");
		assert!(sender.process(&tone, false).unwrap().is_none());
		assert!(sender.process(&tone, false).unwrap().is_none());
		// Muting while talking also ends the speech once.
		sender.set_ptt(true);
		assert!(sender.process(&tone, false).unwrap().is_some());
		assert!(sender.process(&tone, true).unwrap().is_some(), "end packet on mute");
		assert!(sender.process(&tone, true).unwrap().is_none());
	}

	#[test]
	fn whisper_targets_switch_the_packet_type() {
		use tsproto_packets::packets::PacketType;
		let mut sender = Sender::new(TransmitMode::VoiceActivation { threshold_db: -90.0 }).unwrap();
		assert!(sender.whisper_targets().is_empty());
		sender.set_whisper_targets(vec![7, 9]);
		assert_eq!(sender.whisper_targets(), &[7, 9]);
		// A loud frame opens the gate, so a voice packet goes out.
		let loud: Vec<f32> = (0..FRAME_SAMPLES).map(|i| 0.5 * (i as f32 * 0.3).sin()).collect();
		let mut whispered = false;
		for _ in 0..4 {
			if let Ok(Some(packet)) = sender.process(&loud, false) {
				whispered |= packet.header().packet_type() == PacketType::VoiceWhisper;
			}
		}
		assert!(whispered, "whisper mode must send VoiceWhisper packets");
		sender.set_whisper_targets(Vec::new());
		assert!(sender.whisper_targets().is_empty());
	}

	#[test]
	fn sound_pad_is_sent_even_when_the_gate_is_closed() {
		let mut sender = Sender::new(TransmitMode::PushToTalk).unwrap();
		let clip: Vec<f32> = (0..FRAME_SAMPLES * 2)
			.map(|i| 0.5 * (i as f32 * 2.0 * std::f32::consts::PI * 440.0 / 48_000.0).sin())
			.collect();
		sender.queue_pad(&clip);
		let silent = vec![0.0f32; FRAME_SAMPLES];
		let mut sent = 0;
		for _ in 0..3 {
			if sender.process(&silent, false).unwrap().is_some() {
				sent += 1;
			}
		}
		assert_eq!(sent, 3, "two clip frames, then one end-of-speech packet from the closed microphone");
		assert_eq!(sender.pad_remaining(), 0);
	}

	#[test]
	fn peak_guard_is_transparent_for_normal_levels_and_never_clips_flat() {
		for i in -95..=95 {
			let x = i as f32 / 100.0;
			assert_eq!(peak_guard(x), x, "levels up to 95% must pass unchanged");
		}
		let mut prev = 0.0f32;
		for i in 0..=400 {
			let x = 0.9 + i as f32 / 200.0;
			let y = peak_guard(x);
			assert!(y < 1.0 && y >= prev, "guard must stay below full scale and rise smoothly");
			prev = y;
		}
		assert!((peak_guard(-1.5) + peak_guard(1.5)).abs() < 1e-6);
	}

	#[test]
	fn soft_limit_is_linear_below_the_knee_and_stays_under_full_scale() {
		assert_eq!(soft_limit(0.5), 0.5);
		assert_eq!(soft_limit(-0.79), -0.79);
		for x in [0.9_f32, 1.0, 3.0, 100.0] {
			let y = soft_limit(x);
			assert!(y > 0.8 && y < 1.0, "{x} -> {y}");
			assert!((soft_limit(-x) + y).abs() < 1e-6, "limiter must be symmetric");
		}
	}

	#[test]
	fn sender_noise_amount_and_highpass_setters_clamp() {
		let mut sender = Sender::new(TransmitMode::VoiceActivation { threshold_db: -50.0 }).unwrap();
		sender.set_noise_amount(5.0);
		assert_eq!(sender.noise_amount, 1.0);
		sender.set_noise_amount(-1.0);
		assert_eq!(sender.noise_amount, 0.0);
		sender.set_noise_amount(f32::NAN);
		assert_eq!(sender.noise_amount, 1.0);
		sender.set_highpass(false);
		assert!(!sender.highpass_on);
	}
}

#[cfg(test)]
mod quality_probe {
	use super::*;
	use audiopus::coder::Decoder;
	use audiopus::{Channels, SampleRate};

	fn rms(v: &[f32]) -> f64 {
		(v.iter().map(|s| (*s as f64).powi(2)).sum::<f64>() / v.len() as f64).sqrt()
	}

	/// Guards the sending chart against regressions: a 140 Hz voice-like tone must keep its
	/// level through the default high-pass filter and the Opus encoder (within 1.5 dB).
	#[test]
	fn default_send_chain_keeps_voice_level() {
		let total = 48_000 * 2;
		let input: Vec<f32> = (0..total)
			.map(|i| {
				let t = i as f32 / 48_000.0;
				0.3 * ((2.0 * std::f32::consts::PI * 140.0 * t).sin()
					+ 0.5 * (2.0 * std::f32::consts::PI * 280.0 * t).sin())
			})
			.collect();
		let mut hp = HighPass::new(48_000.0, 80.0);
		let mut filtered = input.clone();
		hp.apply(&mut filtered);
		let mut enc = Encoder::new().unwrap();
		let mut dec = Decoder::new(SampleRate::Hz48000, Channels::Mono).unwrap();
		let mut out = Vec::new();
		let mut bytes = vec![0u8; MAX_OPUS_BYTES];
		let mut dbuf = vec![0f32; FRAME_SAMPLES];
		for chunk in filtered.chunks(FRAME_SAMPLES) {
			let n = enc.encode(chunk, &mut bytes).unwrap();
			let got = dec.decode_float(Some(&bytes[..n]), &mut dbuf[..], false).unwrap();
			out.extend_from_slice(&dbuf[..got]);
		}
		let tail = &input[48_000..];
		let hp_db = 20.0 * (rms(&filtered[48_000..]) / rms(tail)).log10();
		let opus_db = 20.0 * (rms(&out[48_000..]) / rms(&filtered[48_000..])).log10();
		assert!(hp_db > -1.5, "high-pass lost {hp_db:.2} dB");
		assert!(opus_db > -1.5, "opus lost {opus_db:.2} dB");
	}
}
