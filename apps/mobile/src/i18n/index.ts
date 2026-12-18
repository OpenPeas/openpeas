// Interface language: follows the system. Six at launch: English, Simplified Chinese, Japanese, Korean, French, Spanish. Traditional Chinese uses Simplified for now.
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'react-native-localize';
import zh from './locales/zh-CN.json';
import en from './locales/en.json';
import ja from './locales/ja.json';
import ko from './locales/ko.json';
import fr from './locales/fr.json';
import es from './locales/es.json';
import { langOf } from './lang';
import { withCount } from './plural';
import { setNumberLang } from '../ui/fmt';
import { setRequestLang } from '../services/api';

i18next.use(initReactI18next).init({
  lng: langOf(getLocales()[0]?.languageTag),
  fallbackLng: 'en',
  resources: {
    'zh-CN': { translation: zh },
    en: { translation: en },
    ja: { translation: ja },
    ko: { translation: ko },
    fr: { translation: fr },
    es: { translation: es },
  },
  interpolation: { escapeValue: false },
});

// Usage numbers follow the interface language (Chinese groups by ten-thousands and hundred-millions)
setNumberLang(i18next.language);
i18next.on('languageChanged', (l) => setNumberLang(l));

// Requests to the account service carry the interface language, so verification-code and sign-in alert emails follow the app's language
setRequestLang(i18next.language);
i18next.on('languageChanged', (l) => setRequestLang(l));

// Plurals: the numbers in copy are all named {{n}}, but i18next only recognizes count. Treat n as count here so call sites need no change.
// The t from useTranslation also ends up calling i18next.t (i18next binds methods on the instance; getFixedT calls this.t).
const t = i18next.t;
i18next.t = ((key: any, opts?: any, ...rest: any[]) => (t as any)(key, withCount(opts), ...rest)) as unknown as typeof i18next.t;

export default i18next;
