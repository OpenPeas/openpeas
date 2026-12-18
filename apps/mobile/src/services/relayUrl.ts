// Relay address check: iOS WebSocket is not governed by ATS, so if the server is misconfigured with ws:// the relay credentials would travel in plaintext.
// Release builds connect only to wss://; dev builds need ws:// to reach a local relay, so it is still allowed there. Pure functions, tested in Node.
export function relayUrlOk(url: string | null | undefined, dev: boolean): boolean {
  if (typeof url !== 'string') return false;
  const u = url.trim();
  if (/^wss:\/\/[^\s/]+/i.test(u)) return true;
  return dev && /^ws:\/\/[^\s/]+/i.test(u);
}
