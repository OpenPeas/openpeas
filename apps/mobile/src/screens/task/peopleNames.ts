// Shared by several places on the task page that involve people: what to call them and whether they can receive now.
import { nameOf, type ContactView } from '../../people/model.ts';
import { reachLine } from '../../people/chatView.ts';

export { nameOf, type ContactView };
/** The line written when he cannot receive now because his version is too old (same as in Contacts); none normally */
export const reachOf = (c: Pick<ContactView, 'reach'> & Parameters<typeof nameOf>[0], tr: (k: string, o?: Record<string, unknown>) => string): string | null => reachLine(c.reach, nameOf(c), tr);
