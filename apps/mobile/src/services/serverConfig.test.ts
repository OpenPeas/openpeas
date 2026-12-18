// The server config is used from memory for at most 5 minutes: after that it is fetched again, and if the fetch fails the old one keeps being used; switching server fetches again immediately.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as any).__DEV__ ??= false;
const { getServerConfig, refreshServerConfig, setApiBase, SERVER_CONFIG_TTL_MS } = await import('./api.ts');

function stubFetch(answers: (Record<string, unknown> | 'down')[]) {
  const calls: string[] = [];
  const real = globalThis.fetch;
  (globalThis as any).fetch = async (url: string) => {
    calls.push(String(url));
    const a = answers.length > 1 ? answers.shift()! : answers[0];
    if (a === 'down') throw new TypeError('Network request failed');
    return new Response(JSON.stringify(a), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore: () => ((globalThis as any).fetch = real) };
}
const conf = (relay: string) => ({ schema: 1, name: 't', relay_url: relay, login_methods: ['email'], downloads: {} });

test('within 5 minutes the remembered copy is used; after that it is fetched again and a changed relay address is picked up', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const f = stubFetch([conf('wss://a'), conf('wss://b')]);
  try {
    setApiBase('https://one.example');
    assert.equal((await getServerConfig()).relay_url, 'wss://a');
    mock.timers.tick(SERVER_CONFIG_TTL_MS - 1);
    assert.equal((await getServerConfig()).relay_url, 'wss://a');
    assert.equal(f.calls.length, 1, 'fetched only once within 5 minutes');
    mock.timers.tick(1);
    assert.equal((await getServerConfig()).relay_url, 'wss://b', 'after 5 minutes: the new address is fetched');
    assert.equal(f.calls.length, 2);
  } finally {
    f.restore();
    mock.timers.reset();
  }
});

test('after 5 minutes but the fetch fails (offline): keep using the old copy without error; error only when there is no copy at all', async () => {
  mock.timers.enable({ apis: ['Date'], now: 2_000_000 });
  const f = stubFetch([conf('wss://a'), 'down']);
  try {
    setApiBase('https://two.example');
    assert.equal((await getServerConfig()).relay_url, 'wss://a');
    mock.timers.tick(SERVER_CONFIG_TTL_MS + 1);
    assert.equal((await getServerConfig()).relay_url, 'wss://a', 'offline: the old one is still used');
    setApiBase('https://three.example'); // server switched: the old one must not be used any more
    await assert.rejects(() => getServerConfig());
  } finally {
    f.restore();
    mock.timers.reset();
  }
});

test('what refreshServerConfig fetched also counts as a fresh copy', async () => {
  mock.timers.enable({ apis: ['Date'], now: 3_000_000 });
  const f = stubFetch([conf('wss://a'), conf('wss://b'), conf('wss://c')]);
  try {
    setApiBase('https://four.example');
    await getServerConfig();
    mock.timers.tick(SERVER_CONFIG_TTL_MS - 10);
    assert.equal((await refreshServerConfig()).relay_url, 'wss://b');
    mock.timers.tick(1_000);
    assert.equal((await getServerConfig()).relay_url, 'wss://b', 'just refreshed, so no new fetch');
    assert.equal(f.calls.length, 2);
  } finally {
    f.restore();
    mock.timers.reset();
  }
});

test('when our server still reports the old name, the UI shows the new name; a name chosen by a self-hosted server is left as is', async () => {
  const f = stubFetch([{ ...conf('wss://a'), name: 'CouchShip' }, { ...conf('wss://b'), name: 'Acme CouchShip' }]);
  try {
    setApiBase('https://renamed.example');
    assert.equal((await getServerConfig()).name, 'OpenPeas');
    assert.equal((await refreshServerConfig()).name, 'Acme CouchShip');
  } finally {
    f.restore();
  }
});
