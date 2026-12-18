/* global globalThis, print */
// The few things missing from the command-line version of the phone engine (Hermes), filled in with the minimum.
const g = globalThis; g.window = g; g.self = g; g.process = { env: { NODE_ENV: 'development' }, on() {}, nextTick: (f) => Promise.resolve().then(f) };
g.say = (...a) => print(a.map(String).join(' ')); g.warns = new Map();
g.console = { log() {}, info() {}, debug() {} }; g.console.warn = g.console.error = (...a) => { const s = a.map(String).join(' ').slice(0, 240); g.warns.set(s, (g.warns.get(s) || 0) + 1); };
g.IS_REACT_ACT_ENVIRONMENT = true; g.crypto = { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (Math.random() * 256) | 0; return a; } };
g.setInterval = () => 1; g.clearInterval = () => {}; g.fetch = () => Promise.reject(new Error('Network request failed')); g.URL = g.URL || function (u) { this.href = u; };
g.AbortController = g.AbortController || function () { this.signal = {}; this.abort = () => {}; }; g.performance = g.performance || { now: () => Date.now() };
g.MessageChannel = function () { const a = { onmessage: null }; this.port1 = a; this.port2 = { postMessage: (data) => setTimeout(() => a.onmessage && a.onmessage({ data }), 0) }; };
