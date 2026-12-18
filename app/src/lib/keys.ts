// Keyboard shortcuts the user can change: mute, deafen and push-to-talk.
// A binding is stored by physical key (KeyboardEvent.code), so it does not change with the keyboard layout.

export type ActionKey = 'mute' | 'deafen' | 'ptt';

export interface Binding {
  code: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

export type Bindings = Record<ActionKey, Binding>;

export const ACTION_KEYS: ActionKey[] = ['mute', 'deafen', 'ptt'];

export const DEFAULT_BINDINGS: Bindings = {
  mute: { code: 'KeyM', ctrl: true, shift: true, alt: false },
  deafen: { code: 'KeyD', ctrl: true, shift: true, alt: false },
  ptt: { code: 'KeyV', ctrl: false, shift: false, alt: false },
};

// Keys the app already uses for something else. They cannot be bound.
const RESERVED: Binding[] = [
  { code: 'KeyK', ctrl: true, shift: false, alt: false },
  { code: 'Escape', ctrl: false, shift: false, alt: false },
];

// Keys that are only modifiers cannot be the whole shortcut.
const MODIFIER_CODES = /^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/;

const CODE_PATTERN = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Numpad[0-9]|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Space|Tab|Enter|Insert|Delete|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right))$/;

function sameBinding(a: Binding, b: Binding): boolean {
  return a.code === b.code && a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt;
}

/** Does this key event match the binding? */
export function matchesBinding(e: KeyboardEvent, b: Binding): boolean {
  return (
    e.code === b.code &&
    (e.ctrlKey || e.metaKey) === b.ctrl &&
    e.shiftKey === b.shift &&
    e.altKey === b.alt
  );
}

/** The binding a key press would make, or null when only a modifier was pressed. */
export function bindingFromEvent(e: KeyboardEvent): Binding | null {
  if (MODIFIER_CODES.test(e.code) || !CODE_PATTERN.test(e.code)) return null;
  return { code: e.code, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey };
}

/** Text shown for a binding, for example "Ctrl+Shift+M". */
export function bindingLabel(b: Binding): string {
  const parts: string[] = [];
  if (b.ctrl) parts.push('Ctrl');
  if (b.shift) parts.push('Shift');
  if (b.alt) parts.push('Alt');
  parts.push(b.code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Arrow/, ''));
  return parts.join('+');
}

export type BindingError = 'reserved' | 'needsModifier' | 'pttPlain' | 'conflict';

/** Checks a new binding for one action against the rules and the other actions. */
export function validateBinding(action: ActionKey, b: Binding, all: Bindings): BindingError | null {
  if (RESERVED.some((r) => sameBinding(r, b))) return 'reserved';
  // Mute and deafen need a modifier so that normal typing never triggers them.
  if (action !== 'ptt' && !b.ctrl && !b.alt) return 'needsModifier';
  // Push-to-talk is held while talking, so it must be a single key.
  if (action === 'ptt' && (b.ctrl || b.shift || b.alt)) return 'pttPlain';
  for (const other of ACTION_KEYS) {
    if (other !== action && sameBinding(all[other], b)) return 'conflict';
  }
  return null;
}

function parseOne(v: unknown): Binding | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.code !== 'string' || !CODE_PATTERN.test(o.code)) return null;
  return {
    code: o.code,
    ctrl: o.ctrl === true,
    shift: o.shift === true,
    alt: o.alt === true,
  };
}

/** Reads the saved bindings. Anything missing or invalid falls back to the default for that action. */
export function parseBindings(raw: string | null): Bindings {
  let data: Record<string, unknown> = {};
  try {
    const v = JSON.parse(raw ?? '{}');
    if (v && typeof v === 'object') data = v as Record<string, unknown>;
  } catch {
    /* broken value: use defaults */
  }
  const out = { ...DEFAULT_BINDINGS };
  for (const action of ACTION_KEYS) {
    const b = parseOne(data[action]);
    if (b && !validateBinding(action, b, { ...DEFAULT_BINDINGS, [action]: b })) out[action] = b;
  }
  return out;
}
