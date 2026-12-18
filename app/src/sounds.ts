// Join and leave sounds for voice channels. They are synthesised here with the Web Audio
// API, so no audio file is needed and no other app's sound is copied.

let ctx: AudioContext | null = null;
let enabled = true;
let volume = 1;

/** Turned on or off from the settings screen. */
export function setSoundsEnabled(on: boolean) {
  enabled = on;
}

/** Notification sound volume, 0 (silent) to 1 (normal). */
export function setSoundsVolume(v: number) {
  volume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
}

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null; // no audio output available: stay silent
  }
}

/** One soft, bell-like note with a quick attack and a short decay. */
function note(c: AudioContext, freq: number, start: number, gain: number, len = 0.22) {
  const out = c.createGain();
  out.connect(c.destination);
  const t = c.currentTime + start;
  // Exponential ramps cannot reach 0, so the volume is floored at a tiny value.
  const peak = Math.max(0.0001, gain * volume);
  out.gain.setValueAtTime(0.0001, t);
  out.gain.exponentialRampToValueAtTime(peak, t + 0.008);
  out.gain.exponentialRampToValueAtTime(0.0001, t + len);

  const body = c.createOscillator();
  body.type = 'sine';
  body.frequency.value = freq;
  body.connect(out);

  // A quiet overtone gives the note its bright, bell-like sound.
  const shine = c.createOscillator();
  shine.type = 'sine';
  shine.frequency.value = freq * 2;
  const shineGain = c.createGain();
  shineGain.gain.value = 0.25;
  shine.connect(shineGain).connect(out);

  body.start(t);
  shine.start(t);
  body.stop(t + len + 0.03);
  shine.stop(t + len + 0.03);
}

function play(notes: number[], gain: number) {
  if (!enabled) return;
  const c = audio();
  if (!c) return;
  notes.forEach((freq, i) => note(c, freq, i * 0.09, gain));
}

// E5 then A5 rises when joining; the same two notes falling is the leave sound.
export function playJoin() {
  play([659.25, 880], 0.16);
}

export function playLeave() {
  play([880, 659.25], 0.16);
}

// Three rising notes when WE enter a channel. Different from the two-note join sound
// that plays when someone else enters the channel we are in.
export function playSelfJoin() {
  play([523.25, 783.99, 1046.5], 0.17);
}

// Three falling low notes when WE leave a channel. Different from the rising sound we make
// when we join, and from the two-note leave sound that plays when someone else leaves.
export function playSelfLeave() {
  play([659.25, 493.88, 369.99], 0.17);
}

/** Two short rising notes, for a mention or a private message. */
export function playMention() {
  if (!enabled) return;
  const c = audio();
  if (!c) return;
  note(c, 880, 0, 0.12);
  note(c, 1175, 0.12, 0.1);
}

// ---- Sounds for the rest of the app. Each one has its own shape, so no two are alike. ----

/** Stops the same sound from stacking when it is triggered several times at once. */
const lastPlayed = new Map<string, number>();
const MIN_GAP_MS = 150;

function fire(name: string, parts: (c: AudioContext) => void) {
  if (!enabled) return;
  const now = Date.now();
  if (now - (lastPlayed.get(name) ?? 0) < MIN_GAP_MS) return;
  lastPlayed.set(name, now);
  const c = audio();
  if (!c) return;
  parts(c);
}

/** Microphone turned off: one low, soft tap. */
export function playMute() {
  fire('mute', (c) => note(c, 293.66, 0, 0.1, 0.12));
}

/** Microphone turned on: two quick notes opening upward. */
export function playUnmute() {
  fire('unmute', (c) => {
    note(c, 392, 0, 0.09, 0.12);
    note(c, 587.33, 0.07, 0.1, 0.14);
  });
}

/** Push-to-talk pressed: a tiny high click. */
export function playPttOn() {
  fire('pttOn', (c) => note(c, 1318.51, 0, 0.07, 0.06));
}

/** Push-to-talk released: the same click, lower. */
export function playPttOff() {
  fire('pttOff', (c) => note(c, 987.77, 0, 0.06, 0.07));
}

/** A private message: three bright notes, clearly different from the channel mention. */
export function playPrivate() {
  fire('private', (c) => {
    note(c, 1046.5, 0, 0.09);
    note(c, 1318.51, 0.09, 0.09);
    note(c, 1568, 0.18, 0.11);
  });
}

/** Connected to a server: a calm G major chord, rolled up. */
export function playConnected() {
  fire('connected', (c) => {
    note(c, 392, 0, 0.1, 0.5);
    note(c, 493.88, 0.07, 0.1, 0.5);
    note(c, 587.33, 0.14, 0.11, 0.6);
  });
}

/** Connection lost on its own: two low, identical knocks. */
export function playLost() {
  fire('lost', (c) => {
    note(c, 146.83, 0, 0.12, 0.2);
    note(c, 146.83, 0.26, 0.12, 0.2);
  });
}

/** The microphone stopped working: a short double buzz. */
export function playMicError() {
  fire('micError', (c) => {
    note(c, 220, 0, 0.12, 0.16);
    note(c, 220, 0.22, 0.12, 0.16);
  });
}
