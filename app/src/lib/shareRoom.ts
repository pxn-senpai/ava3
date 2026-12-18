// The screen-share room of a channel. Every person on the same server and channel must get the
// same key, so it comes from the server's address and port, never from anything private to one computer.
export function shareRoomKey(address: string, port: number, channelId: number): string {
  return `${address.trim().toLowerCase()}:${port}#${channelId}`;
}
