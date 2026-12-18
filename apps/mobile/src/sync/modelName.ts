// Model display name: when the computer gives no name (a new model not yet in the price list, an old computer version), write it out from the id,
// by the same rule as name_from_id in the desktop `crates/core/src/prices.rs` and the Mac's ModelName.swift; change all three together:
// strip the Bedrock prefix (anthropic., us.anthropic.), the context marker ([1m]), the date (-20251001), the Bedrock version (-v1:0),
// then strip claude-, capitalize the first letter of each word, put a dot between digits: claude-fable-5-3 -> "Fable 5.3", claude-3-5-sonnet-20241022 -> "Sonnet 3.5".
// An id that is not a Claude model (a name the gateway made up) is returned as-is.

export function modelName(model: string): string {
  const at = model.lastIndexOf('anthropic.');
  const id = (at >= 0 ? model.slice(at + 'anthropic.'.length) : model).split('[')[0];
  if (!id.startsWith('claude-')) return model;
  const parts = id.slice('claude-'.length).split('-');
  if (/^v[\d:]+$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  if (/^\d{8}$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  if (parts.length === 0 || !parts.every((p) => /^[A-Za-z0-9]+$/.test(p))) return model;
  const isNum = (p: string) => /^\d+$/.test(p);
  const words = parts.filter((p) => !isNum(p)).map((p) => p[0].toUpperCase() + p.slice(1));
  const numbers = parts.filter(isNum);
  if (words.length === 0) return model;
  return numbers.length ? `${words.join(' ')} ${numbers.join('.')}` : words.join(' ');
}

/** Use the computer's name if it gave one, otherwise write from the id; empty if there is neither */
export function modelLabel(label: string | null | undefined, model: string | null | undefined): string {
  return label || (model ? modelName(model) : '');
}
