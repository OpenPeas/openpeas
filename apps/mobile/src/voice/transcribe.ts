// Transcribe a whole recording to text: relayed through the account service, so the provider's key is not in the app.
// POST /v1/voice/transcribe, with the login token; request body { audio: base64 m4a, format: "m4a", duration_ms, lang }, returns { text }.
// On error throws { status, code, retryAfterSec, timeout }, and the UI writes the reason with errorReason from model.ts. The phone waits at most 75 seconds.
// The dev build can swap in a fake (devPrefs.asr): always returns a fixed text, an empty result, a failure, or is slow.
import * as RNFS from '@dr.pogodin/react-native-fs';
import i18next from 'i18next';
import { API_BASE } from '../services/api';
import { accessToken } from '../services/tokens';
import { TRANSCRIBE_TIMEOUT_MS } from './model';
import { devPrefs } from './prefs';

/** The text the fake recognition always returns (the way someone speaks mixing Chinese and English). */
export const FAKE_TEXT = 'Change the max retry count to 3, then run the chaos test again after the change';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function transcribe(path: string, durationMs: number): Promise<string> {
  const asr = devPrefs.get().asr;
  if (__DEV__ && asr !== 'real') {
    await sleep(asr === 'slow' ? 8000 : 1200);
    if (asr === 'empty') return '';
    if (asr === 'fail') throw { status: 0, code: 'network' };
    return FAKE_TEXT;
  }
  const token = await accessToken();
  if (!token) throw { status: 401, code: 'unauthenticated' };
  const audio = await RNFS.readFile(path, 'base64');
  const lang = (i18next.language || 'en').slice(0, 2);
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, TRANSCRIBE_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/v1/voice/transcribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(__DEV__ ? { 'x-forwarded-proto': 'https' } : {}),
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ audio, format: 'm4a', duration_ms: Math.max(1000, Math.min(120_500, Math.round(durationMs))), lang }),
      signal: ctrl.signal,
    });
  } catch {
    throw timedOut ? { timeout: true } : { status: 0, code: 'network' };
  } finally {
    clearTimeout(timer);
  }
  const body = await res.text().catch(() => '');
  let data: any = {};
  try {
    data = body ? JSON.parse(body) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    throw { status: res.status, code: data?.error?.code ?? 'internal', retryAfterSec: Number(res.headers.get('Retry-After') ?? '') || undefined };
  }
  return typeof data.text === 'string' ? data.text : '';
}
