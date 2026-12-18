// Shared by integration tests (only for *.integration.test.ts, not part of the app): which local backend to connect to, and each test file counts as a separate client.
// - Only PP_API is honoured: if not set the whole thing is skipped, and it does not default to 8090 (another dev-stack may be running there, on a different branch).
// - Each test process adds a random X-Forwarded-For to its requests (dev-stack sets TRUSTED_PROXIES=127.0.0.1):
//   rate limiting is per IP, so several files running concurrently or several runs in a row do not trip rate_limited on each other. This only simulates "different phones coming from different networks";
//   the rate-limit rules themselves are not loosened.
export const PP_API = process.env.PP_API ?? '';
export const NO_API = PP_API ? false : 'PP_API is not set (start services/account/scripts/dev-stack.sh and set it to its address)';

const ip = `10.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}.${1 + ((Math.random() * 250) | 0)}`;
const orig = globalThis.fetch;
globalThis.fetch = ((input: any, init: any = {}) => {
  const url = String(typeof input === 'string' ? input : input?.url ?? input);
  if (!PP_API || !url.startsWith(PP_API)) return orig(input, init);
  const headers = new Headers(init.headers ?? {});
  if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', ip);
  return orig(input, { ...init, headers });
}) as typeof fetch;
