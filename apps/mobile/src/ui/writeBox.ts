// Size of the write box (the same box in the same place in a task and in a new task): a full row for writing above, a row of small buttons below, the round button at the far right.
// Enlarged (it was one line high and felt cramped): three lines high when not writing, size 17, grows taller by itself as you write, and scrolls inside the box at about 7 lines.
import { StyleSheet } from 'react-native';

export const writeBox = StyleSheet.create({
  box: { borderRadius: 26, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 10, gap: 6 },
  boxVoice: { paddingTop: 8, gap: 8 },
  input: { minHeight: 88, maxHeight: 188, paddingHorizontal: 8, paddingTop: 8, paddingBottom: 5, fontSize: 17, lineHeight: 25, textAlignVertical: 'top' },
  // Writing your own answer, giving a reason when sending a plan back, telling Claude: the same text, three lines minimum
  own: { minHeight: 100, maxHeight: 200, borderRadius: 18, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, fontSize: 17, lineHeight: 25, textAlignVertical: 'top' },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  round: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  small: { fontSize: 13.5, lineHeight: 17, fontVariant: ['tabular-nums'] },
});
