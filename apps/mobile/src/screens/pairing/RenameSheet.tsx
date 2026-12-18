// Rename: slides up from the bottom, one input box, "After renaming, the new name shows on all devices in the account." "OK".
import React, { useEffect, useState } from 'react';
import { Text, TextInput } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Sheet } from '../../ui/Sheet';
import { Button } from '../../ui/primitives';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { renameDevice } from '../../pairing/store.ts';

export function RenameSheet({ target, onClose }: { target: null | { id: string; label: string; title: string }; onClose: () => void }) {
  const t = useTheme();
  const raised = useRaised();
  const { t: tr } = useTranslation();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setValue(target?.label ?? '');
    setFailed(false);
  }, [target]);
  const name = value.trim();
  const save = async () => {
    if (!target) return;
    if (name === target.label) return onClose();
    setBusy(true);
    try {
      await renameDevice(target.id, name);
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet visible={!!target} onDismiss={onClose} title={target?.title}>
      <TextInput
        value={value}
        onChangeText={setValue}
        autoFocus
        maxLength={40}
        returnKeyType="done"
        onSubmitEditing={save}
        accessibilityLabel={target?.title}
        style={{ backgroundColor: raised.card, color: t.text, borderRadius: 20, borderCurve: 'continuous', paddingHorizontal: 16, minHeight: 52, fontSize: 17 }}
      />
      <Text style={{ color: failed ? t.redText : t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 8 }}>{failed ? tr('computers.renameFailed') : tr('computers.renameNote')}</Text>
      <Button label={tr('computers.ok')} onPress={save} disabled={busy || name.length === 0} />
    </Sheet>
  );
}
