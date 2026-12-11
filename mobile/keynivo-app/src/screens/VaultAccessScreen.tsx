import { Fingerprint } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';
import { ScreenLoading } from '../components/ScreenLoading';
import { AppText, Button, ErrorText, Screen } from '../components/ui';
import { useTheme } from '../theme/tokens';

export function VaultAccessScreen({ hasVault, busy, busyTitle, error, onContinue, onReset }: {
  hasVault: boolean;
  busy: boolean;
  busyTitle?: string;
  error: string | null;
  onContinue: () => void;
  onReset?: () => void;
}) {
  const theme = useTheme();

  if (busy) return <ScreenLoading title={busyTitle ?? (hasVault ? 'Unlocking Keynivo…' : 'Creating your vault…')} />;

  return (
    <Screen contentContainerStyle={styles.screen}>
      <View style={styles.content}>
        <AppText accessibilityRole="header" tone="accentText" style={styles.wordmark}>KEYNIVO</AppText>
        {hasVault ? (
          <>
            <View style={[styles.icon, { backgroundColor: theme.accentSoft }]}>
              <Fingerprint color={theme.accentText} size={30} />
            </View>
            <AppText variant="heading" style={styles.center}>Keynivo is locked</AppText>
          </>
        ) : <AppText tone="muted" style={styles.center}>Verification codes for your accounts.</AppText>}
        <Button title={hasVault ? 'Unlock Keynivo' : 'Get started'} onPress={onContinue} />
        <ErrorText message={error} />
        {onReset && <Button title="Delete local data" intent="danger" onPress={onReset} />}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { justifyContent: 'center' },
  content: { alignSelf: 'center', width: '100%', maxWidth: 364, gap: 14 },
  center: { textAlign: 'center' },
  wordmark: { fontFamily: 'BebasNeue_400Regular', fontSize: 56, lineHeight: 64, letterSpacing: 2, textAlign: 'center' },
  icon: { width: 60, height: 60, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', borderRadius: 20 },
});
