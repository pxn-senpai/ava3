//! The text command format of the TeamSpeak protocol.
//!
//! A command packet holds one or more commands separated by `|`. Each command is a name
//! followed by arguments: `name key=value flag key2=value2`. Special bytes inside a value
//! are escaped with a backslash (`\s` for space, `\p` for `|`, `\\` for `\`, ...).

use std::borrow::Cow;

use crate::error::{Error, Result};

/// Escapes `buf` into `out` with the TeamSpeak escape rules.
pub fn write_escaped(out: &mut Vec<u8>, buf: &[u8]) {
	out.reserve(buf.len());
	for &c in buf {
		match c {
			b'\x0b' => out.extend_from_slice(b"\\v"),
			b'\x0c' => out.extend_from_slice(b"\\f"),
			b'\\' => out.extend_from_slice(b"\\\\"),
			b'\t' => out.extend_from_slice(b"\\t"),
			b'\r' => out.extend_from_slice(b"\\r"),
			b'\n' => out.extend_from_slice(b"\\n"),
			b'|' => out.extend_from_slice(b"\\p"),
			b' ' => out.extend_from_slice(b"\\s"),
			b'/' => out.extend_from_slice(b"\\/"),
			other => out.push(other),
		}
	}
}

/// Escapes a byte slice as a new string.
pub fn escape_bytes(buf: &[u8]) -> Vec<u8> {
	let mut out = Vec::with_capacity(buf.len());
	write_escaped(&mut out, buf);
	out
}

/// Parses arguments of one command. The command name comes from [`CommandParser::new`].
#[derive(Clone, Debug)]
pub struct CommandParser<'a> {
	data: &'a [u8],
	index: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CommandItem<'a> {
	Argument(CommandArgument<'a>),
	/// A `|` starts the next command in the same packet.
	NextCommand,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommandArgument<'a> {
	name: &'a [u8],
	value: CommandArgumentValue<'a>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommandArgumentValue<'a> {
	raw: &'a [u8],
	/// The number of escape sequences in this value.
	escapes: usize,
}

impl<'a> CommandParser<'a> {
	/// Splits the command name from its arguments.
	#[inline]
	pub fn new(data: &'a [u8]) -> (&'a [u8], Self) {
		let mut name_end = 0;
		while name_end < data.len() {
			if !data[name_end].is_ascii_alphanumeric() {
				if data[name_end] == b' ' {
					break;
				}
				// Not a command name.
				name_end = 0;
				break;
			}
			name_end += 1;
		}
		(&data[..name_end], Self { data, index: name_end })
	}

	fn cur(&self) -> u8 {
		self.data[self.index]
	}

	fn cur_in(&self, cs: &[u8]) -> bool {
		cs.contains(&self.cur())
	}

	fn adv(&mut self) {
		self.index += 1;
	}

	fn at_end(&self) -> bool {
		self.index >= self.data.len()
	}

	fn skip_space(&mut self) {
		while !self.at_end() && self.cur_in(b"\x0b\x0c\t\r\n ") {
			self.adv();
		}
	}
}

impl<'a> Iterator for CommandParser<'a> {
	type Item = CommandItem<'a>;

	fn next(&mut self) -> Option<Self::Item> {
		self.skip_space();
		if self.at_end() {
			return None;
		}
		if self.cur() == b'|' {
			self.adv();
			return Some(CommandItem::NextCommand);
		}

		let name_start = self.index;
		while !self.at_end() && !self.cur_in(b" =|") {
			self.adv();
		}
		let name_end = self.index;
		if self.at_end() || self.cur() != b'=' {
			return Some(CommandItem::Argument(CommandArgument {
				name: &self.data[name_start..name_end],
				value: CommandArgumentValue { raw: &[], escapes: 0 },
			}));
		}

		self.adv();
		let value_start = self.index;
		let mut escapes = 0;
		while !self.at_end() {
			if self.cur_in(b"\x0b\x0c\t\r\n| ") {
				break;
			}
			if self.cur() == b'\\' {
				escapes += 1;
				self.adv();
				if self.at_end() || self.cur_in(b"\x0b\x0c\t\r\n| ") {
					break;
				}
			}
			self.adv();
		}
		let value_end = self.index;
		Some(CommandItem::Argument(CommandArgument {
			name: &self.data[name_start..name_end],
			value: CommandArgumentValue { raw: &self.data[value_start..value_end], escapes },
		}))
	}
}

impl<'a> CommandArgument<'a> {
	#[inline]
	pub fn name(&self) -> &'a [u8] {
		self.name
	}

	#[inline]
	pub fn value(&self) -> &CommandArgumentValue<'a> {
		&self.value
	}
}

