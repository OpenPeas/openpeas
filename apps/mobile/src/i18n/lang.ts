// System language -> interface language. Six at launch: Simplified Chinese, English, Japanese, Korean, French, Spanish; any other language uses English.
// One each for French and Spanish: France and Canada share fr, Spain and Latin America share es.
export type Lang = 'zh-CN' | 'en' | 'ja' | 'ko' | 'fr' | 'es';

export function langOf(tag: string | undefined): Lang {
  const t = (tag ?? 'en').toLowerCase();
  if (t.startsWith('zh')) return 'zh-CN';
  if (t.startsWith('ja')) return 'ja';
  if (t.startsWith('ko')) return 'ko';
  if (t.startsWith('fr')) return 'fr';
  if (t.startsWith('es')) return 'es';
  return 'en';
}

// French and Spanish month names. Not relying on Intl: Intl data differs across phones, so writing them out is the safest.
const MONTHS: Record<'fr' | 'es', string[]> = {
  fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
};

// Full year-month-day (the "joined account" row in device details). Not relying on Intl; each language's own format.
export function fullDate(ms: number, lang: string): string {
  const d = new Date(ms);
  const [y, m, day] = [d.getFullYear(), d.getMonth() + 1, d.getDate()];
  if (lang.startsWith('zh')) return `${y} 年 ${m} 月 ${day} 日`; // zh-ok
  if (lang.startsWith('ja')) return `${y}年${m}月${day}日`; // zh-ok
  if (lang.startsWith('ko')) return `${y}년 ${m}월 ${day}일`;
  if (lang.startsWith('fr')) return `${day === 1 ? '1er' : day} ${MONTHS.fr[m - 1]} ${y}`;
  if (lang.startsWith('es')) return `${day} de ${MONTHS.es[m - 1]} de ${y}`;
  return d.toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });
}

// Month and day (reset time on the usage sub-page)
export function monthDay(ms: number, lang: string): string {
  const d = new Date(ms);
  const [m, day] = [d.getMonth() + 1, d.getDate()];
  if (lang.startsWith('zh')) return `${m} 月 ${day} 日`; // zh-ok
  if (lang.startsWith('ja')) return `${m}月${day}日`; // zh-ok
  if (lang.startsWith('ko')) return `${m}월 ${day}일`;
  if (lang.startsWith('fr')) return `${day === 1 ? '1er' : day} ${MONTHS.fr[m - 1]}`;
  if (lang.startsWith('es')) return `${day} de ${MONTHS.es[m - 1]}`;
  return d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
}
