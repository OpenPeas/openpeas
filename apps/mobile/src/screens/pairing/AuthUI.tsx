// Parts shared by the sign-in, sign-up, forgot-password, and verification-code pages.
// Light colors follow the mockup values; dark follows the system dark guidelines using theme colors, not the light ones inverted.
import React, { createContext, forwardRef, useCallback, useContext, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View, type TextInputProps, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { fit } from '../../ui/fit.ts';
import { useScheme, useTheme } from '../../theme/ThemeProvider';
import { tone } from '../../ui/buttons';
import { Drop } from '../../ui/gel';
import { Sym } from '../../ui/native';
import { PASSWORD_MAX } from './authErrors.ts';

/** Colors specific to these pages. */
export function useAuthColors() {
  const t = useTheme();
  const dark = useScheme() === 'dark';
  return {
    dark,
    bg: t.authBg,
    card: t.card,
    text: t.text,
    label: dark ? t.textSub : '#6E6B65',
    line: dark ? t.separator : '#EEEAE2',
    placeholder: dark ? t.textFaint : '#B5B0A7',
    link: t.accentText,
    small: dark ? t.textSub : '#9B978F',
    red: dark ? t.redText : '#D93A30',
    gray: dark ? t.secondary : '#F0ECE5',
    grayText: dark ? t.textFaint : '#B5B0A7',
    orange: t.primary,
    orangeText: t.primaryText,
    orangeOff: dark ? t.secondary : '#FFDDBD',
    orangeOffText: dark ? t.textFaint : '#B07A48',
    divider: dark ? t.separator : '#E4DFD6',
  };
}

/** iPad, landscape and other wide windows: the whole block centered, 400 wide, centered vertically. */
export const AUTH_MAX = 400;
export function useAuthWide(): boolean {
  const { width } = useWindowDimensions();
  return width >= 600;
}

// The left label column: 66 wide for Chinese; English, French and other labels are longer ("Password", "Mot de passe"), so widen to the longest label in this card, with the input boxes left-aligned
/** Longer labels ("Nouveau mot de passe") wrap to two lines, leaving room for the input box */
const LABEL_MAX = 150;
const LabelCol = createContext<{ width: number; report: (w: number) => void }>({ width: 66, report: () => {} });

/** White card: each row 56 high, the left label at least 66 wide, the divider starting 18 from the left. */
export function FieldCard({ children }: { children: React.ReactNode }) {
  const c = useAuthColors();
  const rows = React.Children.toArray(children).filter(Boolean);
  const [width, setWidth] = useState(66);
  const report = useCallback((w: number) => setWidth((old) => (w + 12 > old ? Math.ceil(w + 12) : old)), []);
  return (
    <LabelCol.Provider value={{ width, report }}>
    <View style={[styles.card, { backgroundColor: c.card }]}>
      {rows.map((r, i) => (
        <View key={i}>
          {i > 0 ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line, marginLeft: 18 }} /> : null}
          {r}
        </View>
      ))}
    </View>
    </LabelCol.Provider>
  );
}

type RowProps = Omit<TextInputProps, 'style'> & { label: string; error?: boolean; right?: React.ReactNode };

