import { avatarColor, initial } from '../lib/util';

interface Props {
  name: string;
  size?: number;
  talking?: boolean;
  dim?: boolean;
  picture?: string;
}

function safePicture(src?: string): string | undefined {
  if (!src) return undefined;
  // Only allow data images and https URLs; block javascript: and other schemes.
  if (src.startsWith('data:image/')) return src;
  try {
    const u = new URL(src);
    if (u.protocol === 'https:') return src;
  } catch {
    /* not a valid URL */
  }
  return undefined;
}

/** Round letter avatar. TeamSpeak avatars can come later; for now the first letter is enough. */
export function Avatar({ name, size = 32, talking, dim, picture }: Props) {
  const safe = safePicture(picture);
  if (safe) {
    return (
      <img
        className={`avatar avatar-img${talking ? ' talking' : ''}${dim ? ' dim' : ''}`}
        src={safe}
        alt=""
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className={`avatar${talking ? ' talking' : ''}${dim ? ' dim' : ''}`}
      style={{ width: size, height: size, background: avatarColor(name), fontSize: size * 0.45 }}
      aria-hidden="true"
    >
      {initial(name)}
    </span>
  );
}
