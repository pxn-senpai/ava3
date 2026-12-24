# یادداشت پروتکل TeamSpeak 6

این یادداشت چیزهایی است که روی **TeamSpeak Server 6.0.0-beta15.1** (لینوکس، ۱۸ دسامبر ۲۰۲۶) خودمان دیدیم یا از منابع عمومی جمع کردیم. هر مورد با «دیده‌شده» (روی سرور واقعی تست شد) یا «گزارش‌شده» (منبع دوم) مشخص شده است.

سرور آزمایشی را می‌شود بدون نصب روی لینوکس اجرا کرد:

```shell
curl -L -o ts6.tar.xz https://github.com/teamspeak/teamspeak6-server/releases/download/v6.0.0-beta15.1/teamspeak6-server-linux-amd64.tar.xz
tar xJf ts6.tar.xz
TSSERVER_LICENSE_ACCEPTED=accept \
TSSERVER_QUERY_HTTP_ENABLED=1 \
TSSERVER_QUERY_HTTP_PORT=10080 \
TSSERVER_QUERY_ADMIN_API_KEY=<test-key> \
./tsserver
```

## اتصال صوتی (پروتکل کلاینت TS3)

- **دیده‌شده در beta15.1 با پیاده‌سازی خودمان (`core/ts6`):** هندشیک کامل شد و سرور `initserver` را برگرداند. ترتیب دقیق:
  1. `Init0` ← `Init1`، `Init2` ← `Init3`، سپس `Init4` که فرمان `clientinitiv alpha=... omega=... ot=1 ip` را داخل خود دارد.
  2. پاسخ سرور `initivexpand2` است (بسته‌ی `Command` با شناسه‌ی ۰ و ۱، تکه‌تکه و با کلید ثابت fake رمزنگاری شده). مجوز داخل `l` (نوع بلوک ۸ برای TS6)، امضا با `proof` و کلید `omega` بررسی می‌شود.
  3. کلاینت `clientek ek=... proof=...` را با شناسه‌ی ۱ می‌فرستد. شناسه‌ی ۱ از سمت کلاینت و شناسه‌ی ۰ برای اولین `Ack` کلاینت با کلید fake رمز می‌شوند.
  4. سرور `clientek` را با یک بسته‌ی `Ack` عادی تأیید می‌کند؛ **`initserver` بعد از `clientinit` می‌آید، نه بلافاصله بعد از `clientek`**.
  5. در `clientinit` فرستادن `client_key_offset=<counter هویت>` لازم است؛ بدون آن سرور خطای ۵۱۹ (`could not validate client identity`) می‌دهد. `client_version_sign` و `client_version` هم باید یک جفت معتبر باشند وگرنه خطای ۵۲۵ (`client is modified`).
  6. بعد از `initserver` سرور `channellist`، `notifycliententerview`، `notifychannelgrouplist` و `notifyservergrouplist` را می‌فرستد.
- **نکته‌ی هدر:** در `InPacket` بایت‌های associated data برای رمزنگاری در بسته‌های S2C فقط `data[8..11]` (شناسه + نوع) و در C2S برابر `data[8..13]` (شناسه + client id + نوع) است.

- **دیده‌شده / گزارش‌شده:** سرور TS6 همان مسیر TS3 را روی UDP 9987 جواب می‌دهد. کلاینت TS3 با زنجیره‌ی مجوز `initivexpand2` و بلوک مجوز سرور TS5/TS6 (نوع ۸) وصل می‌شود. `tsproto` در `core/vendor/tsproto` همین نوع ۸ را پشتیبانی می‌کند.
- **گزارش‌شده:** شناسه‌ی یکتا (`client_unique_identifier`) در TS3 برابر `base64(SHA1(omega))` (۲۸ کاراکتر) و در TS6 برابر `base64(SHA256(omega))` (۴۴ کاراکتر) است. یعنی یک هویت روی TS3 و TS6 دو شناسه‌ی متفاوت می‌گیرد.
- **گزارش‌شده:** فیلدهای تازه‌ی TS6 در پیام‌های کتاب: `virtualserver_address` و `virtualserver_version_sign` در `initserver`، و `client_is_streaming` در `initserver` و `notifycliententerview`.
- **گزارش‌شده:** سختی معمای Init1 در بتا ۱۳ به سطح محافظت سرور وابسته شد.

## ServerQuery روی TeamSpeak 6

- **دیده‌شده:** پورت خام TCP 10011 وجود ندارد. WebQuery روی HTTP 10080 (و HTTPS 10443) و SSH روی 10022 هستند. در اجرای بالا فقط 9987/udp، 10080/tcp، 30033/tcp و 22022/tcp باز بودند.
- **دیده‌شده:** WebQuery با درخواست `POST /<serverId>/<command>` با بدنه‌ی JSON و هدر `x-api-key` کار می‌کند. `serverId=0` به کل نمونه آدرس می‌دهد (`POST /0/version`) و `POST /version` هم همان را می‌دهد. `GET /1/channellist?-topic&-icon` هم کار می‌کند.
- **دیده‌شده:** پاسخ JSON است: `{"body":[{"key":"value",...}], "status":{"code":0,"message":"ok"}}`. خطای HTTP همیشه با `status.code` مشخص است، نه کد HTTP:
  - `200` + `code=0`: موفق.
  - `200` + `code=1281` (`database empty result set`): لیست خالی است؛ خطا نیست (مثلاً `banlist` روی سرور تازه).
  - `200` + `code=2568` با `failed_permission`: دسترسی کم است.
  - `400` + `code=1538` (`extra_message: unknown command`): دستور ناشناخته (مثلاً `setupstream` یا `requeststreaminfo` روی WebQuery).
  - `400` + `code=7`: سرور مجازی وجود ندارد.
  - `401` + `code=5122` (`extra_message: invalid api key`): کلید غلط.
  - بدون کلید: دسترسی مهمان (بتا ۱۳ به بعد). `clientlist` مهمان مثلاً `2568` با `failed_permission: b_virtualserver_client_list` می‌دهد.
