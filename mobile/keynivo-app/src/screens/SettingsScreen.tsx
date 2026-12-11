import { ChevronRight, Moon, ScanQrCode, ShieldCheck, Sun, UserRound, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, View } from 'react-native';
import { ScreenFrame } from '../components/ScreenFrame';
import { PolicySheet } from '../components/SignupPolicies';
import { AppText, ErrorText, Screen } from '../components/ui';
import { useAppearance, type AppearanceMode } from '../theme/appearance';
import { useTheme } from '../theme/tokens';

function SettingsRow({ title, icon: Icon, disabled, onPress }: {
  title: string;
  icon: LucideIcon;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.pressed }, disabled && styles.disabled]}
    >
      <Icon color={theme.accentText} size={20} />
      <AppText variant="label" style={styles.rowTitle}>{title}</AppText>
      <ChevronRight color={theme.muted} size={18} />
    </Pressable>
  );
}

export function SettingsScreen({ busy, error, hasEntries, appLock, onAppLock, onTransfer, openAccount, onBack }: {
  busy: boolean;
  error: string | null;
  hasEntries: boolean;
  appLock: boolean;
  onAppLock: (enabled: boolean) => void;
  onTransfer: () => void;
  openAccount: () => void;
  onBack: () => void;
}) {
  const theme = useTheme();
  const { mode, setAppearance } = useAppearance();
  const [appearanceError, setAppearanceError] = useState('');
  const [savingAppearance, setSavingAppearance] = useState<AppearanceMode | null>(null);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const groupSurface = [styles.group, { backgroundColor: theme.surface, borderColor: theme.border }];

  async function chooseAppearance(choice: AppearanceMode) {
    if (choice === mode || savingAppearance) return;
    setAppearanceError('');
    setSavingAppearance(choice);
    try {
      await setAppearance(choice);
    } catch {
      setAppearanceError('Could not save appearance. Try again.');
    } finally {
      setSavingAppearance(null);
    }
  }

  return (
    <ScreenFrame title="Settings" onBack={onBack}>
      <Screen>
        <View style={styles.section}>
          <AppText variant="label" accessibilityRole="header" style={styles.sectionTitle}>Appearance</AppText>
          <View style={[groupSurface, styles.appearance]} accessibilityRole="radiogroup" accessibilityLabel="Appearance">
            {(['light', 'dark'] as const).map((choice) => {
              const selected = mode === choice;
              const Icon = choice === 'light' ? Sun : Moon;
              return (
                <Pressable
                  key={choice}
                  accessibilityRole="radio"
                  aria-checked={selected}
                  accessibilityState={{ disabled: savingAppearance !== null, busy: savingAppearance === choice }}
                  disabled={savingAppearance !== null}
                  onPress={() => void chooseAppearance(choice)}
                  style={({ pressed }) => [styles.appearanceOption, {
                    backgroundColor: pressed ? theme.pressed : selected ? theme.accentSoft : theme.surface,
                  }]}
                >
                  {savingAppearance === choice ? <ActivityIndicator size="small" color={theme.accent} />
                    : <Icon size={18} color={selected ? theme.accentText : theme.muted} />}
                  <AppText variant="label" tone={selected ? 'accentText' : 'text'} style={styles.appearanceLabel}>
                    {choice === 'light' ? 'Light' : 'Dark'}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
          <ErrorText message={appearanceError} />
        </View>
        <View style={styles.section}>
          <AppText variant="label" accessibilityRole="header" style={styles.sectionTitle}>Vault</AppText>
          <View style={groupSurface}>
            <SettingsRow title="Transfer authenticators" icon={ScanQrCode} disabled={busy || !hasEntries} onPress={onTransfer} />
            <View style={[styles.divider, { backgroundColor: theme.border }]} />
            <View style={styles.row}>
              <AppText variant="label" style={styles.rowTitle}>Require device authentication</AppText>
              {busy && <ActivityIndicator size="small" color={theme.accent} accessibilityLabel="Updating vault settings" />}
              <Switch
                accessibilityLabel="Require device authentication"
                disabled={busy}
                value={appLock}
                onValueChange={onAppLock}
                trackColor={{ true: theme.accentSoft, false: theme.border }}
                thumbColor={appLock ? theme.accentText : undefined}
              />
            </View>
          </View>
          <ErrorText message={error} />
        </View>
        <View style={styles.section}>
          <AppText variant="label" accessibilityRole="header" style={styles.sectionTitle}>Account and privacy</AppText>
          <View style={groupSurface}>
            <SettingsRow title="Manage account" icon={UserRound} disabled={busy} onPress={openAccount} />
            <View style={[styles.divider, { backgroundColor: theme.border }]} />
            <SettingsRow title="Privacy policy" icon={ShieldCheck} disabled={false} onPress={() => setPrivacyOpen(true)} />
          </View>
        </View>
      </Screen>
      <PolicySheet policyKey="privacy" visible={privacyOpen} onClose={() => setPrivacyOpen(false)} />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  sectionTitle: { marginLeft: 4 },
  group: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: 14, paddingVertical: 10, gap: 12 },
  rowTitle: { flex: 1 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 46 },
  disabled: { opacity: 0.6 },
  appearance: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, padding: 4 },
  appearanceOption: {
    flexGrow: 1, flexBasis: 104, minHeight: 44, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 12,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  appearanceLabel: { flexShrink: 1 },
});
