// Fake relay connection: does not go online; tests push messages in themselves.
export const fake: { o: any; sent: string[] } = { o: null, sent: [] };
export function openLink(o: any) {
  fake.o = o;
  return { publish: (_t: string, p: string) => (fake.sent.push(p), true), close: () => {}, connected: () => true, wake: () => {} };
}
