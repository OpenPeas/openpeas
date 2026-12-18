// For tests: check a request sent by the phone against the server real field list (services/account/src/http-input.ts).
import assert from 'node:assert/strict';
import { checkInput, INPUT } from '../../../../services/account/src/http-input.ts';

/** The real server first replaces person ids with its own account ids and then checks the fields (people/ids.ts); the signed fields that must be handed to other servers unchanged are not replaced (same as VERBATIM in ids.ts) */
const VERBATIM = new Set(['device_list', 'identity', 'envelope', 'record', 'records', 'home', 'was', 'person']);
const swap = (v: unknown): unknown =>
  typeof v === 'string'
    ? /^ps_[a-z2-7]{32}$/.test(v)
      ? 'a_0123456789abcdef01234567'
      : v
    : Array.isArray(v)
      ? v.map(swap)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, VERBATIM.has(k) ? x : swap(x)]))
        : v;
const local = (v: unknown) => (v === undefined ? v : swap(JSON.parse(JSON.stringify(v))));

/** Which entry of the list the path matches, then check path parameters, query parameters and body as the server does */
export function checkRequest(method: string, path: string, body?: unknown): void {
  const [p, qs] = path.split('?');
  const parts = p.split('/');
  const url = Object.keys(INPUT).filter((k) => k.startsWith(`${method} `)).map((k) => k.slice(method.length + 1)).filter((u) => {
    const w = u.split('/');
    return w.length === parts.length && w.every((x, i) => x.startsWith(':') || x === parts[i]);
  }).sort((a, b) => a.split(':').length - b.split(':').length)[0];
  assert.ok(url, `the server has no ${method} ${p}`);
  const params = Object.fromEntries(url.split('/').flatMap((x, i) => (x.startsWith(':') ? [[x.slice(1), decodeURIComponent(parts[i])]] : [])));
  checkInput({ method, routeOptions: { method, url }, params: local(params), query: Object.fromEntries(new URLSearchParams(qs ?? '')), body: /^\/v1\/people\/(device-list|identity)$/.test(url) ? body : local(body) } as never);
}
