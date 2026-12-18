// Local labels for channels (tags) and local colour overrides for roles.
// TeamSpeak keeps neither colours nor tags, so they live on this device only.
// Keys use names, because ids differ from server to server.

const TAGS_KEY = 'hamseda.channelTags';
const ROLE_COLORS_KEY = 'hamseda.roleColors';

const TAG_PALETTE = ['#60a5fa', '#34d399', '#f59e0b', '#f472b6', '#a78bfa', '#22d3ee', '#f87171', '#84cc16'];

function readMap<T>(key: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Record<string, T>) : {};
  } catch {
    return {};
  }
}

function writeMap<T>(key: string, value: Record<string, T>) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be blocked; the labels then simply do not persist.
  }
}

export function getChannelTags(channelName: string): string[] {
  return readMap<string[]>(TAGS_KEY)[channelName] ?? [];
}

export function setChannelTags(channelName: string, tags: string[]) {
  const map = readMap<string[]>(TAGS_KEY);
  const clean = [...new Set(tags.map((t) => t.trim()).filter(Boolean))].slice(0, 6);
  if (clean.length) map[channelName] = clean;
  else delete map[channelName];
  writeMap(TAGS_KEY, map);
}

/** Same tag always gets the same colour, on every channel. */
export function tagColor(tag: string): string {
  let h = 0;
  for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) >>> 0;
  return TAG_PALETTE[h % TAG_PALETTE.length];
}

export function getRoleColorOverride(roleName: string): string | undefined {
  return readMap<string>(ROLE_COLORS_KEY)[roleName];
}

export function setRoleColorOverride(roleName: string, color: string | null) {
  const map = readMap<string>(ROLE_COLORS_KEY);
  if (color) map[roleName] = color;
  else delete map[roleName];
  writeMap(ROLE_COLORS_KEY, map);
}
