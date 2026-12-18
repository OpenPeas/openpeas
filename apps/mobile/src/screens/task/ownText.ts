// What the "you said" bubble shows: your own words; what CouchShip sends to Claude for a button it pressed for you is the English original (APP_BUTTONS in the computer core, say on the merged card),
// here it is written as the label of the button you pressed (the English shown on the card for Claude). What you typed on the computer yourself stays as is. Same set on the Mac (ProcessTimeline.swift shownText).
type Tr = (key: string, opts?: Record<string, unknown>) => string;

export function ownText(m: { who: string; via?: string | null; text: string }, tr: Tr): string {
  if (m.who !== 'you' || m.via !== 'phone') return m.text;
  if (m.text === 'Go ahead and commit these changes.') return tr('pane.closingAppCommit');
  if (m.text === 'Go ahead and open a pull request for this branch.') return tr('pane.closingAppPr');
  if (m.text === 'Go ahead and merge this branch into the main branch.') return tr('pane.closingAppMerge', { main: 'main' });
  // The "In this window" and "No need" buttons tapped on the "suggest a new task" card (the computer core engine_proposal.rs proposal_say original text)
  const here = /^From (?:their phone|this Mac|their phone or Mac) \((?:CouchShip|OpenPeas)\), the user picked "Do it here" for the new task you offered, "([\s\S]*?)": /.exec(m.text);
  if (here) return tr('pane.proposalSaidHere', { title: here[1] });
  const drop = /^From (?:their phone|this Mac|their phone or Mac) \((?:CouchShip|OpenPeas)\), the user said the new task you offered, "([\s\S]*?)", is not needed/.exec(m.text);
  if (drop) return tr('pane.proposalSaidDrop', { title: drop[1] });
  const x = /^Merge \S+ into (\S+)\.$/.exec(m.text);
  return x ? tr('pane.closingAppMerge', { main: x[1] }) : m.text;
}

/**
 * The English the computer appends after your line for Claude to see ("I sent a file from my phone: …", "I put a file in for you: …"):
 * these lines are not shown in the UI; the file name is split out and drawn as a thumbnail or file name instead.
 * When a new task carries images the computer appends the file's full path after the first sentence (same set as the Mac new-task page, crate inbox::words_with_files).
 */
const FILE_HINT = /^(?:I sent a file from my phone|I put a file in for you): (\S+?)(?: \(|\s|$)/;
/** The "which file did not upload" written after the first sentence when the computer opens the window anyway after 60 seconds without all arriving (the computer decides the exact words, here we only roughly recognize: mentions the phone, did not arrive) */
const MISSING_HINT = /\bphone\b[\s\S]*\b(?:did ?n[o']t|could ?n[o']t|never|not)\b[\s\S]*\b(?:arrive|arrived|come through|reach|received)\b/i;
const FILE_NAME = /[^\s/:"'()]+\.[A-Za-z0-9]{2,5}\b/g;
export function splitSentFiles(text: string): { words: string; files: string[]; missing: string[] } {
  const files: string[] = [];
  const missing: string[] = [];
  const keep: string[] = [];
  for (const para of text.split(/\n{2,}/)) {
    const x = FILE_HINT.exec(para.trim());
    if (x) files.push(x[1].split('/').pop() ?? x[1]);
    else if (MISSING_HINT.test(para)) missing.push(...(para.match(FILE_NAME) ?? []).map((n) => n.replace(/\.$/, '')));
    else keep.push(para);
  }
  return files.length || missing.length ? { words: keep.join('\n\n').trim(), files, missing } : { words: text, files, missing };
}
