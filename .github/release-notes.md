**اوا ۳** — کلاینت دسکتاپ TeamSpeak 3 و TeamSpeak 6 با رابط فارسی.

## دانلود و نصب

| سیستم | فایل |
|---|---|
| ویندوز (۶۴ بیتی) | `ava_*_x64-setup.exe` |
| لینوکس (AppImage — به‌روزرسانی خودکار) | `ava_*_amd64.AppImage` |
| لینوکس (Debian / Ubuntu) | `ava_*_amd64.deb` |
| لینوکس (Fedora / RPM) | `ava-*.x86_64.rpm` |
| مک — Apple Silicon (M1 به بعد) | `ava_*_aarch64.dmg` |
| مک — Intel | `ava_*_x64.dmg` |

- **ویندوز:** فایل setup را اجرا کن.
- **لینوکس (AppImage):** فایل را executable کن و اجرا کن: `chmod +x ava_*.AppImage && ./ava_*.AppImage`. به `fuse2` نیاز دارد.
- **Debian / Ubuntu:** `sudo apt install ./ava_*_amd64.deb`
- **Fedora:** `sudo dnf install ./ava-*.x86_64.rpm`
- **مک:** فایل dmg را باز کن و ava را به Applications بکش. چون برنامه با امضای تجاری اپل منتشر نمی‌شود، بار اول روی ava کلیک راست کن و Open را بزن.

## به‌روزرسانی

- **ویندوز، مک و AppImage:** در برنامه به **تنظیمات ← درباره** برو و **بررسی به‌روزرسانی** را بزن. برنامه نسخه جدید را از همین صفحه می‌گیرد، امضایش را بررسی می‌کند، نصب می‌کند و دوباره باز می‌شود.
- **deb / rpm:** نسخه جدید را دوباره از همین صفحه نصب کن.

---

English: pick the file for your system from the table above. The Windows installer, the Linux AppImage and the macOS app can update themselves from **Settings → About → Check for updates**.
