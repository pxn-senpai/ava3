"""Apply the cumulative ack fix and clean up network noise in vendored tsproto."""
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


# 1. Cumulative ack: an ack confirms all packets up to the acknowledged id.
resend = "core/vendor/tsproto/src/resend.rs"
with open(resend, encoding="utf-8") as f:
    s = f.read()
if "let forward = p_id.wrapping_sub(first.packet_id);" not in s:
    start = s.index("\tpub fn ack_packet(con: &mut Connection, cx: &mut Context, p_type: PacketType, p_id: u16) {")
    end = s.index("\tpub fn ack_ping(con: &mut Connection, p_id: u16) {")
    new_ack = '''\tpub fn ack_packet(con: &mut Connection, cx: &mut Context, p_type: PacketType, p_id: u16) {
\t\tif p_type == PacketType::Ping {
\t\t\tSelf::ack_ping(con, p_id);
\t\t\treturn;
\t\t}

\t\t// An ack confirms all packets up to the acknowledged id, because the
\t\t// other side only acks packets it received in order. Remove every
\t\t// queued packet up to the acknowledged id, not only the packet with
\t\t// the acknowledged id. Otherwise the packets before it stay in the
\t\t// queue and are resent until the connection times out when the other
\t\t// side skips acks (e.g. it acks packet 9 and sends no extra ack for
\t\t// packet 8).
\t\tlet queue = &mut con.resender.full_send_queue[Self::packet_type_to_index(p_type)];
\t\tlet first = match queue.keys().next() {
\t\t\tSome(first) => *first,
\t\t\tNone => return,
\t\t};

\t\t// Distance of the acknowledged id from the oldest unacked packet.
\t\t// Values in the upper half are duplicate acks for packets that were
\t\t// already acknowledged.
\t\tlet forward = p_id.wrapping_sub(first.packet_id);
\t\tif forward >= u16::MAX / 2 + 1 {
\t\t\treturn;
\t\t}
\t\tlet (acked_id, next_gen) = first.packet_id.overflowing_add(forward);
\t\tlet acked = PartialPacketId {
\t\t\tgeneration_id: if next_gen {
\t\t\t\tfirst.generation_id.wrapping_add(1)
\t\t\t} else {
\t\t\t\tfirst.generation_id
\t\t\t},
\t\t\tpacket_id: acked_id,
\t\t};

\t\t// Collect the packets that are confirmed by this ack. There is at least
\t\t// the oldest unacked packet.
\t\tlet mut confirmed = Vec::new();
\t\tfor (id, rec) in queue.iter() {
\t\t\tif *id > acked {
\t\t\t\tbreak;
\t\t\t}
\t\t\tconfirmed.push((*id, rec.id.tries, rec.sent));
\t\t}
\t\tif confirmed.is_empty() {
\t\t\treturn;
\t\t}

\t\tlet now = Instant::now();
\t\tlet mut updated_srtt = false;
\t\tfor (id, tries, sent) in confirmed {
\t\t\tqueue.remove(&id);
\t\t\t// Update srtt if the packet was not resent
\t\t\tif tries == 1 && !updated_srtt {
\t\t\t\tcon.resender.update_srtt(now - sent);
\t\t\t\tupdated_srtt = true;
\t\t\t}
\t\t}

\t\t// Report the highest confirmed packet id.
\t\tlet id = PacketId { packet_type: p_type, part: acked };
\t\tcon.stream_items.push_back(StreamItem::AckPacket(id));

\t\t// Notify the waker that we can send another packet from the send queue.
\t\tcx.waker().wake_by_ref();
\t}

'''
    s = s[:start] + new_ack + s[end:]
    with open(resend, "w", encoding="utf-8") as f:
        f.write(s)
    print("patched:", resend)
else:
    print("already patched:", resend)

# 2. Drop old duplicate packets silently and ack the highest in-order packet.
codec = "core/vendor/tsproto/src/packet_codec.rs"
replace(codec,
        "\t\tlet (in_recv_win, gen_id, cur_next, limit) = con.in_receive_window(p_type, id);",
        "\t\tlet (in_recv_win, gen_id, cur_next, _limit) = con.in_receive_window(p_type, id);")
replace(codec, '''\t\t} else {
\t\t\t// Send an ack for the case when it was lost
\t\t\tif p_type == PacketType::Command || p_type == PacketType::CommandLow {
\t\t\t\tack = true;
\t\t\t\tcon.resender.handle_loss_resend_ack();
\t\t\t}
\t\t\tcon.stream_items.push_back(StreamItem::Error(Error::NotInReceiveWindow {
\t\t\t\tid,
\t\t\t\tnext: cur_next,
\t\t\t\tlimit,
\t\t\t\tp_type,
\t\t\t}));
\t\t}
''', '''\t\t} else {
\t\t\t// Old duplicate packet. It was already received, so send the ack
\t\t\t// for the highest packet received in order again in case the
\t\t\t// previous ack was lost, and drop the packet without a log error.
\t\t\t// Old duplicates are normal on a lossy connection.
\t\t\tif (p_type == PacketType::Command || p_type == PacketType::CommandLow)
\t\t\t\t&& cur_next != 0
\t\t\t{
\t\t\t\tack = true;
\t\t\t\tack_id = Some(cur_next.wrapping_sub(1));
\t\t\t\tcon.resender.handle_loss_resend_ack();
\t\t\t}
\t\t}
''')
replace(codec, '''\t\t\t} else {
\t\t\t\tErr(Error::MaxLengthExceeded("command queue"))
\t\t\t}
''', '''\t\t\t} else {
\t\t\t\t// The packet is far away from the expected id. Drop it instead
\t\t\t\t// of failing the whole connection.
\t\t\t\tOk(vec![])
\t\t\t}
''')

# 3. README: the Linux build is part of release.yml now.
replace("README.md",
        "AppImage \u0644\u06cc\u0646\u0648\u06a9\u0633 (`release-linux.yml`).",
        "AppImage \u0644\u06cc\u0646\u0648\u06a9\u0633 (`release.yml`).")
