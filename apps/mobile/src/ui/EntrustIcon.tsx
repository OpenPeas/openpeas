// Icon for "Entrust a task": a list of things to do, three coloured rings plus three lines, with no outer frame (modelled on the coloured list of the Reminders app).
// An icon instead of text: recognised the same in all six languages. The colours are our own green, yellow and orange; the source file is assets/icon/entrust.svg in the repo.
import React from 'react';
import Svg, { Circle, Path } from 'react-native-svg';
import { useScheme } from '../theme/ThemeProvider';

const ROWS = [['#2DB14F', 4.5], ['#FFBE1A', 12], ['#F77B12', 19.5]] as const;

export function EntrustIcon({ size }: { size: number }) {
  const line = useScheme() === 'dark' ? '#98989F' : '#A9A294';
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {ROWS.map(([color, y]) => (
        <React.Fragment key={y}>
          <Circle cx={4} cy={y} r={2.25} stroke={color} strokeWidth={2} />
          <Path d={`M10.5 ${y}H22`} stroke={line} strokeWidth={1.9} strokeLinecap="round" />
        </React.Fragment>
      ))}
    </Svg>
  );
}
