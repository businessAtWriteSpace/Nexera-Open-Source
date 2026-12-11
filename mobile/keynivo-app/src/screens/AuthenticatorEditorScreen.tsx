import { Eye, EyeOff, ScanLine, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { ScreenFrame } from '../components/ScreenFrame';
import { Button, Card, ErrorText, Field, IconButton, Screen, layout } from '../components/ui';
import { MAX_LABEL_LENGTH, MAX_SECRET_LENGTH, validateTotp, type TotpParameters } from '../features/authenticators/totp';
import { useTheme } from '../theme/tokens';

export function AuthenticatorEditorScreen({ initial, editing, busy, error, onBack, onSave, onScan, onDelete }: {
  initial: TotpParameters | null;
  editing: boolean;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSave: (entry: TotpParameters) => void;
  onScan: () => void;
  onDelete?: () => void;
}) {
  const theme = useTheme();
  const [issuer, setIssuer] = useState(initial?.issuer ?? '');
  const [account, setAccount] = useState(initial?.account ?? '');
  const [secret, setSecret] = useState(initial?.secret ?? '');
  const [showSecret, setShowSecret] = useState(false);
  const [validationError, setValidationError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const SecretIcon = showSecret ? EyeOff : Eye;

  function submit() {
    let entry: TotpParameters;
    try {
      entry = validateTotp({ ...initial, issuer, account, secret });
    } catch (cause) {
      setValidationError(cause instanceof Error ? cause.message : 'Check the authenticator details.');
      return;
    }
    setValidationError('');
    setDeleting(false);
    Keyboard.dismiss();
    onSave(entry);
  }

  return (
    <ScreenFrame title={editing ? 'Edit authenticator' : 'Add authenticator'} onBack={onBack} backDisabled={busy}>
      <Screen automaticallyAdjustKeyboardInsets>
        {!editing && <Button title="Scan QR code" intent="secondary" onPress={onScan} disabled={busy}
          icon={<ScanLine color={theme.accentText} size={20} />} />}
        <Card>
          <Field
            label="Service (optional)"
            value={issuer}
            onChangeText={setIssuer}
            autoComplete="off"
            autoCorrect={false}
            spellCheck={false}
            maxLength={MAX_LABEL_LENGTH + 1}
            editable={!busy}
          />
          <Field
            label="Account name"
            value={account}
            onChangeText={setAccount}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect={false}
            spellCheck={false}
            maxLength={MAX_LABEL_LENGTH + 1}
            editable={!busy}
          />
          {(!initial || editing) && (
            <View style={styles.setupKey}>
              <View style={layout.grow}>
                <Field
                  label="Setup key"
                  placeholder="Base32 key"
                  value={secret}
                  onChangeText={setSecret}
                  secureTextEntry={!showSecret}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  autoComplete="off"
                  importantForAutofill="no"
                  textContentType="none"
                  spellCheck={false}
                  maxLength={MAX_SECRET_LENGTH + 7}
                  editable={!busy}
                />
              </View>
              <View style={styles.secretToggle}>
                <IconButton label={showSecret ? 'Hide setup key' : 'Show setup key'} disabled={busy}
                  onPress={() => setShowSecret((visible) => !visible)}>
                  <SecretIcon color={theme.muted} size={20} />
                </IconButton>
              </View>
            </View>
          )}
        </Card>
        <ErrorText message={validationError || error} />
        <Button title="Save authenticator" disabled={busy && deleting} busy={busy && !deleting} onPress={submit} />
        {editing && onDelete ? <View style={[styles.danger, { borderTopColor: theme.border }]}>
          <Button title="Delete authenticator" intent="danger" disabled={busy && !deleting} busy={busy && deleting} onPress={() => {
            setDeleting(true);
            Keyboard.dismiss();
            onDelete();
          }}
            icon={<Trash2 color={theme.danger} size={18} />} />
        </View> : null}
      </Screen>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  setupKey: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  secretToggle: { paddingBottom: 2 },
  danger: { paddingTop: 16, borderTopWidth: StyleSheet.hairlineWidth },
});
