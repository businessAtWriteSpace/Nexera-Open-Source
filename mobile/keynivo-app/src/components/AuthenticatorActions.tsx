import { EllipsisVertical, Plus, Settings } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '../theme/tokens';

type AuthenticatorActionsProps = {
  bottom: number;
  right: number;
  expanded: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onAdd: () => void;
  onSettings: () => void;
};

export function AuthenticatorActions({ bottom, right, expanded, disabled, onToggle, onAdd, onSettings }: AuthenticatorActionsProps) {
  const theme = useTheme();
  const shortcutStyle = ({ pressed }: { pressed: boolean }) => [styles.circle, styles.shortcut, {
    backgroundColor: pressed ? theme.pressed : theme.surface,
    borderColor: theme.border,
  }];

  return (
    <View pointerEvents="box-none" style={[styles.actions, { bottom, right }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Authenticator actions"
        accessibilityState={{ disabled }}
        aria-expanded={expanded}
        disabled={disabled}
        onPress={onToggle}
        style={({ pressed }) => [styles.circle, styles.toggle, {
          backgroundColor: pressed || expanded ? theme.accentPressed : theme.accent,
        }]}
      >
        <EllipsisVertical color={theme.onAccent} size={27} strokeWidth={2.5} />
      </Pressable>
      {expanded ? (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel="Add authenticator" onPress={onAdd} style={shortcutStyle}>
            <Plus color={theme.accentText} size={24} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Settings" onPress={onSettings} style={shortcutStyle}>
            <Settings color={theme.accentText} size={22} />
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { position: 'absolute', zIndex: 2, flexDirection: 'column-reverse', alignItems: 'center', gap: 12 },
  circle: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 32,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.17,
    shadowRadius: 7,
    elevation: 4,
  },
  toggle: { width: 60, height: 60 },
  shortcut: { width: 48, height: 48, borderWidth: StyleSheet.hairlineWidth },
});
