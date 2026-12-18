// The interface language the user picked: "follow the phone" or one of the six, stored on this phone.
// A pick takes effect immediately (i18next.changeLanguage; screens using useTranslation re-render), no app restart.
// When following the phone, re-check the phone's language on returning to the foreground: if the language was changed in system settings (or set for this app alone), switch on return.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { getLocales } from 'react-native-localize';
import i18next from 'i18next';
import { langOf, type Lang } from './lang';

export type LangChoice = 'system' | Lang;

/** List order; names are written in each language's own script, the same under every interface language. */
export const LANGS: Lang[] = ['en', 'zh-CN', 'ja', 'ko', 'fr', 'es'];
export const LANG_NAMES: Record<Lang, string> = {
  en: 'English',
  'zh-CN': '简体中文', // zh-ok
  ja: '日本語', // zh-ok
  ko: '한국어',
  fr: 'Français',
  es: 'Español',
};

const KEY = 'pp.lang';
let choice: LangChoice = 'system';
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Map the phone's system language to one of the six (English if not among them). */
export function systemLang(): Lang {
  return langOf(getLocales()[0]?.languageTag);
}

function isChoice(v: string | null): v is LangChoice {
  return v === 'system' || (LANGS as string[]).includes(v ?? '');
}

/** The language to use right now. */
export function resolveLang(c: LangChoice = choice): Lang {
  return c === 'system' ? systemLang() : c;
}

async function apply(): Promise<void> {
  const want = resolveLang();
  if (i18next.language !== want) await i18next.changeLanguage(want);
}

/** Read once at startup (await it before drawing the first screen, to avoid flashing the phone's language first). */
export function loadLangChoice(): Promise<void> {
  if (!loaded) {
    loaded = (async () => {
      try {
        const v = await AsyncStorage.getItem(KEY);
        if (isChoice(v)) choice = v;
      } catch {
        // Unreadable: follow the phone
      }
      await apply();
      AppState.addEventListener('change', (s) => {
        if (s === 'active' && choice === 'system') void apply();
      });
    })();
  }
  return loaded;
}

export function langChoice(): LangChoice {
  return choice;
}

export async function setLangChoice(c: LangChoice): Promise<void> {
  choice = c;
  await apply();
  listeners.forEach((f) => f());
  await AsyncStorage.setItem(KEY, c).catch(() => {});
}

export function onLangChoice(f: () => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}