- **دیده‌شده:** سرور `Connection: close` می‌دهد و `Content-Length` ندارد؛ بدنه تا بسته شدن اتصال خوانده می‌شود.
- **دیده‌شده:** پرچم‌ها در WebQuery کلید JSON با مقدار خالی هستند: `{"sgid":"4","-permsid":""}`. بدون `-permsid`، `servergrouppermlist` فقط `permid` می‌دهد.
- **دیده‌شده:** `channelcreate` روی WebQuery ردیف `{"cid":"2"}` برمی‌گرداند.
- **گزارش‌شده:** `login`، `use`، `quit`، `help`، `servernotifyregister` و همه‌ی `ft*` روی WebQuery نیستند (خطای out of scope / unknown command). برای انتقال فایل و رویدادها SSH لازم است.
- **دیده‌شده:** دستورهای استریم (`setupstream`، `requeststreaminfo`) روی WebQuery جواب `1538 unknown command` می‌دهند؛ این‌ها فقط روی کانال فرمان کلاینت صوتی هستند.

### تفاوت نوع گروه‌ها

- **دیده‌شده در beta15.1:** شماره‌ی نوع گروه در `servergrouplist` برعکس TS3 است:
  - `0` = گروه عادی (`Server Admin`، `Normal`، `Guest`)
  - `1` = قالب (Template)
  - `2` = گروه کوئری (`Guest Server Query`، `Admin Server Query`)
  - در TS3 عدد `0` قالب و `1` عادی است. کدی که برای TS3 روی `type == 1` فیلتر می‌کند، در TS6 همه‌ی گروه‌های واقعی را از دست می‌دهد.

## فیلدهای تازه‌ی serverinfo

- **دیده‌شده در beta15.1:**
  - `virtualserver_version = 6.0.0-beta15.1 [Build: 1797521558]`
  - `virtualserver_address` (در این اجرا خالی)
  - `virtualserver_version_sign` (امضای نسخه)
  - `virtualserver_capability_extensions = FILETIME,STREAM_P2P` (در سرور با S3 هم احتمالاً `s3` اضافه می‌شود؛ گزارش‌شده)
  - `virtualserver_min_client_version = 1560850141`

## اشتراک صفحه (Streams)

- **گزارش‌شده:** انتقال تصویر WebRTC نظیر‌به‌نظیر است و سرور فقط سیگنالینگ را رد می‌کند. STUN روی `turn.teamspeak.com` و `turn2.teamspeak.com`، پورت‌های رسانه UDP 49152–65535، حداکثر ۱۰ مگابیت بر ثانیه، فقط برای اعضای همان کانال.
- **گزارش‌شده:** کدک‌ها: ویدیو VP8/VP9/AV1/H.264، صدا Opus 48kHz استریو. نوع استریم: `1 none, 2 camera, 3 screen, 4 window, 5 existing session, 6 voice`.
- **دیده‌شده:** دستورهای متنی روی کانال فرمان کلاینت: `setupstream name type bitrate accessibility mode viewer_limit audio`، `joinstreamrequest id clid msg is_remove`، `respondjoinstreamrequest id clid msg offer decision`، `streamsignaling id clid json`، `stopstream id reason`، `removeclientfromstream id clid reason`، `requeststreaminfo clid`، `updatestream id ...`.
- **دیده‌شده:** پاسخ‌ها: `notifystreamstarted` (برای استریمر با `return_code`، برای بقیه بدون آن)، `notifystreamstopped`، `notifystreaminfo` (پاسخ `requeststreaminfo`؛ استریم‌هایی که قبل از ورود ما شروع شده‌اند را هم می‌دهد)، `notifyjoinstreamrequest`، `notifyrespondjoinstreamrequest`، `notifystreamsignaling`، `notifystreamclientjoined`، `notifystreamclientleft`، `notifystreamupdated`، و `notifyclientupdated client_is_streaming=1`.
- **گزارش‌شده:** سرور SDP و JSON سیگنالینگ را بدون تغییر رد می‌کند. کاندیدهای ICE با `{"cmd":"iceCandidate","args":{"candidate","sdpMid","sdpMLineIndex"}}` جابه‌جا می‌شوند.

## انتقال فایل S3

- **دیده‌شده در رشته‌های باینری سرور beta15.1:** نام دستورها `s3ft_getpresignedurl`، `s3ft_list_files`، `s3ft_deletefile`، `s3ft_deletefiles`، `s3ft_renamefile`، `s3ft_renamefiles` و رویدادهای `notify_s3ft_file_list`، `notify_s3ft_delete`، `notify_s3ft_rename`، `notify_s3ft_upload_done`.
- **گزارش‌شده:** سرور با S3 در `serverinfo` پسوند `s3` را در `virtualserver_capability_extensions` نشان می‌دهد و پاسخ‌های S3 با نامی دارای زیرخط و `return_code` می‌آیند.
