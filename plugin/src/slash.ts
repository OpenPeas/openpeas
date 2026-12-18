// Slash commands from the phone (C14): words starting with `/` are run with
// `$.command.run` (`/compact`, `/model …`), not submitted as a prompt.

export type Slash = { command: string; args: string }

/** `/name args` → the command; anything else (plain words, a lone slash, a path) → null. */
export function parseSlash(text: string): Slash | null {
  const m = text.trim().match(/^\/([A-Za-z][\w:-]*)(?:\s+([\s\S]*))?$/)
  return m?.[1] ? { command: m[1], args: (m[2] ?? '').trim() } : null
}

/**
 * Why the phone may not run this here, or null. In a terminal window `/model` waits for a key press
 * on the computer and saves the model as the global default (measured), so the phone
 * does not offer it there; if one comes anyway it is not run.
 */
/**
 * Whether the plugin may run `/reload-plugins` on its own when the app holds a newer plugin (C21).
 * Only in a terminal window: a window the Claude desktop app drives (a remote connection) refuses it
 * and the refusal shows in the person's conversation as a command they never typed. Elsewhere the window takes the new plugin when it is next opened.
 */
export function autoReloadAllowed(surface: string | undefined): boolean {
  return surface === 'terminal'
}

export function slashRefused(s: Slash, surface: string | undefined): string | null {
  if (s.command === 'model' && surface === 'terminal')
    return 'In a terminal window /model needs a key press on the computer, so it is not run from the phone.'
  return null
}
