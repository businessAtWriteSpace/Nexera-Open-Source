import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '../theme/tokens';
import { AppText, Button, ErrorText, pageLayout } from './ui';

type CloudVaultSwitchProps = {
  localCount: number;
  cloudCount?: number | null;
  accountEmail: string;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  onReview: () => void;
  onSaveLocal: () => void;
  onConfirm: () => void;
  onCancel: () => void;
};

function describeCount(count: number) {
  return `${count} ${count === 1 ? 'authenticator' : 'authenticators'}`;
}

export function CloudVaultSwitch({
  localCount, cloudCount, accountEmail, busy = false, disabled = false, error,
  onReview, onSaveLocal, onConfirm, onCancel,
}: CloudVaultSwitchProps) {
  const theme = useTheme();
  const checked = cloudCount != null;
  const canReplace = checked && cloudCount > 0;
  const blocked = disabled || busy;
  const title = canReplace ? 'Use this account’s cloud vault?' : 'Switch cloud vault';
  const dismiss = () => { if (!busy) onCancel(); };

  return (
    <Modal
      visible
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
      onRequestClose={dismiss}
      accessibilityLabel={title}
    >
      <SafeAreaView style={[styles.backdrop, { backgroundColor: theme.dark ? '#000000B3' : '#08120F7A' }]}>
        <Pressable accessible={false} importantForAccessibility="no" tabIndex={-1}
          onPress={dismiss} style={StyleSheet.absoluteFill} />
        <View accessibilityViewIsModal onAccessibilityEscape={dismiss}
          style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content} bounces={false}>
            <AppText variant="heading" accessibilityRole="header">{title}</AppText>
            <AppText tone="muted">This phone’s vault is linked to a different Keynivo account.</AppText>
            <AppText tone="muted">Signed in as {accountEmail}.</AppText>
            <View style={styles.counts} accessibilityLiveRegion="polite">
              <AppText variant="label">This phone has {describeCount(localCount)}.</AppText>
              {checked && <AppText variant="label">This account’s cloud vault has {describeCount(cloudCount)}.</AppText>}
            </View>
            {canReplace ? (
              <AppText tone="muted">
                This switch only downloads this account’s cloud vault. It replaces the entries on this phone.
                {localCount > 0 ? ' To keep these entries, copy them to a device you control with QR transfer first.' : ''}
              </AppText>
            ) : checked ? (
              <AppText tone="muted">This account needs a cloud backup before you can switch this phone’s vault.</AppText>
            ) : (
              <AppText tone="muted">Check what this account has backed up before replacing the entries on this phone.</AppText>
            )}
            <ErrorText message={error} />
            {localCount > 0 && (
              <Button title="Save this phone’s entries by QR" intent="secondary" disabled={blocked} onPress={onSaveLocal} />
            )}
            {!checked && <Button title="Check cloud vault" busy={busy} disabled={disabled} onPress={onReview} />}
            {canReplace && (
              <Button title="Use this account’s cloud vault" intent="danger" busy={busy} disabled={disabled} onPress={onConfirm} />
            )}
            <Button title="Cancel" intent="secondary" disabled={busy} onPress={dismiss} />
          </ScrollView>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: pageLayout.gutter },
  panel: { width: '100%', maxWidth: 400, maxHeight: '100%', borderRadius: 20, borderWidth: StyleSheet.hairlineWidth },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 12, padding: 20 },
  counts: { gap: 4 },
});
