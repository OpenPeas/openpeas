// Shared by quota and usage: what color a quota is and how usage numbers are written (the top row of Home, the usage page)
import type { Palette } from '../../theme/tokens.ts';
import type { QuotaView } from './model.ts';
import { tokens } from '../../ui/fmt.ts';

/** Usage numbers: Chinese uses the wan (10^4) and yi (10^8) units; formatting lives in ui/fmt.ts. */
export const formatTokens = (n: number | null | undefined): string => tokens(n);

/** Quota color: yellow from 75% used, red from 90% (matches Claude, see quotaLevel in model.ts); gray when offline */
export const ringColor = (t: Palette, q: QuotaView, dim: boolean): string =>
  dim ? t.textFaint : q.level === 'out' || q.level === 'high' ? t.red : q.level === 'low' ? t.yellow : t.green;
