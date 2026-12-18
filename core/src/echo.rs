//! Echo cancellation: removes what the speaker plays from the microphone signal, so the
//! other people do not hear their own voice coming back. Pure Rust, using the WebRTC
//! echo canceller (sonora crate). Noise suppression, gain control and the high-pass filter
//! of the library stay off: the app has its own.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use sonora::config::EchoCanceller;
use sonora::{AudioProcessing, Config, StreamConfig};

/// Samples per processing block: 10 ms at 48 kHz.
pub const BLOCK: usize = 480;
/// The most reference audio we keep (half a second). Older samples are dropped.
const MAX_QUEUE: usize = 24_000;

/// A shared record of what the speaker is playing (mono, 48 kHz). The playback side pushes
/// into it, the microphone side reads it back as the echo reference.
#[derive(Clone, Default)]
pub struct RenderTap(Arc<Mutex<VecDeque<f32>>>);

impl RenderTap {
	pub fn new() -> Self {
		Self::default()
	}

	/// Records what is being played. `out` is interleaved stereo; it is mixed down to mono.
	pub fn push_stereo(&self, out: &[f32]) {
		let Ok(mut q) = self.0.lock() else { return };
		for pair in out.chunks_exact(2) {
			q.push_back((pair[0] + pair[1]) * 0.5);
		}
		let excess = q.len().saturating_sub(MAX_QUEUE);
		q.drain(..excess);
	}

	/// Fills `dst` with the oldest reference samples; silence when there are not enough.
	fn pop_into(&self, dst: &mut [f32]) {
		let Ok(mut q) = self.0.lock() else {
			dst.fill(0.0);
			return;
		};
		for d in dst.iter_mut() {
			*d = q.pop_front().unwrap_or(0.0);
		}
	}
}

/// Removes the echo of the speaker from microphone frames.
pub struct EchoCancel {
	ap: AudioProcessing,
	tap: RenderTap,
	render_in: Vec<f32>,
	render_out: Vec<f32>,
	capture_in: Vec<f32>,
	capture_out: Vec<f32>,
}

impl EchoCancel {
	pub fn new(tap: RenderTap) -> Self {
		let config = Config {
			echo_canceller: Some(EchoCanceller::default()),
			..Default::default()
		};
		let ap = AudioProcessing::builder()
			.config(config)
			.capture_config(StreamConfig::new(48_000, 1))
			.render_config(StreamConfig::new(48_000, 1))
			.build();
		Self {
			ap,
			tap,
			render_in: vec![0.0; BLOCK],
			render_out: vec![0.0; BLOCK],
			capture_in: vec![0.0; BLOCK],
			capture_out: vec![0.0; BLOCK],
		}
	}

	/// Cancels the echo in a mono microphone frame, in place. The length must be a multiple
	/// of `BLOCK` (960 samples = 20 ms is fine); a shorter tail is left unchanged.
	pub fn process(&mut self, frame: &mut [f32]) {
		for chunk in frame.chunks_mut(BLOCK) {
			if chunk.len() != BLOCK {
				break;
			}
			// The reference must be fed before the microphone block it belongs to.
			self.tap.pop_into(&mut self.render_in);
			let _ = self.ap.process_render_f32(&[&self.render_in], &mut [&mut self.render_out]);

			self.capture_in.copy_from_slice(chunk);
			let _ = self
				.ap
				.process_capture_f32(&[&self.capture_in], &mut [&mut self.capture_out]);
			chunk.copy_from_slice(&self.capture_out);
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::f32::consts::PI;

	/// The speaker plays a tone; the microphone hears it 50 ms late and quieter (an echo) and
	/// nothing else. After the canceller has settled, the echo should be mostly gone.
	#[test]
	fn removes_delayed_echo() {
		let rate = 48_000usize;
		let total = rate * 4;
		let delay = 2_400usize; // 50 ms
		let render: Vec<f32> = (0..total)
			.map(|i| (i as f32 * 2.0 * PI * 440.0 / rate as f32).sin() * 0.5)
			.collect();
		let echo_at = |j: usize| if j >= delay { 0.5 * render[j - delay] } else { 0.0 };

		let tap = RenderTap::new();
		let mut ec = EchoCancel::new(tap.clone());
		let (mut echo_energy, mut out_energy) = (0f64, 0f64);
		let mut i = 0;
		while i + 960 <= total {
			let mut stereo = Vec::with_capacity(1920);
			for j in i..i + 960 {
				stereo.push(render[j]);
				stereo.push(render[j]);
			}
			tap.push_stereo(&stereo);

			let mut mic: Vec<f32> = (i..i + 960).map(echo_at).collect();
			ec.process(&mut mic);

			// Measure only the last second, once the canceller has converged.
			if i >= total - rate {
				for (k, j) in (i..i + 960).enumerate() {
					echo_energy += (echo_at(j) as f64).powi(2);
					out_energy += (mic[k] as f64).powi(2);
				}
			}
			i += 960;
		}
		let ratio_db = 10.0 * (out_energy / echo_energy).log10();
		assert!(ratio_db < -10.0, "echo only reduced by {:.1} dB", -ratio_db);
	}

	#[test]
	fn silence_stays_silent() {
		let tap = RenderTap::new();
		let mut ec = EchoCancel::new(tap);
		let mut mic = vec![0.0f32; 960];
		ec.process(&mut mic);
		assert!(mic.iter().all(|s| s.abs() < 1e-6));
	}
}
