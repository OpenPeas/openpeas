// Scan result -> which screen to show (APE1-APE6). Pure functions.
import type { ParseResult } from './payload.ts';

export type ScanOutcome =
  | 'connected' // AP4 / APA2: connected
  | 'APE1' // the code expired
  | 'APE2' // this computer is in another account
  | 'APE3' // different server
  | 'APE4' // the account already has 5 computers
  | 'APE5' // already connected to this computer
  | 'not_ours' // not a CouchShip code
  | 'update_app' // the code's version is newer than the app
  | 'scanned_already' // this code has already been scanned
  | 'pc_removed' // this computer has been removed from the account, a new code must be made on the computer
  | 'network'
  | 'error';

/** What can be judged by local parsing (no request sent). */
export function outcomeOfParse(r: ParseResult): ScanOutcome | null {
  if (r.ok) return null;
  switch (r.reason) {
    case 'expired':
      return 'APE1';
    case 'server_url':
      return 'APE3';
    case 'version':
      return 'update_app';
    default:
      return 'not_ours';
  }
}

/** When the server rejects, map the error code to a screen. 409 conflict has two meanings that cannot be told apart by anything except the message, so it is treated uniformly as "code already scanned"; when a computer was removed, the computer also prompts to make a new code. */
export function outcomeOfClaimError(status: number, code: string): ScanOutcome {
  if (code === 'network' || status === 0) return 'network';
  if (code === 'expired' || status === 410) return 'APE1';
  if (code === 'other_account') return 'APE2';
  if (code === 'limit_reached') return 'APE4';
  if (code === 'already_linked') return 'APE5';
  if (code === 'conflict') return 'scanned_already';
  // 403: this phone is no longer in the account (in v3 registering makes it active, so there is no more "not allowed yet"). Treated as unreachable, and the device list is checked at the same time; if removed it shows APM6
  if (code === 'forbidden') return 'error';
  if (code === 'not_found') return 'APE1'; // the code does not exist: most likely the computer has already made a new code
  return 'error';
}