impl<'a> CommandArgumentValue<'a> {
	fn unescape(&self) -> Vec<u8> {
		let mut res = Vec::with_capacity(self.raw.len().saturating_sub(self.escapes));
		let mut i = 0;
		while i < self.raw.len() {
			if self.raw[i] == b'\\' {
				i += 1;
				if i == self.raw.len() {
					return res;
				}
				res.push(match self.raw[i] {
					b'v' => b'\x0b',
					b'f' => b'\x0c',
					b't' => b'\t',
					b'r' => b'\r',
					b'n' => b'\n',
					b'p' => b'|',
					b's' => b' ',
					c => c,
				});
			} else {
				res.push(self.raw[i]);
			}
			i += 1;
		}
		res
	}

	#[inline]
	pub fn get_raw(&self) -> &'a [u8] {
		self.raw
	}

	#[inline]
	pub fn get(&self) -> Cow<'a, [u8]> {
		if self.escapes == 0 {
			Cow::Borrowed(self.raw)
		} else {
			Cow::Owned(self.unescape())
		}
	}

	#[inline]
	pub fn get_str(&self) -> Result<Cow<'a, str>> {
		if self.escapes == 0 {
			std::str::from_utf8(self.raw).map(Cow::Borrowed).map_err(|_| Error::Utf8)
		} else {
			String::from_utf8(self.unescape()).map(Cow::Owned).map_err(|_| Error::Utf8)
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	/// Parses a command and writes it again; has to give the same bytes.
	fn roundtrip(input: &[u8]) {
		let (name, parser) = CommandParser::new(input);
		let name = std::str::from_utf8(name).unwrap();
		let mut out = name.as_bytes().to_vec();
		for item in parser {
			match item {
				CommandItem::NextCommand => out.push(b'|'),
				CommandItem::Argument(arg) => {
					if !out.is_empty() && out.last() != Some(&b'|') {
						out.push(b' ');
					}
					out.extend_from_slice(arg.name());
					let value = arg.value().get();
					if !value.is_empty() {
						out.push(b'=');
						write_escaped(&mut out, &value);
					}
				}
			}
		}
		assert_eq!(String::from_utf8_lossy(input), String::from_utf8_lossy(&out));
	}

	#[test]
	fn commands_roundtrip() {
		for cmd in [
			"cmd a=1 b=2 c=3",
			"cmd a=\\s\\\\ b=\\p c=abc\\tdef",
			"cmd a=1 c=3 b=2|b=4|b=5",
			"cmd=1 cid=2",
			"channellistfinished",
			"sendtextmessage text=\\nmess\\nage\\n return_code=11",
			"notifycliententerview clid=2 cid=1 client_nickname=Ali\\sReza client_type=1",
			"initserver virtualserver_name=Server\\sder\\sVerplanten virtualserver_maxclients=32",
		] {
			roundtrip(cmd.as_bytes());
		}
	}

	#[test]
	fn optional_argument_has_no_equals() {
		roundtrip(b"cmd a b=1");
		let (_, parser) = CommandParser::new(b"cmd a=");
		let items: Vec<_> = parser.collect();
		match &items[..] {
			[CommandItem::Argument(arg)] => {
				assert_eq!(arg.name(), b"a");
				assert!(arg.value().get().is_empty());
			}
			other => panic!("unexpected items: {other:?}"),
		}
	}

	#[test]
	fn escaped_values_are_unescaped() {
		let (_, parser) = CommandParser::new(b"cmd text=hello\\sworld\\p\\n");
		let items: Vec<_> = parser.collect();
		match &items[..] {
			[CommandItem::Argument(arg)] => {
				assert_eq!(arg.value().get_str().unwrap(), "hello world|\n");
			}
			other => panic!("unexpected items: {other:?}"),
		}
	}

	#[test]
	fn slash_is_escaped_like_the_server_expects() {
		assert_eq!(escape_bytes(b"a/b c"), b"a\\/b\\sc".to_vec());
	}
}
