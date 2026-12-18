// Only for older computers: cores before 2026-12-12 (ask_send.rs, ask_take.rs) had some fixed lines in Chinese only, sent to the phone as is.
// New computers write them in my phone's language and send them already translated (core clone/words_ask.rs, the six-language table), so nothing here matches and the text is left as is. Don't add new lines here.
// When the phone is not in Chinese, these are swapped for the UI language; anything unrecognised (written by the clone itself) is left as is. In Chinese nothing is changed. Pure functions, tested in Node (coreSaid.test.ts).
type Tr = (key: string, opts?: Record<string, unknown>) => string;

const K = (k: string) => `ask.core.${k}`;
/** The last line appended to that note (ask_files.rs PICTURE_NOTE) */
const PICTURE = '图我没看，你点开看一眼'; // zh-ok
/** One whole line; the bracketed groups are a, b in order */
const SAID: [RegExp, string][] = [
  [/^图我没看，你点开看一眼$/, K('picture')], // zh-ok
  [/^照对方写的和附的对过，这条做到了$/, K('checkedOk')], // zh-ok
  [/^和这条要的不一样$/, K('notSame')], // zh-ok
  [/^还说不清行不行$/, 'ask.unknownOnly'], // zh-ok
  [/^没写做在哪、怎么试的，也没附能对的文字$/, K('noBasis')], // zh-ok
  [/^没写做在哪，对不上是哪个东西$/, K('noWhere')], // zh-ok
  [/^没写怎么试的$/, K('noHow')], // zh-ok
  [/^只说「(.+)」，没写怎么试的、看到了什么$/s, K('onlySaid')], // zh-ok
  [/^没办成，点一下重试$/, 'ask.readFailed'], // zh-ok
  [/^还在办，办完会告诉你$/, K('stillOn')], // zh-ok
  [/^电脑上的 (?:CouchShip|OpenPeas) 要更新以后才行$/, 'ask.pcOld'], // zh-ok
  [/^(.+)刚改了要求，再看一眼$/, K('theyChanged')], // zh-ok
  [/^要交的这份刚换过，再看一眼$/, K('deliveryChanged')], // zh-ok
  [/^这件事不在这台电脑上$/, K('notOnThisPc')], // zh-ok
  [/^这件事归你另一台电脑做$/, K('otherPc')], // zh-ok
  [/^这一步已经过了，刷新看看现在到哪了$/, K('stepPassed')], // zh-ok
  [/^那个项目不在这台电脑上了，换一个$/, K('projectGone')], // zh-ok
  [/^先选交给哪个窗口$/, K('pickWindow')], // zh-ok
  [/^(?:那个|原来那个)任务不在这台电脑上了(?:，等你点了再开工)?$/, K('taskGone')], // zh-ok
  [/^你把(.+)从那个任务里移除了，这一件等你点了再开工$/, K('removedWaits')], // zh-ok
  [/^拆出来的这一件和原来剩下的那几条对不上，等你看过再开工$/, K('splitOff')], // zh-ok
  [/^有两个项目都叫 (.+)，选一下开在哪一个$/, K('twoProjects')], // zh-ok
  [/^这个项目没法单独复制一份来改，会直接改到你的文件，等你点了再开工$/, K('noCopy')], // zh-ok
  [/^(.+)托付的事今天没等你点就开工了 (\d+) 件，这一件等你点$/, K('startsFull')], // zh-ok
  [/^今天照(.+)说的改了 (\d+) 次了，(?:又有新的要求，)?先停下，等你看$/, K('reworksFull')], // zh-ok
];

export function coreSaid(x: string, tr: Tr): string;
export function coreSaid(x: string | undefined, tr: Tr): string | undefined;
export function coreSaid(x: string | undefined, tr: Tr): string | undefined {
  if (!x) return x;
  // Chinese UI: the computer's original wording is exactly this, leave it alone (for other languages, see what this line translates to)
  if (tr(K('picture')) === PICTURE) return x;
  const s = x.trim();
  for (const [re, key] of SAID) {
    const m = re.exec(s);
    if (m) return tr(key, { a: m[1], b: m[2] });
  }
  // "<text>. <picture note>": the first half is recognised separately
  if (s.endsWith(PICTURE)) {
    const head = s.slice(0, -PICTURE.length).replace(/[。.；;\s]+$/, '');
    return head ? tr(K('both'), { a: coreSaid(head, tr), b: tr(K('picture')) }) : tr(K('picture'));
  }
  return x;
}
