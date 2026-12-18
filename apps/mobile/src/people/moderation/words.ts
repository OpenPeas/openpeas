// Local offensive-word list (to pass Apple 1.2 / Google user-generated-content moderation):
// what others send is covered first if it hits, with "tap to view". Compared on the phone only and never sent out; the server cannot see the content.
// [Self-compiled, not tested in practice] the technical plan called for a .txt, but Metro does not bundle .txt by default, so it is a .ts. The words are a small set made by this package from common profanity, sexual innuendo and threats,
// better few than many (a false cover hides a normal message); to switch to an official list later, only WORDS changes.
// Comparison: Latin letters are compared as whole words (so "ass" inside "class" does not hit), CJK by containment; first lowercase, full-width to half-width, and remove spaces and symbols in between.

const LATIN: string[] = [
  // en
  'fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'bullshit', 'bitch', 'cunt', 'dick', 'cock', 'pussy', 'asshole', 'slut', 'whore', 'bastard', 'nigger', 'faggot', 'retard', 'rape', 'porn', 'nudes',
  'kill yourself', 'kys',
  // fr
  'putain', 'connard', 'connasse', 'salope', 'encule', 'enculé', 'pute', 'merde', 'nique ta mere', 'ta gueule',
  // es
  'puta', 'puto', 'pendejo', 'cabron', 'cabrón', 'gilipollas', 'coño', 'mierda', 'chinga', 'verga', 'maricon', 'maricón',
];
const CJK: string[] = [
  // zh
  '傻逼', '傻b', '煞笔', '操你', '草泥马', '你妈的', '他妈的', '去死', '贱人', '婊子', '妓女', '鸡巴', '屌', '肏', '强奸', '约炮', '裸照', '色情', // zh-ok Chinese word list
  // ja
  '死ね', 'しね', 'くたばれ', 'ちんこ', 'まんこ', 'セックス', 'ヤリマン', 'クソ野郎', 'レイプ',
  // ko
  '씨발', '시발', 'ㅅㅂ', '병신', '개새끼', '좆', '보지', '자지', '꺼져', '강간',
];

export const WORDS = { latin: LATIN, cjk: CJK };

/** Full-width to half-width, lowercase */
function norm(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}
/** When comparing CJK, remove the spaces and punctuation between characters (e.g. two characters separated by a space or *) */
const squeeze = (s: string) => s.replace(/[\s\p{P}\p{S}_]+/gu, '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const latinRe = new RegExp(`(^|[^\\p{L}\\p{N}])(${LATIN.map((w) => esc(norm(w)).replace(/ /g, '[\\s\\p{P}]*')).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'u');
const cjkWords = CJK.map((w) => squeeze(norm(w)));

/**
 * The word list and comparison carried in the small notification directory (iOS notification extension, Android push receiver; a hit on the lock screen falls back to "{name} sent a message").
 * The comparison is identical in three places (here, NotificationService.swift, PeopleNotify.kt): first NFKC and lowercase;
 * Latin: treat everything that is not a letter or digit as a separator, split into words, join with one space, add one space at both ends, and check whether it contains " word ";
 * for multi-word phrases also check the run-together form (e.g. "killyourself"); CJK: remove whitespace, punctuation and symbols, then check containment.
 */
export type MaskWords = { latin: string[]; cjk: string[] };
const tokens = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
export function catalogWords(): MaskWords {
  return { latin: LATIN.map((w) => tokens(norm(w)).join(' ')).filter(Boolean), cjk: cjkWords.filter(Boolean) };
}
export function maskHit(w: MaskWords | undefined, text: string): boolean {
  if (!w || !text) return false;
  const n = norm(text);
  const padded = ` ${tokens(n).join(' ')} `;
  // a multi-word phrase is also recognized run together ("killyourself"), consistent with shouldMask
  if (w.latin.some((x) => x && (padded.includes(` ${x} `) || (x.includes(' ') && padded.includes(` ${x.replace(/ /g, '')} `))))) return true;
  const sq = squeeze(n);
  return w.cjk.some((x) => x && sq.includes(x));
}

/** Whether to cover it first */
export function shouldMask(text: string): boolean {
  if (!text) return false;
  const n = norm(text);
  if (latinRe.test(n)) return true;
  const sq = squeeze(n);
  return cjkWords.some((w) => w && sq.includes(w));
}
