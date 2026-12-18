// The two buttons on the composer that open a system menu: the "+" at bottom left and the model picker at bottom right.
// The model picker (modeled on Claude's own composer "Opus 5.5 High"): no pill; model name in dark text, effort in gray, then a small "⌄".
// Tapping opens a system menu (modelMenu in menus.ts). While switching, the "⌄" becomes a spinner. Shared by the conversation page and New Task.
import React from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Busy } from '../../ui/buttons';
import { MenuButton, type MenuEntry } from '../../ui/menu';
import { Sym } from '../../ui/native';
import { attachMenu, type AttachFrom } from './menus.ts';
import { cornerLabel, type Corner } from './modelEffort.ts';

export function ModelCorner({ corner, items, title, busy, disabled, onPick }: { corner: Corner; items: MenuEntry[]; title?: string; busy?: boolean; disabled?: boolean; onPick: (id: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <MenuButton items={items} title={title} say={cornerLabel(corner, tr)} disabled={disabled} feel="pick" onPick={onPick} style={styles.wrap}>
      <View style={styles.corner}>
        <Text numberOfLines={1} style={{ color: t.text, fontSize: 15, fontWeight: '600', flexShrink: 1 }}>{corner.model}</Text>
        {corner.effort ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 15 }}>{corner.effort}</Text> : null}
        {busy ? <Busy color={t.textSub} scale={0.6} /> : <Sym name="chevron.down" else="chevronDownSmall" size={10} color={t.textSub} />}
      </View>
    </MenuButton>
  );
}

/** The "+" at the composer's bottom left: the system menu offers camera, photo library, files. Shared by the conversation page and New Task */
export function AttachButton({ disabled, onPick }: { disabled?: boolean; onPick: (from: AttachFrom) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <MenuButton items={attachMenu(tr)} title={tr('attach.note')} say={tr('detail.attach')} disabled={disabled} onPick={(k) => (Keyboard.dismiss(), onPick(k as AttachFrom))}>
      <View style={styles.plus}><Sym name="plus" else="plus" size={19} weight="medium" color={t.textBody} /></View>
    </MenuButton>
  );
}

const styles = StyleSheet.create({
  plus: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  wrap: { flexShrink: 1, maxWidth: '100%' },
  corner: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 38, paddingHorizontal: 8 },
});