/** One row in the white card: label + input box (+ "Show" on the right). */
export const FieldRow = forwardRef<TextInput, RowProps>(function FieldRow({ label, error, right, ...input }, ref) {
  const c = useAuthColors();
  const col = useContext(LabelCol);
  // When the system font size is very large (accessibility large text) and the label does not fit on the left: the label moves to a line above the input box, not truncated
  const { fontScale } = useWindowDimensions();
  if (fontScale >= 1.6) {
    return (
      <View style={styles.rowStacked}>
        <Text style={[styles.rowLabel, { color: error ? c.red : c.label }]}>{label}</Text>
        <View style={styles.rowStackedInput}>
          <TextInput ref={ref} placeholderTextColor={c.placeholder} accessibilityLabel={label} style={[styles.rowInput, styles.rowInputStacked, { color: c.text }]} {...input} />
          {right}
        </View>
      </View>
    );
  }
  return (
    <View style={styles.row}>
      <View style={{ width: Math.min(col.width, LABEL_MAX) }}>
        {/* The copy that measures how wide the label must be: invisible and takes no space; it measures by column width, and a truncated "Mot de..." is narrower, so the column stops widening (French walkthrough) */}
        <View style={{ position: 'absolute', width: 400, opacity: 0 }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={[styles.rowLabel, { alignSelf: 'flex-start' }]} numberOfLines={1} onLayout={(e) => col.report(e.nativeEvent.layout.width)}>{label}</Text>
        </View>
        <Text style={[styles.rowLabel, { color: error ? c.red : c.label, paddingRight: 8 }]} numberOfLines={2}>{label}</Text>
      </View>
      <TextInput ref={ref} placeholderTextColor={c.placeholder} accessibilityLabel={label} style={[styles.rowInput, { color: c.text }]} {...input} />
      {right}
    </View>
  );
});

/** The email row: email keyboard, the system can autofill (username). */
export const EmailRow = forwardRef<TextInput, { value: string; onChange: (v: string) => void; onSubmit?: () => void; editable?: boolean }>(function EmailRow({ value, onChange, onSubmit, editable = true }, ref) {
  const { t: tr } = useTranslation();
  return (
    <FieldRow
      ref={ref}
      label={tr('pairing.emailLabel')}
      placeholder={tr('login.emailPlaceholder')}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="email"
      textContentType="username"
      keyboardType="email-address"
      returnKeyType="next"
      submitBehavior="submit"
      value={value}
      editable={editable}
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
    />
  );
});

/**
 * The password row: "Show" on the right reveals the plain text, at most 128 characters (maxLength).
 * kind=new (sign-up, reset, change password) uses newPassword on iOS, and the system suggests a strong password; this requires the app to enable the associated domain webcredentials:couchship.com
 * and the website to host apple-app-site-association. On the simulator newPassword clears what was typed when the system fails to generate a strong password,
 * so the NEW_PASSWORD_ON switch was added; it is turned on (associated domain and website AASA ship together).
 */
export const NEW_PASSWORD_ON = true;
export const PasswordRow = forwardRef<TextInput, { label: string; placeholder: string; value: string; onChange: (v: string) => void; kind: 'current' | 'new'; onSubmit?: () => void; error?: boolean }>(
  function PasswordRow({ label, placeholder, value, onChange, kind, onSubmit, error }, ref) {
    const c = useAuthColors();
    const { t: tr } = useTranslation();
    const [show, setShow] = useState(false);
    return (
      <FieldRow
        ref={ref}
        label={label}
        error={error}
        placeholder={placeholder}
        secureTextEntry={!show}
        maxLength={PASSWORD_MAX}
        // Once "Show" is tapped it is no longer a secure field, and a Chinese pinyin input method takes over, leaving the characters in the candidate bar instead of the field (found in walkthrough), so a fixed English keyboard is used
        keyboardType="ascii-capable"
        autoCapitalize="none"
        autoCorrect={false}
        textContentType={kind === 'new' && NEW_PASSWORD_ON ? 'newPassword' : 'password'}
        // On iOS autoComplete is mapped again to textContentType, so new-password is only used on Android
        autoComplete={kind === 'new' && Platform.OS === 'android' ? 'new-password' : 'current-password'}
        returnKeyType="go"
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        right={
          <Pressable accessibilityRole="button" onPress={() => setShow((v) => !v)} hitSlop={14} style={{ paddingLeft: 10 }}>
            <Text style={{ color: c.link, fontSize: 16, fontWeight: '600' }}>{tr(show ? 'pairing.hidePassword' : 'pairing.showPassword')}</Text>
          </Pressable>
        }
      />
    );
  },
);

/** Capsule button: the same dark-to-light set as the whole app (ui/buttons.tsx), just a bit taller; primary becomes faded when it cannot be tapped. */
export function Pill({ label, onPress, kind = 'primary', disabled, style, height }: { label: string; onPress: () => void; kind?: 'primary' | 'secondary'; disabled?: boolean; style?: ViewStyle; height?: number }) {
  const c = useAuthColors();
  const t = useTheme();
  const primary = kind === 'primary';
  const h = height ?? (primary ? 54 : 48);
  const look: ViewStyle = primary && disabled ? { backgroundColor: c.orangeOff } : tone(t, primary ? 1 : 3);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      onPress={() => onPress()}
      disabled={disabled}
      style={({ pressed }) => [{ height: h, borderRadius: h / 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, opacity: pressed ? 0.75 : 1 }, look, style]}
    >
      <Text key={label} {...fit(17, 14)} style={{ color: primary ? (disabled ? c.orangeOffText : c.orangeText) : c.text, fontSize: 17, fontWeight: '600' }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The "or" divider (18 above, 14 below). */
export function OrDivider() {
  const c = useAuthColors();
  const { t: tr } = useTranslation();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 18, marginBottom: 14, gap: 12 }}>
      <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: c.divider }} />
      <Text style={{ color: c.small, fontSize: 13 }}>{tr('login.or')}</Text>
      <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: c.divider }} />
    </View>
  );
}

