// The user's own profile: bio and picture, kept in this app only.
// TeamSpeak has no bio field, and the picture is not uploaded to the server yet.

export interface Profile {
  bio: string;
  picture?: string; // small square image as a data URL
  /** Background behind the profile card: a preset id ("p0".."p6") or a data URL. */
  banner?: string;
}

const KEY = 'hamseda.profile';

export function loadProfile(): Profile {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      bio: typeof parsed.bio === 'string' ? parsed.bio : '',
      picture: parsed.picture,
      banner: typeof parsed.banner === 'string' ? parsed.banner : undefined,
    };
  } catch {
    return { bio: '' };
  }
}

export function saveProfile(profile: Profile): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(profile));
  } catch {
    /* storage full or blocked: the change lasts until the app closes */
  }
}

/** Reads a picture file and returns a 128px square data URL. */
export function readPicture(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const size = 128;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('no canvas'));
        return;
      }
      const side = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('bad image'));
    };
    img.src = url;
  });
}

/** Reads an image and returns a 640x200 data URL for the profile background (JPEG, about 100 KB at most). */
export function readBanner(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('too big'));
      return;
    }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const w = 640;
      const h = 200;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error('no canvas'));
        return;
      }
      // Cover the banner: crop the middle of the picture to the banner's shape.
      const scale = Math.max(w / img.width, h / img.height);
      const sw = w / scale;
      const sh = h / scale;
      ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('bad image'));
    };
    img.src = url;
  });
}

const NAME_KEY = 'hamseda.displayName';

/** The one name used on every server. Undefined until the user sets it on the profile page. */
export function loadDisplayName(): string | undefined {
  try {
    const name = (localStorage.getItem(NAME_KEY) ?? '').trim();
    return name ? name : undefined;
  } catch {
    return undefined;
  }
}

export function saveDisplayName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name.trim());
  } catch {
    /* storage full or blocked: the name lasts until the app closes */
  }
}
