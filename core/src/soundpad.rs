//! Sound pad: turns a WAV file into 48 kHz mono samples that the sender can play to the channel.

use anyhow::{anyhow, bail, Result};

use crate::audio::{Resampler, SAMPLE_RATE};

/// Largest clip we accept (about 60 seconds of 48 kHz mono audio in f32).
pub const MAX_CLIP_SAMPLES: usize = SAMPLE_RATE as usize * 60;

fn u16_at(b: &[u8], at: usize) -> Option<u16> {
	Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
	Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// Decodes a RIFF/WAVE file (PCM 8/16/24/32-bit or 32-bit float, any channel count) into
/// 48 kHz mono samples in -1.0..=1.0.
pub fn decode_wav(bytes: &[u8]) -> Result<Vec<f32>> {
	if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
		bail!("this is not a WAV file");
	}
	let mut format: Option<(u16, u16, u32, u16)> = None; // (format tag, channels, rate, bits)
	let mut data: Option<&[u8]> = None;
	let mut at = 12;
	while at + 8 <= bytes.len() {
		let id = &bytes[at..at + 4];
		let size = u32_at(bytes, at + 4).ok_or_else(|| anyhow!("broken WAV chunk"))? as usize;
		let body_start = at + 8;
		let body_end = body_start.checked_add(size).ok_or_else(|| anyhow!("broken WAV chunk"))?.min(bytes.len());
		let body = &bytes[body_start..body_end];
		if id == b"fmt " {
			let tag = u16_at(body, 0).ok_or_else(|| anyhow!("broken WAV header"))?;
			let channels = u16_at(body, 2).ok_or_else(|| anyhow!("broken WAV header"))?;
			let rate = u32_at(body, 4).ok_or_else(|| anyhow!("broken WAV header"))?;
			let bits = u16_at(body, 14).ok_or_else(|| anyhow!("broken WAV header"))?;
			format = Some((tag, channels, rate, bits));
		} else if id == b"data" {
			data = Some(body);
		}
		// Chunks are padded to an even length.
		at = body_start + size + (size & 1);
	}
	let (tag, channels, rate, bits) = format.ok_or_else(|| anyhow!("the WAV file has no format"))?;
	let data = data.ok_or_else(|| anyhow!("the WAV file has no sound data"))?;
	if rate == 0 {
		bail!("the WAV file has a zero sample rate");
	}
	let channels = channels.max(1) as usize;
	// 1 = PCM integer, 3 = IEEE float (WAVE_FORMAT_EXTENSIBLE is not needed for common files).
	let sample = |i: usize| -> Option<f32> {
		match (tag, bits) {
			(1, 8) => data.get(i).map(|&b| (b as f32 - 128.0) / 128.0),
			(1, 16) => u16_at(data, i * 2).map(|v| v as i16 as f32 / 32768.0),
			(1, 24) => {
				let b = data.get(i * 3..i * 3 + 3)?;
				let v = ((b[2] as i32) << 24 | (b[1] as i32) << 16 | (b[0] as i32) << 8) >> 8;
				Some(v as f32 / 8_388_608.0)
			}
			(1, 32) => u32_at(data, i * 4).map(|v| v as i32 as f32 / 2_147_483_648.0),
			(3, 32) => u32_at(data, i * 4).map(f32::from_bits),
			_ => None,
		}
	};
	let bytes_per_sample = (bits as usize).div_ceil(8).max(1);
	let frames = data.len() / (bytes_per_sample * channels);
	let mut mono = Vec::with_capacity(frames);
	for f in 0..frames {
		let mut sum = 0.0f32;
		for c in 0..channels {
			let v = sample(f * channels + c).ok_or_else(|| anyhow!("unsupported WAV format ({bits}-bit)"))?;
			sum += v;
		}
		mono.push((sum / channels as f32).clamp(-1.0, 1.0));
	}
	if mono.len() > MAX_CLIP_SAMPLES * rate as usize / SAMPLE_RATE as usize {
		bail!("the sound is longer than 60 seconds");
	}
	let mut out = Vec::with_capacity(mono.len() * SAMPLE_RATE as usize / rate as usize + 3);
	let mut resampler = Resampler::new(rate, SAMPLE_RATE);
	resampler.process(&mono, &mut out);
	out.truncate(MAX_CLIP_SAMPLES);
	Ok(out)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn wav(rate: u32, channels: u16, bits: u16, tag: u16, data: &[u8]) -> Vec<u8> {
		let mut v = Vec::new();
		v.extend_from_slice(b"RIFF");
		v.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
		v.extend_from_slice(b"WAVEfmt ");
		v.extend_from_slice(&16u32.to_le_bytes());
		v.extend_from_slice(&tag.to_le_bytes());
		v.extend_from_slice(&channels.to_le_bytes());
		v.extend_from_slice(&rate.to_le_bytes());
		let block = channels as u32 * bits as u32 / 8;
		v.extend_from_slice(&(rate * block).to_le_bytes());
		v.extend_from_slice(&(block as u16).to_le_bytes());
		v.extend_from_slice(&bits.to_le_bytes());
		v.extend_from_slice(b"data");
		v.extend_from_slice(&(data.len() as u32).to_le_bytes());
		v.extend_from_slice(data);
		v
	}

	#[test]
	fn decodes_16_bit_48k_mono_exactly() {
		let samples: Vec<u8> = [0i16, 16384, -16384, 32767].iter().flat_map(|s| s.to_le_bytes()).collect();
		let out = decode_wav(&wav(48_000, 1, 16, 1, &samples)).unwrap();
		assert_eq!(out.len(), 4);
		assert!((out[1] - 0.5).abs() < 1e-3 && (out[2] + 0.5).abs() < 1e-3);
	}

	#[test]
	fn stereo_is_mixed_to_mono_and_44k_is_resampled_to_48k() {
		let mut samples = Vec::new();
		for i in 0..4410 {
			let v = ((i as f32 * 0.05).sin() * 16000.0) as i16;
			samples.extend_from_slice(&v.to_le_bytes());
			samples.extend_from_slice(&v.to_le_bytes());
		}
		let out = decode_wav(&wav(44_100, 2, 16, 1, &samples)).unwrap();
		// 0.1 s of audio at 48 kHz is about 4800 samples.
		assert!((out.len() as i64 - 4800).abs() < 10, "got {}", out.len());
	}

	#[test]
	fn float_wav_is_read() {
		let samples: Vec<u8> = [0.25f32, -0.25].iter().flat_map(|s| s.to_le_bytes()).collect();
		let out = decode_wav(&wav(48_000, 1, 32, 3, &samples)).unwrap();
		assert_eq!(out, vec![0.25, -0.25]);
	}

	#[test]
	fn rejects_non_wav_and_empty_data() {
		assert!(decode_wav(b"hello world, not a wav").is_err());
		assert!(decode_wav(&wav(48_000, 1, 16, 1, &[])).unwrap().is_empty());
	}

	#[test]
	fn zero_sample_rate_is_refused_not_a_panic() {
		let err = decode_wav(&wav(0, 1, 16, 1, &[0, 0, 0, 0])).unwrap_err();
		assert!(err.to_string().contains("zero sample rate"), "{err}");
	}
}
