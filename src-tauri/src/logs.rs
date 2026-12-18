//! Log files for chat messages and connection events.
//!
//! Each file is plain text with one entry per line. When a file grows past its limit, the
//! oldest lines are removed so the newest ones stay.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Known log files. Anything else is refused, so the UI cannot write to arbitrary paths.
pub fn file_name(kind: &str) -> Option<&'static str> {
	match kind {
		"chat" => Some("chat.log"),
		"debug" => Some("debug.log"),
		_ => None,
	}
}

/// Appends one line. Line breaks inside the text are replaced, so each entry stays on one line.
pub fn append_line(dir: &Path, kind: &str, line: &str, max_bytes: u64) -> io::Result<()> {
	let name = file_name(kind)
		.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "unknown log file"))?;
	fs::create_dir_all(dir)?;
	let path: PathBuf = dir.join(name);
	let entry = format!("{}\n", line.replace(['\r', '\n'], " "));

	let current = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
	if current + entry.len() as u64 > max_bytes {
		// Keep the newest half, so the trim does not run again on the next line.
		trim_to_tail(&path, max_bytes / 2)?;
	}
	let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
	file.write_all(entry.as_bytes())
}

/// Keeps only the last `keep` bytes of the file, starting at a line boundary.
pub fn trim_to_tail(path: &Path, keep: u64) -> io::Result<()> {
	let data = match fs::read(path) {
		Ok(d) => d,
		Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
		Err(e) => return Err(e),
	};
	let keep = keep as usize;
	if data.len() <= keep {
		return Ok(());
	}
	let cut = data.len() - keep;
	// Move forward to the start of the next whole line, so no line is left half-written.
	let start = data[cut..]
		.iter()
		.position(|&b| b == b'\n')
		.map(|p| cut + p + 1)
		.unwrap_or(data.len());
	fs::write(path, &data[start..])
}

#[cfg(test)]
mod tests {
	use super::*;

	fn temp_dir(name: &str) -> PathBuf {
		let dir = std::env::temp_dir().join(format!("hamseda-logs-{name}-{}", std::process::id()));
		let _ = fs::remove_dir_all(&dir);
		dir
	}

	#[test]
	fn unknown_file_is_refused() {
		assert!(file_name("../secret").is_none());
		assert_eq!(file_name("chat"), Some("chat.log"));
		assert_eq!(file_name("debug"), Some("debug.log"));
	}

	#[test]
	fn appends_one_line_per_entry() {
		let dir = temp_dir("append");
		append_line(&dir, "chat", "first\nsecond", 1_000_000).unwrap();
		append_line(&dir, "chat", "third", 1_000_000).unwrap();
		let text = fs::read_to_string(dir.join("chat.log")).unwrap();
		assert_eq!(text, "first second\nthird\n");
		let _ = fs::remove_dir_all(&dir);
	}

	#[test]
	fn trims_oldest_lines_when_over_limit() {
		let dir = temp_dir("trim");
		let max = 200u64;
		for i in 0..100 {
			append_line(&dir, "debug", &format!("line {i:03}"), max).unwrap();
		}
		let path = dir.join("debug.log");
		let size = fs::metadata(&path).unwrap().len();
		assert!(size <= max, "file is {size} bytes, limit {max}");
		let text = fs::read_to_string(&path).unwrap();
		// The newest line is kept, and every kept line is whole.
		assert!(text.ends_with("line 099\n"));
		for l in text.lines() {
			assert!(l.starts_with("line "), "cut line: {l:?}");
		}
		let _ = fs::remove_dir_all(&dir);
	}

	#[test]
	fn trim_on_missing_file_is_ok() {
		let dir = temp_dir("missing");
		assert!(trim_to_tail(&dir.join("nope.log"), 10).is_ok());
	}
}
