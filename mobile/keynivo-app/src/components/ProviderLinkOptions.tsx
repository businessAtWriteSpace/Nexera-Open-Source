import { StyleSheet, View } from 'react-native';
import type { SocialProvider } from '../services/keynivoAccount';
import { ProviderLogo } from './ProviderSignInButton';
import { AppText, Button, layout } from './ui';

const providerNames = { google: 'Google', apple: 'Apple' };
type LinkChoice = 'merge' | 'replace';
type ProviderAction = 'link' | 'unlink' | 'continue' | 'restart';

export function ProviderLinkButton({ provider, action, onPress, disabled, busy }: {
  provider: SocialProvider;
  action: ProviderAction;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const name = providerNames[provider];
  const labels: Record<ProviderAction, string> = {
    link: `Link ${name}`,
    unlink: `Unlink ${name}`,
    continue: `Continue linking ${name}`,
    restart: `Restart ${name} linking`,
  };

  return (
    <Button title={labels[action]} intent="secondary" icon={<ProviderLogo provider={provider} />}
      onPress={onPress} disabled={disabled} busy={busy} />
  );
}

export function ProviderLinkOptions({ provider, onChoose, onCancel, disabled }: {
  provider: SocialProvider;
  onChoose: (choice: LinkChoice) => void;
  onCancel: () => void;
  disabled?: boolean;
}) {
  const name = providerNames[provider];

  return (
    <View style={styles.options}>
      <View style={layout.row}>
        <ProviderLogo provider={provider} />
        <AppText variant="label" accessibilityRole="header">Link {name}</AppText>
      </View>
      <AppText tone="muted">Choose how to handle your authenticators before you sign in with {name}.</AppText>
      <View style={layout.stack}>
        <AppText variant="small" tone="muted">Keep this vault’s authenticators and add any from the account you link.</AppText>
        <Button title="Link and merge" disabled={disabled} onPress={() => onChoose('merge')} />
      </View>
      <View style={layout.stack}>
        <AppText variant="small" tone="muted">
          Use the existing cloud vault from the account you link. This replaces this phone’s authenticators and your current shared vault.
        </AppText>
        <Button title="Link and replace" intent="danger" disabled={disabled} onPress={() => onChoose('replace')} />
      </View>
      <Button title="Cancel linking" intent="secondary" disabled={disabled} onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  options: { gap: 12 },
});