/** Small text under a card: the rule (grey) or an error (red). */
export function UnderCard({ text, error }: { text: string | null; error?: boolean }) {
  const c = useAuthColors();
  if (!text) return null;
  return (
    <Text accessibilityLiveRegion={error ? 'polite' : 'none'} style={{ color: error ? c.red : c.label, fontSize: 14, lineHeight: 19, marginTop: 10, paddingHorizontal: 18 }}>
      {text}
    </Text>
  );
}

/**
 * A sentence with markers: <terms>Terms of Use</terms> and <privacy>Privacy Policy</privacy> become tappable orange text, <b>...</b> is bold.
 * Translations only use these three markers (word order differs by language, so the link position follows the translation).
 */
export function RichLine({ text, onLink, style, linkStyle }: { text: string; onLink?: (tag: string) => void; style?: object; linkStyle?: object }) {
  const c = useAuthColors();
  const parts: React.ReactNode[] = [];
  const re = /<(terms|privacy|b)>(.*?)<\/\1>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const [, tag, inner] = m;
    if (tag === 'b') parts.push(<Text key={i++} style={{ fontWeight: '700', color: c.text }}>{inner}</Text>);
    else
      parts.push(
        <Text key={i++} accessibilityRole="link" onPress={() => onLink?.(tag)} suppressHighlighting={false} style={[{ color: c.link, fontWeight: '600' }, linkStyle]}>
          {inner}
        </Text>,
      );
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <Text style={style}>{parts}</Text>;
}

/** Back at the top left of a second-level page: the same glass round button as the whole app. */
export function BackCircle({ onPress }: { onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return <Drop height={44} say={tr('login.back')} onPress={onPress} style={{ width: 44 }} icon={<Sym name="chevron.left" else="back" size={18} color={t.text} />} />;
}

/**
 * The 6 verification-code boxes: a transparent input box lies underneath and takes the characters (codes recognized by the system from email, and paste, all go through it); the boxes only draw.
 * The box being typed in gets an orange border; on error all boxes get red borders and the digits turn red.
 */
export function CodeBoxes({ value, onChange, error, editable, autoFocus }: { value: string; onChange: (v: string) => void; error?: boolean; editable?: boolean; autoFocus?: boolean }) {
  const c = useAuthColors();
  const { t: tr } = useTranslation();
  const ref = useRef<TextInput>(null);
  const [focused, setFocused] = useState(!!autoFocus);
  const digits = value.split('');
  return (
    // A transparent input box covers the whole row, so tapping any box taps it
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {Array.from({ length: 6 }).map((_, i) => {
        const active = focused && !error && i === Math.min(value.length, 5);
        const border = error ? c.red : active ? c.orange : 'transparent';
        return (
          <View key={i} style={[styles.box, { backgroundColor: c.card, borderColor: border }]}>
            <Text style={{ color: error ? c.red : c.text, fontSize: 28, fontWeight: '600', fontVariant: ['tabular-nums'], ...(Platform.OS === 'ios' ? { fontFamily: 'ui-rounded' } : null) }}>{digits[i] ?? ''}</Text>
          </View>
        );
      })}
      <TextInput
        ref={ref}
        value={value}
        onChangeText={(v) => onChange(v.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={6}
        autoFocus={autoFocus}
        editable={editable}
        caretHidden
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel={tr('pairing.codeLabel')}
        style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: 0.011, color: 'transparent' }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 24, borderCurve: 'continuous' },
  row: { height: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18 },
  rowLabel: { fontSize: 17 },
  rowInput: { flex: 1, height: 60, fontSize: 17, paddingVertical: 0 },
  rowStacked: { paddingHorizontal: 18, paddingTop: 10 },
  rowStackedInput: { flexDirection: 'row', alignItems: 'center' },
  rowInputStacked: { height: undefined, minHeight: 56 },
  box: { flex: 1, height: 60, borderRadius: 18, borderCurve: 'continuous', borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
});
