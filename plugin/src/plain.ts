// The line CouchShip adds to each window's system prompt:
// commands that wait for the person's OK are described in plain words, because that
// description is the heading of the card on their phone and Mac. English: it is read by the model,
// which writes the description in the person's language.

export const PLAIN_SECTION_ID = 'couchship:plain-descriptions'

export const PLAIN_TEXT = [
  '# Command descriptions the user approves elsewhere',
  'The user may approve your tool calls from the CouchShip app on their phone or Mac, where the Bash `description` is the heading they decide on.',
  'Write every Bash `description` as one plain sentence someone who does not write code understands, in the user\'s language: what it does and why it is needed now (for example "Bring the latest main from the server into this branch so the merge has no surprises").',
  'Do not put command names, flags or long paths in it.',
].join('\n')

/** The sections with ours added last (session side), once. */
export function withPlain<T extends { id: string; text: string; scope?: string }>(
  sections: readonly T[],
): (T | { id: string; text: string; scope: 'session' })[] {
  if (sections.some((s) => s.id === PLAIN_SECTION_ID)) return [...sections]
  return [...sections, { id: PLAIN_SECTION_ID, text: PLAIN_TEXT, scope: 'session' as const }]
}
