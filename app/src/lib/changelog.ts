// What changed in each release, shown once to users after they update.
// Add an entry for every new version before publishing it.
export const CHANGELOG: Record<string, { fa: string[]; en: string[] }> = {
  '0.2.100': {
    fa: [
      'لینوکس روی Wayland: دیگر به‌صورت اجباری رندر روی CPU نیست، پس انیمیشن‌ها روان‌تر اجرا می‌شوند',
      'اگر پنجره سیاه شد، با متغیر WEBKIT_DISABLE_DMABUF_RENDERER=1 اجرا کن',
    ],
    en: [
      'Linux on Wayland: rendering no longer forced onto the CPU, so animations run more smoothly',
      'If the window is black, start with WEBKIT_DISABLE_DMABUF_RENDERER=1',
    ],
  },
  '0.2.99': {
    fa: [
      'لینوکس: نسخه‌ی AppImage حالا همراه هر ریلیز ساخته و به‌روزرسانی می‌شود',
      'لینوکس: بسته‌ی نصب برای Arch و اومارچی (PKGBUILD) اضافه شد',
      'لینوکس روی Wayland: رفع پنجره‌ی سیاه یا خالی در بعضی کارت‌گرافیک‌ها',
      'لینوکس: کلید صحبت (PTT) از کلیدهای Hyprland با دستور ava --ptt-down و ava --ptt-up کار می‌کند',
    ],
    en: [
      'Linux: the AppImage is now built and updated with every release',
      'Linux: an Arch / Omarchi package (PKGBUILD) was added',
      'Linux on Wayland: fixed black or empty windows on some graphics cards',
      'Linux: push-to-talk works from Hyprland key binds with ava --ptt-down and ava --ptt-up',
    ],
  },
  '0.2.98': {
    fa: ['نشان رنک کنار کاربران در درخت کانال‌ها'],
    en: ['Rank badges next to people in the channel tree'],
  },
  '0.2.97': {
    fa: ['همگام‌سازی شماره نسخه در همه‌ی فایل‌ها'],
    en: ['Version numbers synced across all project files'],
  },
  '0.2.96': {
    fa: [
      'منوی کلیک راست کاربران: پوک، اخراج از کانال یا سرور، بن (با مدت)، انتقال به کانال من و وضعیت دور از سیستم',
      'درخواست حق صحبت در کانال‌های مدیریت‌شده، دادن یا گرفتن حق صحبت، و استفاده از توکن',
      'مرورگر فایل‌های کانال: فهرست فایل‌ها، ورود به پوشه‌ها و دانلود از داخل پوشه',
      'ساخت، ویرایش و حذف کانال از منوی کانال',
      'پنل ادمین (ServerQuery) از منوی سرور: کاربران، گروه‌ها، بن‌ها و دسترسی‌های گروه',
      'نجوا (آزمایشی): صدای شما فقط به چند کاربر انتخاب‌شده می‌رسد',
      'منوی کلیک راست حالا بالای همه‌چیز باز می‌شود و از لبه‌ی صفحه بیرون نمی‌زند',
    ],
    en: [
      'Right-click menu for people: poke, kick from channel or server, ban (with a duration), move to my channel, and away status',
      'Talk power requests in moderated channels, giving or taking talk power, and privilege tokens',
      'Channel file browser: list files, open folders and download from inside them',
      'Create, edit and delete channels from the channel menu',
      'Admin panel (ServerQuery) from the server menu: clients, server groups, bans and group permissions',
      'Whisper (experimental): your voice reaches only the chosen people',
      'The right-click menu now opens on top of everything and stays on screen',
    ],
  },
  '0.2.95': {
    fa: [
      'عکس پروفایل کاربران و آیکن رنک‌ها حالا همیشه دانلود می‌شوند (قبلن سرور درخواست‌های زیاد را رد می‌کرد)',
      'اگر یک دانلود شکست بخورد، برنامه دو بار دیگر تلاش می‌کند',
    ],
    en: [
      'User pictures and rank icons now always download (the server used to refuse many requests at once)',
      'A failed download is tried two more times',
    ],
  },
  '0.2.94': {
    fa: [
      'رنک‌ها روی سرورهایی که فهرست گروه‌ها را با یک مقدار ناشناس می‌فرستند هم نمایش داده می‌شود',
      'آیکن رنک‌ها و عکس کاربران روی سرورهایی که آدرس فایل‌ها را صفر می‌فرستند هم دانلود می‌شود',
    ],
    en: [
      'Ranks now show on servers that send the group list with one unknown value',
      'Rank icons and user pictures now download on servers that send a zero file address',
    ],
  },
  '0.2.93': {
    fa: [
      'رنک‌ها حالا روی همه‌ی سرورها می‌آیند: برنامه بعد از اتصال، فهرست گروه‌های سرور را از خود سرور می‌گیرد',
      'ترتیب رنک‌ها درست شد: گروهی که رتبه‌ی بالاتری دارد، بالاتر از بقیه نشان داده می‌شود',
      'آیکن هر رنک کنار اسم عضو و در کارت مشخصات او نمایش داده می‌شود',
      'گروه‌هایی که بعد از اتصال ساخته یا عوض می‌شوند هم بدون اتصال دوباره دیده می‌شوند',
    ],
    en: [
      'Ranks now show on every server: after connecting, the app asks the server for its group list',
      'Rank order fixed: a group with a higher rank now sits above the others',
      'Each rank icon shows next to the member name and on their profile card',
      'Groups made or changed after connecting appear without reconnecting',
    ],
  },
  '0.2.92': {
    fa: [
      'رفع مشکل نمایش رنک‌ها: رنک‌های سرور حالا کنار اسم اعضا و در کارت مشخصات دیده می‌شوند',
    ],
    en: [
      'Fixed ranks not showing: server ranks now appear next to member names and on the profile card',
    ],
  },
  '0.2.91': {
    fa: [
      'آیکون رنک‌های سرور تیم‌اسپیک کنار اسم اعضا و در کارت مشخصات نمایش داده می‌شود',
      'کارت مشخصات عضو بخش «رنک‌ها» دارد با همه‌ی رنک‌هایی که عضو گرفته',
    ],
    en: [
      'The server\'s rank icons are shown next to member names and on the profile card',
      'The profile card has a Ranks section with all the ranks the member has',
    ],
  },
  '0.2.90': {
    fa: [
      'ساوندپد: صداهای WAV خودتان را اضافه کنید و برای همه‌ی اعضای کانال پخش کنید (دکمه‌ی بلندگو کنار نوشتن پیام)',
      'ستون چنل‌های صوتی و ستون اعضا ساده‌تر و مرتب‌تر شدند',
      'تعداد اعضای هر گروه کنار عنوان آن نمایش داده می‌شود',
      'کلیک یا راست‌کلیک روی عضو، کارت مشخصات او را باز می‌کند',
      'ستون اعضا اسکرول می‌شود و همه‌ی اعضا و رباتها قابل دیدن‌اند',
      'فیلتر همه / متصل / قطع درست کار می‌کند',
    ],
    en: [
      'Sound pad: add your own WAV sounds and play them to everyone in the channel (speaker button next to the message box)',
      'Voice channel and member columns are cleaner and tidier',
      'The member count is shown next to each group title',
      'Click or right-click a member to open their profile card',
      'The member list scrolls, so every member and bot can be seen',
      'The All / Connected / Offline filter works correctly',
    ],
  },
  '0.2.89': {
    fa: [
      'کیفیت صدای ورودی بهتر شد: بیت‌ریت ۶۴ کیلوبیت، پیچیدگی بیشتر و تصحیح خطا روشن است',
      'صدای خروجی هنگام همزمانی چند صدا کمتر خش‌دار می‌شود',
    ],
    en: [
      'Better incoming voice quality: 64 kbps, higher encoder complexity and error correction on',
      'Less harsh sound when several voices talk at once',
    ],
  },
  '0.2.88': {
    fa: [
      'کارت مشخصات عضو با کلیک چپ و راست‌کلیک روی اسم باز می‌شود و دیده می‌شود',
      'ستون اعضا اسکرول می‌شود و همه‌ی اعضا و ربات‌ها قابل دیدن‌اند',
      'فیلتر همه / متصل / قطع درست کار می‌کند و قرص انتخاب زیر گزینه‌ی درست می‌نشیند',
    ],
    en: [
      'Click or right-click a member to open their profile card, which is now fully visible',
      'The member list scrolls, so every member and bot can be seen',
      'The All / Connected / Offline filter works, and its pill sits under the selected option',
    ],
  },
  '0.2.87': {
    fa: [
      'دو دایره‌ی رنگی پس‌زمینه‌ی صفحه‌ی اصلی حذف شد',
      'تم شیشه‌ای و تم Liquid بی‌رنگ‌تر و خواناتر شدند',
    ],
    en: [
      'The two coloured circles behind the home page are removed',
      'Glass and Liquid themes are more neutral and easier to read',
    ],
  },
  '0.2.86': {
    fa: [
      'تم شیشه‌ای و تم سبک اپل (Liquid) بی‌رنگ‌تر شد؛ دیگر به آبی نمی‌زند',
      'کارت‌های صفحه‌ی اصلی در تم شیشه‌ای و Liquid خواناتر شدند',
      'فیلتر اتصال (همه / متصل / قطع) در تم شیشه‌ای خواناتر است',
    ],
    en: [
      'Glass and Liquid themes are neutral now and no longer tint blue',
      'Home page cards are easier to read in the Glass and Liquid themes',
      'The connection filter (All / Connected / Offline) is easier to read in the Glass theme',
    ],
  },
  '0.2.85': {
    fa: [
      'صدای ارسالی و دریافتی دوباره واضح‌تر است: محدودکننده‌ی صدای بلندگو پیش‌فرض خاموش شد و بهره‌ی میکروفون صدای بلند را فشرده نمی‌کند',
      'حذف پژواک: گزینه‌ی جدید در تنظیمات میکروفون (پیش‌فرض خاموش)',
      'فرستادن فایل به کانال فعلی و دانلود فایل با نام آن، تا ۲۰ مگابایت، به پوشه‌ی Downloads',
      'پشتیبان هویت را می‌توان در پوشه‌ی Downloads ذخیره کرد و از آن‌جا بازیابی کرد',
    ],
    en: [
      'Voice is clearer again: the speaker soft limiter is off by default, and microphone gain no longer squeezes loud voices',
      'Echo cancellation: new option in microphone settings (off by default)',
      'Send a file to the current channel and download it by name, up to 20 MB, into Downloads',
      'Identity backups can be saved to Downloads and restored from there',
    ],
  },
  '0.2.84': {
    fa: [
      'ستون کانال‌ها همان ماتی شیشه‌ای ستون اعضا را دارد',
    ],
    en: [
      'The channel column has the same matte glass as the member list',
    ],
  },
  '0.2.83': {
    fa: [
      'ستون کانال‌ها، ستون اعضا و نوار سرورها به‌صورت کارت‌های گرد و جدا از لبه‌ی پنجره نمایش داده می‌شوند، در همه‌ی تم‌ها',
    ],
    en: [
      'The channel column, member list and server strip are rounded cards that float off the window edge, in every theme',
    ],
  },
  '0.2.82': {
    fa: [
      'نوار سرورها: دکمه‌های صفحه‌ی اصلی و چت خصوصی در یک لایه‌ی جدا، سرورها در لایه‌ی دیگر',
      'ستون اعضا: لایه‌ی آن فقط تا آخر لیست اعضا ادامه دارد',
      'چت روی والپیپر زنده: بدون لایه‌ی تیره، متن‌ها با سایه‌ی هاله‌ای خوانا هستند',
      'لیست کانال‌ها و اعضا: فاصله‌ها یکدست شدند و پنل پایین جدا شده است',
      'نوار کنار و ستون اعضا در همه‌ی تم‌ها لایه‌ی شیشه‌ای دارند',
    ],
    en: [
      'Server strip: home and private chats sit on their own layer, servers on another',
      'Member list: its layer ends where the list ends',
      'Chat over live wallpaper: no tinted layer; text is readable with a halo',
      'Channel and member lists: consistent spacing, and the self panel is a separate card',
      'The server strip and member list have a frosted layer in every theme',
    ],
  },
  '0.2.81': {
    fa: [
      'والپیپر زنده: ناحیه‌ی چت، لیست کانال‌ها و لیست اعضا روی ویدیو یک لایه‌ی شیشه‌ای دارند و متن‌ها خواناتر شدند',
    ],
    en: [
      'Live wallpaper: the chat, channel list and member list sit on a frosted layer, so text stays readable over video',
    ],
  },
  '0.2.80': {
    fa: [
      'والپیپر زنده: در تنظیمات ← ظاهر، می‌توانی برای خانه و داخل سرور یک ویدیوی تکرارشونده پشت برنامه بگذاری',
      'بخش به‌روزرسانی: دکمه‌ها و متن‌ها دیگر به هم نمی‌چسبند',
    ],
    en: [
      'Live wallpaper: in Settings → Appearance, set a looping video behind the app for home and for servers',
      'Updates section: the icon, text and button no longer crowd each other',
    ],
  },
  '0.2.79': {
    fa: [
      'تم جدید «لیکوید (مثل اپل)»: شیشه‌ی روشن و خنثی با لبه‌ی براق، شبیه سبک Liquid Glass اپل',
      'تم «شیشه‌ای کامل» شفاف‌تر و تارتر شد و بدون هیچ رنگی است',
      'حالت خالی چت: عنوان و راهنمای کوتاه به‌جای یک خط ساده',
      'لیست کانال‌ها: اسم کانال‌های بلند کوتاه می‌شود و متن خالی بودن کانال‌ها بهتر شده است',
    ],
    en: [
      'New theme "Liquid (Apple style)": a light, neutral glass with bright edges, close to Apple\'s Liquid Glass',
      'The "Full glass" theme is clearer and blurrier, and has no colour at all',
      'Empty chat: a short title and hint instead of a single line',
      'Channel list: long channel names are shortened with an ellipsis, and empty-channel messages are clearer',
    ],
  },
  '0.2.78': {
    fa: [
      'نسخه‌ی گوشی: کانال‌ها و لیست اعضا به‌صورت کشو باز می‌شوند و چت عرض کامل صفحه را می‌گیرد',
      'نسخه‌ی گوشی: فیلتر وضعیت سرورها در یک ردیف کامل نمایش داده می‌شود و کارت خوش‌آمد روی لمس گیر نمی‌کند',
      'میکروفون: صدای خیلی بلند نرم می‌شود و خش‌خش نمی‌کند؛ فیلتر غرش‌های کم‌فرکانس و شدت حذف نویز قابل تنظیم است',
      'بلندگو: بلندی صدای همه‌ی اعضا، نرم کردن صدای بلند و بلندی صدای اعلان‌ها قابل تنظیم است',
    ],
    en: [
      'Phone: channels and members open as drawers, and the chat uses the full width',
      'Phone: the status filter fits on one row, and the welcome card no longer blocks taps',
      'Microphone: loud peaks are softened without crackle; the low-rumble filter and noise strength can be adjusted',
      'Speakers: voice volume per person, a soft limiter for loud voices, and notification sound volume',
    ],
  },
  '0.2.77': {
    fa: [
      'تگ به کانال‌ها اضافه کن: با راست‌کلیک روی کانال، تا ۶ تگ رنگی برایش بگذار (فقط روی همین دستگاه)',
      'رنگ رول‌ها: با راست‌کلیک روی عنوان هر رول در لیست اعضا، رنگ دلخواه انتخاب کن (فقط روی همین دستگاه)',
    ],
    en: [
      'Channel tags: right-click a channel to add up to 6 coloured tags (kept on this device only)',
      'Role colours: right-click a role heading in the member list to pick a colour (kept on this device only)',
    ],
  },
  '0.2.76': {
    fa: [
      'پیام‌های کوتاه (مثل «تنظیمات ذخیره شد») ظاهر شیشه‌ای تازه و انیمیشن ورود نرم دارند',
      'پیام‌های کوتاه در نسخه‌ی فارسی هم دقیقاً وسط پایین صفحه نمایش داده می‌شوند',
    ],
    en: [
      'Short messages (like "Settings saved") have a new glass look and a soft slide-in animation',
      'Short messages stay centred at the bottom of the screen in the Persian version too',
    ],
  },
  '0.2.75': {
    fa: [
      'برنامه سبک‌تر شده: تنظیمات، پروفایل و اشتراک صفحه فقط وقتی لازم باشند لود می‌شوند و زمان باز شدن کمتر است',
      'کارت‌های صفحه‌ی اصلی blur سبک‌تری دارند تا روی کامپیوترهای ضعیف‌تر روان‌تر باشند',
      'انیمیشن‌های تکراری وقتی پنجره minimize است متوقف می‌شوند',
    ],
    en: [
      'The app is lighter: settings, profile and screen share load only when needed, so it opens faster',
      'Home page cards use a lighter blur so they run smoother on slower computers',
      'Looping animations pause while the window is minimised',
    ],
  },
  '0.2.74': {
    fa: [
      'صفحه‌ی اصلی دیگر نور روشن و تیز بالای صفحه ندارد؛ درخشش‌های پس‌زمینه ساده‌تر و پایدارتر شده‌اند',
      'برچسب «سرورهای من» و متن جستجو در تم‌های سبز و فیروزه‌ای خواناتر شده‌اند',
    ],
    en: [
      'The home page no longer shows a bright sharp light bar at the top; background glows are simpler and more stable',
      'The "My servers" label and search placeholder are more readable on green and cyan themes',
    ],
  },
  '0.2.73': {
    fa: [
      'دکمه‌ی همه / متصل / قطع حالا یک پیل رنگی دارد که با انیمیشن نرم بین گزینه‌ها حرکت می‌کند',
      'ویس‌چنل‌ها انیمیشن دارند: آیکن هنگام هاور بزرگ می‌شود و کانالی که در آن هستی یک حلقه‌ی سبز تپنده دارد',
      'رد نور روشن که گاهی روی صفحه‌ی اصلی بعد از هاور روی دکمه‌ی اتصال می‌ماند، برطرف شد',
    ],
    en: [
      'The all / connected / disconnected filter now has a colored pill that slides smoothly between options',
      'Voice channels have motion: the icon grows on hover, and the channel you are in has a pulsing green ring',
      'Fixed a light patch that could stay on the home page after hovering the connect button',
    ],
  },
  '0.2.72': {
    fa: [
      'بخش به‌روزرسانی بازطراحی شد: یک کارت شیشه‌ای با آیکن وضعیت، شماره‌ی نسخه و یک دکمه‌ی واضح',
      'اندازه‌ی تیک‌باکس‌ها در تنظیمات دیگر به‌هم نمی‌ریزد',
    ],
    en: [
      'Redesigned the update section: a glass card with a status icon, the version number and one clear action',
      'Checkboxes in Settings keep their size',
    ],
  },
  '0.2.71': {
    fa: [
      'منوی سه‌نقطه‌ی کارت سرور دیگر کارت را از پایین بلند نمی‌کند و روی کارت شناور می‌شود',
      'تیک‌باکس‌ها شیشه‌ای و خواناتر شدند و وقتی فعال می‌شوند رنگ آکسنت می‌گیرند',
    ],
    en: [
      'The server card menu (three dots) no longer makes the card taller; it floats over the card',
      'Checkboxes are now glass boxes that are easier to read and take the accent color when on',
    ],
  },
  '0.2.70': {
    fa: [
      'یک نام برای همه‌ی سرورها: نامی که در پروفایل می‌گذاری روی همه‌ی سرورها استفاده می‌شود و دیگر در پنجرهٔ افزودن سرور نام جداگانه نمی‌خواهد',
      'پنجرهٔ افزودن سرور و پنجرهٔ تنظیمات حالا شیشه‌ای (لیکوید گلس) هستند',
      'متن‌های این پنجره‌ها در همهٔ تم‌ها خواناتر شدند',
    ],
    en: [
      'One name for every server: the name you set on your profile is used on all servers, so the add-server window no longer asks for a separate name',
      'The add-server window and the settings window are now liquid glass',
      'Text in these windows is easier to read in every theme',
    ],
  },
  '0.2.69': {
    fa: [
      'صفحهٔ پروفایل بازطراحی شد: همهٔ بخش‌ها حالا شیشه‌ای و براق هستند، مثل صفحهٔ اصلی',
      'تصویر پروفایل دقیقاً داخل قابش جا می‌شود و لبه‌هایش گرد شده‌اند',
      'متن‌ها و دکمه‌های صفحهٔ پروفایل در همهٔ تم‌ها خواناتر شدند',
      'بیوگرافی فقط در بخش «درباره» نشان داده می‌شود و وضعیت فقط در تب پروفایل قابل تغییر است',
    ],
    en: [
      'Profile page redesigned: every block is now liquid glass, like the home page',
      'The profile picture fits exactly inside its frame with rounded corners',
      'Text and buttons on the profile page are easier to read in every theme',
      'The bio shows only in the About section, and the status can be changed only in the Profile tab',
    ],
  },
  '0.2.68': {
    fa: [
      'گیم اورلی اضافه شد: یک پنجرهٔ کوچک و شفاف بالای بازی که اسم کانال و لیست کسانی که توشن را نشان می‌دهد',
      'کسی که حرف می‌زند با نقطهٔ سبز مشخص می‌شود و کسی که میکروفنش خاموش است با آیکن بی‌صدا',
      'از تنظیمات می‌توانی اورلی را روشن کنی و کلیدش را خودت انتخاب کنی؛ کلید باید همراه Ctrl، Alt یا Shift باشد',
      'کلیک‌ها از اورلی رد می‌شوند و جلوی بازی را نمی‌گیرند',
    ],
    en: [
      'Game overlay added: a small transparent window above your game showing the channel name and who is in it',
      'A person who is talking shows a green dot, and a muted person shows a mute icon',
      'Turn the overlay on in Settings and pick its key; the key must include Ctrl, Alt or Shift',
      'Clicks pass through the overlay, so it never blocks the game',
    ],
  },
  '0.2.63': {
    fa: [
      'کنتراست همهٔ ۱۰ تم قبلی بهتر شد تا متن‌های کم‌رنگ و دکمه‌ها راحت‌تر خوانده شوند',
      '۱۰ تم کاملاً جدید اضافه شد: کاغذ کاهی، اسطوخودوس، نعنای تازه، هلوی گرم، سیاه و سفید، یاقوت سرخ، صاعقه‌ی لیمویی، ترمینال سبز، اخگر و سلطنتی',
      'رنگ دکمه‌ی «افزودن سرور» و چند جای دیگر حالا با رنگ هر تم هماهنگ است',
    ],
    en: [
      'Raised the contrast of all 10 existing themes so faint text and buttons read more easily',
      'Added 10 brand-new themes: Paper, Lavender, Fresh mint, Warm peach, Mono, Ruby, Volt lime, Green terminal, Ember and Royal indigo',
      'The "Add server" button and a few other accents now follow each theme\'s own color',
    ],
  },
  '0.2.62': {
    fa: [
      'دکمهٔ اشتراک صفحه به پنل کاربر برگشت، کنار میکروفن و هدست',
      'روی سرور TeamSpeak 6 اشتراک صفحه با خود سرور کار می‌کند و بقیه می‌توانند پخش را ببینند',
      'روی سرور TeamSpeak 3 و 5، دو نفر که هر دو اوا دارند با یک رلهٔ کوچک برای هم پخش می‌کنند',
      'کاربرهایی که با کلاینت معمولی TeamSpeak وصل هستند هیچ چیزی نمی‌بینند و کار عادی‌شان را می‌کنند',
      'آدرس رله در تنظیمات ← پیشرفته وارد می‌شود؛ رله کنار سرور خودت اجرا می‌شود',
    ],
    en: [
      'The screen share button is back in the user panel, next to the microphone and headphones',
      'On a TeamSpeak 6 server the server itself carries the share, and other people can watch it',
      'On TeamSpeak 3 and 5, two people who both run ava share through a small relay',
      'People on a normal TeamSpeak client see nothing and keep their usual flow',
      'The relay address goes in Settings, Advanced; the relay runs next to your own server',
    ],
  },
  '0.2.61': {
    fa: [
      'تنظیم «لیکویید گلس» به بخش ظاهر اضافه شد: می‌توانی بلور و شفافیت شیشه را خودت کم و زیاد کنی',
      'یک نمونهٔ زنده بالای لغزنده‌ها نشان می‌دهد شیشه با مقدارهای انتخابی چه شکلی می‌شود',
      'این مقدارها روی کارت‌های صفحهٔ اصلی، کانال‌ها، اعضا، پنل تنظیمات و صفحهٔ خوش‌آمد اثر می‌گذارند',
    ],
    en: [
      'New "Liquid glass" control in Appearance: you can change the blur and the opacity of the glass',
      'A live sample above the sliders shows how the glass looks with the values you pick',
      'The values apply to the home cards, channels, members, settings panels and the welcome card',
    ],
  },
  '0.2.60': {
    fa: [
      'صفحهٔ پروفایل درست شد: اطلاعات ساختگی حذف شد و همهٔ متن‌ها به زبان برنامه درآمدند',
      'چیدمان دسکتاپ و موبایل اصلاح شد و آواتار و بنر با یک ورودی فایل کار می‌کنند',
      'نام جدید بلافاصله نمایش داده می‌شود و انتخاب وضعیت و حذف عکس درست کار می‌کند',
    ],
    en: [
      'Profile page fixed: made-up information is gone and every text follows the app language',
      'Desktop and phone layouts corrected; the avatar and the banner use one file input each',
      'A new name shows at once, and the status picker and picture removal work as expected',
    ],
  },
  '0.2.59': {
    fa: [
      'صفحهٔ پروفایل بازطراحی شد: بنر، آواتار با هاور، نشان‌ها، آمار، تب‌های نمای کلی/دوستان/تنظیمات با انیمیشن سوییچ، انتخاب وضعیت غنی و ویرایش پروفایل',
    ],
    en: [
      'Profile page redesigned: banner, hover avatar, badges, stats, overview/friends/settings tabs with switch animation, rich status picker and profile editing',
    ],
  },
  '0.2.58': {
    fa: [
      'دکمهٔ اشتراک صفحه از سربرگ کانال به پنل کاربری منتقل شد: کنار میکروفن و هدفون، همان‌جا که در کانال صوتی هستید',
      'وقتی پخش زنده است همان دکمه قرمز می‌شود و با یک کلیک پخش قطع می‌شود؛ تعداد بیننده‌ها روی گوشهٔ دکمه نشان داده می‌شود',
    ],
    en: [
      'The screen share button moved from the channel header to the user panel: next to the microphone and headphones, where you are while in a voice channel',
      'While live the same button turns red and one click stops the stream; the viewer count sits on its corner',
    ],
  },
  '0.2.57': {
    fa: [
      'اشتراک صفحه شبیه دیسکورد اضافه شد: دکمه‌اش در سربرگ کانال کنار جست‌وجوست و روی سرورهای TeamSpeak 6 کار می‌کند',
      'کیفیت (اندازهٔ اصلی، ۱۰۸۰p، ۷۲۰p، ۴۸۰p)، نرخ فریم (۳۰ یا ۶۰) و اشتراک صدا را خودتان انتخاب می‌کنید',
      'موقع پخش، نشان LIVE با تعداد بیننده، درخواست تماشا با اجازه/رد، و صحنهٔ تماشا با دکمهٔ خروج نمایش داده می‌شود',
    ],
    en: [
      'Discord-style screen sharing: its button sits in the channel header, next to search, and works on TeamSpeak 6 servers',
      'You pick the quality (original size, 1080p, 720p, 480p), the frame rate (30 or 60) and whether sound is shared',
      'While live you get a LIVE mark with the viewer count, watch requests to allow or decline, and a stage with a leave button',
    ],
  },
  '0.2.56': {
    fa: [
      'کلید «فشار دادن برای صحبت» دیگر از برنامه‌های دیگر گرفته نمی‌شود: همان کلید هم تایپ می‌شود و هم در بازی‌ها و برنامه‌های دیگر به کار خودش می‌رسد',
      'در ویندوز کلید صحبت فقط شنوده می‌شود؛ نگه‌داشتن آن صحبت می‌کند و فشردن کوتاهش حرف را تایپ می‌کند',
    ],
    en: [
      'The push-to-talk key is no longer taken from other programs: the same key still types and still works in games and other programs',
      'On Windows the talk key is only watched: holding it talks, and a short press types the letter as usual',
    ],
  },
  '0.2.55': {
    fa: [
      'پنجرهٔ «تازه‌ها» و بقیهٔ پنجره‌ها حالا وسط صفحه و روی کل برنامه نمایش داده می‌شوند و صفحهٔ پشتشان تیره و محو است',
      'نوار روشنی که گاهی کنار صفحه می‌ماند از بین رفت',
    ],
    en: [
      'The What\'s new window and other dialogs now sit centred over the whole app, with the page behind dimmed and blurred',
      'Fixed a light strip that sometimes stayed at the side of the window',
    ],
  },
  '0.2.54': {
    fa: [
      'دکمهٔ پروفایل در صفحهٔ اصلی حالا عکس پروفایل شما را نشان می‌دهد',
      'اسم سرور با ایموجی درست نمایش داده می‌شود و سرور بدون اسم، آدرسش را نشان می‌دهد',
      'کلید Escape منوی کارت سرور را می‌بندد',
      'دکمهٔ ذخیرهٔ نام با نام خالی غیرفعال است',
      'چیدمان بالای صفحه: عکس پروفایل و عنوان کنار هم، دکمه‌ها در سر دیگر',
    ],
    en: [
      'The profile button on the home page now shows your profile picture',
      'Server names with emoji display correctly, and a server with no name shows its address',
      'Escape closes the server card menu',
      'The save-name button is disabled for a blank name',
      'Header layout: profile picture and title together, buttons at the other end',
    ],
  },
  '0.2.53': {
    fa: [
      'صفحهٔ اصلی با ظاهر liquid glass بهبود یافت: اورب‌های رنگی، کارت‌ها و پنل‌های شیشه‌ای',
      'دکمهٔ پروفایل بازطراحی شد: آواتار گوشه‌گرد بدون پس‌زمینه و حلقهٔ accent',
      'متن هدر (سرورهای من / تعداد متصل) با تایپوگرافی gradient و pill وضعیت',
    ],
    en: [
      'Home page liquid-glass look improved: coloured orbs, glass cards and panels',
      'Profile button redesigned: rounded-square avatar with no background and an accent ring',
      'Header text (My servers / connected count) with gradient typography and a status pill',
    ],
  },
  '0.2.50': {
    fa: [
      'پیام‌های خصوصی بعد از اتصال دوباره دیگر همه «خوانده‌نشده» نشان داده نمی‌شوند (نشانه‌ی خوانده‌شدن با هویت ثابت هر شخص ذخیره می‌شود)',
      'منشن با نام‌های کوتاه دیگر پیام‌های دیگران را اشتباهی پینگ نمی‌کند؛ «@علی» داخل «@علیرضا» یا آدرس ایمیل منشن حساب نمی‌شود',
      'صدای خروج از کانال کار می‌کند: وقتی از سرور خارج می‌شوی، صدای خروج پخش می‌شود',
      'اگر سیستم کلید میان‌بر «فشار برای صحبت» را رد کند، کلید قبلی از دست نمی‌رود و همان کار می‌کند',
      'ویرایش سرورهایی که با نسخه‌های قدیمی ذخیره شده‌اند دیگر برنامه را خالی نمی‌کند، و نام سرور بدون پورت نمایش داده می‌شود',
    ],
    en: [
      'Private chats are no longer all shown as unread after reconnecting (the read mark is stored under each person\'s stable identity)',
      'Short nicknames no longer trigger false mentions: "@Ali" inside "@Alireza" or an email address is not a mention',
      'The channel leave sound works: it plays when you leave the server',
      'If the system refuses the push-to-talk shortcut, the previous key is restored instead of being lost',
      'Editing servers saved by older versions no longer leaves the window blank, and a server name no longer includes the port',
    ],
  },
  '0.2.49': {
    fa: [
      'متن‌های تنظیمات (میکروفون، اعلان‌ها، میانبرها و…) دیگر از کادر بیرون نمی‌زنند و در صفحه‌ی باریک به خط بعد می‌روند',
      'دکمه‌ی «اتصال» روی کارت سرور اندازه‌ی درست دارد و تعداد کارت‌ها در هر ردیف با اندازه‌ی پنجره تنظیم می‌شود',
      'ارتفاع پنجره‌ی تنظیمات با اندازه‌ی صفحه‌ی نمایش تغییر می‌کند',
    ],
    en: [
      'Settings texts (microphone, notifications, shortcuts and more) no longer stick out of their boxes and wrap on narrow windows',
      'The Connect button on server cards has the right size, and the number of cards per row follows the window size',
      'The settings window height now follows the screen size',
    ],
  },
};
