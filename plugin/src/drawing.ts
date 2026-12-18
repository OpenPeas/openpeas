// A picture Claude drew for the person: the Claude desktop app's
// drawing tool (`mcp__visualize__show_widget`) shows a piece of SVG or HTML right in the conversation. A person
// with only a phone saw the question that followed and not the picture it was about. The call's own input is the
// picture, so it goes to the core with the call's end (`tool_done.drawing`) and the phone and the
// Mac draw it themselves, in the same place.

/** The picture's code kept up to this many UTF-8 bytes; a longer one goes as `too_big`, without its code. */
export const MAX_DRAWING = 16 * 1024
/** Its short name kept up to this many characters. */
export const MAX_TITLE = 120

export type Drawing = {
  /** The call's `title`: a short snake_case name. */
  title?: string
  /** The SVG (starts with `<svg`) or the HTML fragment, as Claude wrote it. */
  code?: string
  /** Longer than [MAX_DRAWING]: only that there is one. */
  too_big?: true
}

/**
 * The drawing tool, whatever the host calls its server (`mcp__visualize__show_widget` in the desktop app).
 * Only an MCP tool: a tool of the person's own that happens to be named `show_widget` is told by its input.
 */
export const isDrawTool = (tool: string): boolean => /^mcp__.+__show_widget$/.test(tool)

const bytes = (s: string) => new TextEncoder().encode(s).length

/**
 * What a finished call drew, for the core: none for any other tool, for a subagent's call (the desktop app shows
 * only the main conversation's) and for a call with no code in it.
 */
export function drawingOf(tool: string, fields: Record<string, unknown>, agentId?: string): Drawing | undefined {
  if (agentId !== undefined || !isDrawTool(tool)) return undefined
  const code = fields.widget_code
  if (typeof code !== 'string' || code.trim() === '') return undefined
  const name = typeof fields.title === 'string' ? fields.title.trim().slice(0, MAX_TITLE) : ''
  const title = name === '' ? undefined : name
  if (bytes(code) > MAX_DRAWING) return { title, too_big: true }
  return { title, code }
}
