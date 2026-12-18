// Dark or light: follows the system by default; "Me > Settings > Display" lets you choose light or dark yourself.
// The whole app takes dark/light only from here: use useTheme for colours, use useScheme where you need to branch on dark/light directly, and do not read useColorScheme separately (they must follow when dark is chosen).
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useColorScheme } from 'react-native';
import { dark, darkRaised, light, lightRaised, Palette } from './tokens';
import { lookChoice, onLook } from './appearance';
import { resolveScheme, type Look, type Scheme } from './scheme.ts';

const ThemeContext = createContext<Palette>(light);
const SchemeContext = createContext<Scheme>('light');

/** Redraw when the chosen dark/light changes (the right side of the settings row, the tick on the "Display" sub-page, the colours of the whole app). */
export function useLook(): Look {
  const [c, setC] = useState(lookChoice());
  useEffect(() => onLook(() => setC(lookChoice())), []);
  return c;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const look = useLook();
  const sys = useColorScheme();
  // the dark/light the system reported last time (when switching back to "follow system" the system may be unable to report for a moment, see scheme.ts)
  const last = useRef<Scheme>(sys === 'dark' ? 'dark' : 'light');
  if (sys === 'dark' || sys === 'light') last.current = sys;
  const scheme = resolveScheme(look, sys, last.current);
  const palette = scheme === 'dark' ? dark : light;
  return (
    <SchemeContext.Provider value={scheme}>
      <ThemeContext.Provider value={palette}>{children}</ThemeContext.Provider>
    </SchemeContext.Provider>
  );
}

/** Grey background and white cards in a drawer: in dark, one step brighter than the page (the raised layer in iOS), otherwise a black drawer on a black background shows no edge */
export function Raised({ children }: { children: React.ReactNode }) {
  const t = useContext(ThemeContext);
  return <ThemeContext.Provider value={t === dark ? darkRaised : t === light ? lightRaised : t}>{children}</ThemeContext.Provider>;
}

/** The colour set inside a drawer (same as Raised): when styles are computed outside the drawer and put straight into the drawer's input boxes and bottom blocks, they use this, otherwise they miss the drawer's white and the one-step-brighter dark */
export function useRaised(): Palette {
  const t = useContext(ThemeContext);
  return t === dark ? darkRaised : t === light ? lightRaised : t;
}

export function useTheme(): Palette {
  return useContext(ThemeContext);
}

/** Whether it is dark or light now (follows the one chosen). */
export function useScheme(): Scheme {
  return useContext(SchemeContext);
}
