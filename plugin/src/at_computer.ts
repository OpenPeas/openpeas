// "To do at your computer" (a paragraph of its own in the conversation + a card): the
// person often works from the phone, and some steps can only be done at the computer (a password
// typed into a prompt here, a sign-in in this computer's browser, a system dialog to click). In a
// turn the phone's words started, Claude is told so in a note to it put in just before those words
// (`$.session.append`, a reminder the person does not see as typed). Not in the system prompt: a
// section that comes and goes with each turn would re-send the whole conversation uncached. Not as
// `prompt.submit` context: a plugin's own hooks do not see the words it hands in itself (measured
// with `claude plugin test`, 2026-12-08). Claude says such a step in a paragraph of its own and registers it with CouchShip's own tool, which
// the core shows as a card on the phones and the Mac until the window works again.
// English: it is read by the model, which writes the paragraph in the person's language.

/** The tool's short name; the model calls it as `mcp__couchship__at_computer`. */
export const AT_COMPUTER_TOOL_NAME = 'at_computer'
export const AT_COMPUTER_TOOL = `mcp__couchship__${AT_COMPUTER_TOOL_NAME}`

/** How much of each field the core is sent: a card says it in a line or two. */
const MAX_CHARS = 300

export const AT_COMPUTER_TOOL_SPEC = {
  name: AT_COMPUTER_TOOL_NAME,
  description:
    'Leave with CouchShip a step only the user can do, and only at this computer (type a password into a prompt or dialog here, sign in in a browser on this computer, click a system dialog this computer shows, plug in or unplug a device, look at something on this screen), so it shows as a card on their phone and Mac until they have done it. Use it when the user is away from this computer (their message came from the CouchShip app on their phone), once per such step, alongside the paragraph that says it in your reply. Not for anything you can do yourself, a command the user can run from the phone (put that in a ```bash block in your reply, which gets a Run button), a sign-in the user can finish on the phone with a link and a code, or a choice you can ask about.',
  inputSchema: {
    type: 'object',
    properties: {
      what: {
        type: 'string',
        description:
          'What to do at the computer, in the user\'s language, short and complete on its own (for example "Type your Mac password in the window Terminal shows").',
      },
      why: {
        type: 'string',
        description: "Why it cannot be done from the phone, in the user's language, one short sentence.",
      },
    },
    required: ['what'],
  },
  isDeferred: false,
} as const

export type AtComputerEvent = { kind: 'at_computer'; what: string; why?: string }

const field = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, MAX_CHARS) : '')

/** The `at_computer` event for a call of the tool, or none: the main loop's, with what to do. */
export function atComputerEvent(
  input: Record<string, unknown>,
  agent: string | undefined,
): AtComputerEvent | undefined {
  if (agent !== undefined) return undefined
  const what = field(input.what)
  if (!what) return undefined
  const why = field(input.why)
  return why ? { kind: 'at_computer', what, why } : { kind: 'at_computer', what }
}

/** What the model reads just before the words the phone sent: a note put in with `$.session.append` ([`phoneNote`]). */
export const PHONE_TEXT = [
  '# The user sent this message from their phone',
  'The user is away from this computer and sent this message from the CouchShip app on their phone. They read your reply there and cannot see or touch this computer until they come back to it.',
  `Do all you can yourself first. When the user has to run a command, write it as a one-line shell command in its own fenced code block marked \`bash\` (\`\`\`bash): only such a block gets a Run button the phone runs with one tap, so never leave a command unmarked, inside a sentence or only on a card. When the user has to choose, ask as usual (the next-step box, or \`mcp__couchship__ask\`).`,
  'A sign-in that would open a browser on this computer (for example `aws sso login`, `gh auth login`) is not yet a step at the computer: first look for a way the user can finish on the phone, such as a device-code or no-browser option that prints a link and a code. Start it yourself in the background, and give the link (with the code) for the user to open on the phone.',
  'Leave to them only a step that truly needs them at this computer: typing a password into a prompt or dialog here, signing in in a browser on this computer, clicking a system dialog this computer shows, plugging in or unplugging a device, looking at something on this screen. For each such step:',
  '- End your reply with a paragraph of its own that starts in bold with "To do at your computer:" in the user\'s language (in Chinese, "**要在电脑上做：**"), then says what to do there and why it cannot be done from the phone. One step per paragraph.', // zh-ok: Chinese heading the phone matches
  `- Call \`${AT_COMPUTER_TOOL}\` once for it too, with the same two things, so it shows as a card on their phone and Mac until it is done.`,
  'Do neither when nothing needs the user at this computer.',
].join('\n')

/**
 * The note put in before the phone's words (`$.session.append` arguments): only for words a phone
 * sent (`from_phone`), not the Mac's. It rides the next request, the one that carries those words.
 */
export function phoneNote(fromPhone: unknown) {
  if (fromPhone !== true) return undefined
  return { message: { type: 'user' as const, content: [{ type: 'text' as const, text: PHONE_TEXT }] } }
}
