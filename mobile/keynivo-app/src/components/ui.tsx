import type { ComponentProps, PropsWithChildren, ReactNode } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type ScrollViewProps, type TextInputProps, type TextProps,
} from 'react-native';
import { fonts, useTheme } from '../theme/tokens';

const variants = {
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 23 },
  small: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 19 },
  label: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 20 },
  heading: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 28, letterSpacing: -0.25 },
  title: { fontFamily: fonts.bold, fontSize: 30, lineHeight: 39, letterSpacing: -0.6 },
  code: { fontFamily: fonts.bold, fontSize: 36, lineHeight: 48, fontVariant: ['tabular-nums'] },
} satisfies Record<string, TextProps['style']>;

export function AppText({ variant = 'body', tone = 'text', style, ...props }: TextProps & {
  variant?: keyof typeof variants;
  tone?: 'text' | 'muted' | 'accentText' | 'danger';
}) {
  const theme = useTheme();
  return <Text {...props} style={[variants[variant], { color: theme[tone] }, style]} />;
}

export function Card({ children }: PropsWithChildren) {
  const theme = useTheme();
  return <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>{children}</View>;
}

export function Button({ title, onPress, icon, intent = 'primary', disabled = false, busy = false }: {
  title: string;
  onPress: () => void;
  icon?: ReactNode;
  intent?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
}) {
  const theme = useTheme();
  const primary = intent === 'primary';
  const color = primary ? theme.onAccent : intent === 'danger' ? theme.danger : theme.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [styles.button, {
        backgroundColor: primary ? (pressed ? theme.accentPressed : theme.accent) : (pressed ? theme.pressed : theme.surface),
        borderColor: primary ? theme.accent : theme.border,
        opacity: disabled ? 0.6 : 1,
      }]}
    >
      {busy ? <ActivityIndicator color={color} /> : icon}
      <AppText variant="label" style={{ color, textAlign: 'center' }}>{title}</AppText>
    </Pressable>
  );
}

export function IconButton({ label, children, onPress, disabled = false }: PropsWithChildren<{
  label: string; onPress: () => void; disabled?: boolean;
}>) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, {
        backgroundColor: pressed ? theme.pressed : theme.surface,
        borderColor: theme.border,
        opacity: disabled ? 0.6 : 1,
      }]}
    >{children}</Pressable>
  );
}

export function Field({ label, style, ...props }: TextInputProps & { label: string }) {
  const theme = useTheme();
  return (
    <View style={styles.field}>
      <AppText variant="label">{label}</AppText>
      <TextInput
        keyboardAppearance={theme.dark ? 'dark' : 'light'}
        {...props}
        accessibilityLabel={label}
        placeholderTextColor={theme.muted}
        style={[styles.input, { backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }, style]}
      />
    </View>
  );
}

export function ErrorText({ message }: { message?: string | null }) {
  return message ? <AppText accessibilityRole="alert" variant="small" tone="danger">{message}</AppText> : null;
}

export function Screen({ children, ...props }: PropsWithChildren<ScrollViewProps & Pick<ComponentProps<typeof ScrollView>, 'ref'>>) {
  const theme = useTheme();
  return (
    <ScrollView
      keyboardDismissMode="on-drag"
      {...props}
      style={[{ backgroundColor: theme.background }, props.style]}
      contentContainerStyle={[styles.screen, props.contentContainerStyle]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.content}>{children}</View>
    </ScrollView>
  );
}

export const layout = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  stack: { gap: 8 },
  grow: { flex: 1, minWidth: 0 },
});

export const pageLayout = { gutter: 20, maxWidth: 560 };

const styles = StyleSheet.create({
  screen: { flexGrow: 1, paddingHorizontal: pageLayout.gutter, paddingTop: 16, paddingBottom: 24, alignItems: 'center' },
  content: { width: '100%', minWidth: 0, maxWidth: pageLayout.maxWidth, gap: 16 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 18, gap: 12 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, borderWidth: 1 },
  iconButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1 },
  field: { gap: 6 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontFamily: fonts.regular, fontSize: 16 },
});
