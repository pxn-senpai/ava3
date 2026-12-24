"""Second patch round: srtt borrow fix and server-wide chat messages."""
import sys


def replace(path, old, new):
    with open(path, encoding="utf-8") as f:
        s = f.read()
    if new in s:
        print("already patched:", path)
        return
    if old not in s:
        print("pattern not found in", path)
        sys.exit(1)
    s = s.replace(old, new, 1)
    with open(path, "w", encoding="utf-8") as f:
        f.write(s)
    print("patched:", path)


resend = "core/vendor/tsproto/src/resend.rs"
replace(resend, '''\t\tlet now = Instant::now();
\t\tlet mut updated_srtt = false;
\t\tfor (id, tries, sent) in confirmed {
\t\t\tqueue.remove(&id);
\t\t\t// Update srtt if the packet was not resent
\t\t\tif tries == 1 && !updated_srtt {
\t\t\t\tcon.resender.update_srtt(now - sent);
\t\t\t\tupdated_srtt = true;
\t\t\t}
\t\t}
''', '''\t\tlet now = Instant::now();
\t\tlet mut srtt_sample = None;
\t\tfor (id, tries, sent) in confirmed {
\t\t\tqueue.remove(&id);
\t\t\t// Use the first confirmed packet that was not resent for the srtt.
\t\t\tif tries == 1 && srtt_sample.is_none() {
\t\t\t\tsrtt_sample = Some(now - sent);
\t\t\t}
\t\t}
\t\tif let Some(sample) = srtt_sample {
\t\t\tcon.resender.update_srtt(sample);
\t\t}
''')

session = "core/src/session.rs"
replace(session, '''\t\t\t\t\t\t// A server-wide message has no channel of its own. It is shown in the chat of the
\t\t\t\t\t\t// channel we are in, with a label, so it is not lost.
\t\t\t\t\t\tlet to_server = matches!(part.target, TextMessageTargetMode::Server);
\t\t\t\t\t\tlet channel_id = match part.target {
\t\t\t\t\t\t\tTextMessageTargetMode::Channel | TextMessageTargetMode::Server => own_channel,
\t\t\t\t\t\t\t_ => 0,
\t\t\t\t\t\t};''', '''\t\t\t\t\t\t// A server-wide message has no channel of its own. It is stored under channel 0
\t\t\t\t\t\t// and shown in the chat of every channel, with a label.
\t\t\t\t\t\tlet to_server = matches!(part.target, TextMessageTargetMode::Server);
\t\t\t\t\t\tlet channel_id = match part.target {
\t\t\t\t\t\t\tTextMessageTargetMode::Channel => own_channel,
\t\t\t\t\t\t\t_ => 0,
\t\t\t\t\t\t};''')

studio = "app/src/studio/Studio.tsx"
replace(studio,
        "  const chatMessages = pmWith !== null ? active?.privateMessages?.[pmWith] ?? [] : channelId ? active?.messages[channelId] ?? [] : [];",
        """  // Server-wide messages are stored under channel 0. Show them with the chat of every
  // channel, so they stay visible after switching channels and do not belong to one room.
  const chatMessages =
    pmWith !== null
      ? active?.privateMessages?.[pmWith] ?? []
      : channelId
        ? [...(active?.messages[0] ?? []), ...(active?.messages[channelId] ?? [])].sort((a, b) => a.ts - b.ts)
        : [];""")

readme = "README.md"
s = open(readme, encoding="utf-8").read()
s = s.replace("- \u067e\u06cc\u0627\u0645 \u0633\u0631\u0648\u0631\u0633\u0631\u0627\u0633\u0631\u06cc \u0641\u0642\u0637 \u062f\u0631 \u06a9\u0627\u0646\u0627\u0644 \u0641\u0639\u0644\u06cc \u0646\u0634\u0627\u0646 \u062f\u0627\u062f\u0647 \u0645\u06cc\u200c\u0634\u0648\u062f.\n", "")
lines = s.split("\n")
lines = [l for l in lines if "e2e-teamspeak.yml" not in l]
open(readme, "w", encoding="utf-8").write("\n".join(lines))
print("patched:", readme)
