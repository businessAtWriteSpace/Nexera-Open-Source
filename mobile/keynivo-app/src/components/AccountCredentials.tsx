import { base64urlnopad } from '@scure/base';
import { getRandomValues } from 'expo-crypto';
import { Eye, EyeOff } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '../theme/tokens';
import { AppText, Button, Card, ErrorText, Field, IconButton, pageLayout } from './ui';

type PasswordFieldProps = Pick<ComponentProps<typeof Field>,
  'label' | 'value' | 'onChangeText' | 'editable'> & {
  purpose?: 'current' | 'new';
};
type CodeRequest = { email: string; challenge: string };
type DescribeError = (cause: unknown) => string;
const passwordRequirements = 'Use at least 12 characters and up to 72 bytes for your password.';
const numericCode = /^\d{6}$/;

function PasswordField({ purpose = 'current', editable = true, ...props }: PasswordFieldProps) {
  const theme = useTheme();
  const [revealed, setRevealed] = useState(false);
  const visible = revealed && Boolean(props.value);
  const Icon = visible ? EyeOff : Eye;
  const autocomplete = purpose === 'new' ? 'new-password' : 'current-password';

  useEffect(() => {
    if (!props.value) setRevealed(false);
  }, [props.value]);

  return (
    <View>
      <Field {...props} editable={editable} secureTextEntry={!visible} autoComplete={autocomplete}
        autoCapitalize="none" autoCorrect={false} spellCheck={false} style={styles.passwordInput} />
      <View style={styles.passwordToggle}>
        <IconButton label={`${visible ? 'Hide' : 'Show'} ${props.label.toLowerCase()}`}
          disabled={!editable || !props.value} onPress={() => setRevealed((current) => !current)}>
          <Icon size={20} color={theme.muted} />
        </IconButton>
      </View>
    </View>
  );
}

function EmailField({ label = 'Email', value, onChangeText, editable }: {
  label?: string; value: string; onChangeText: (value: string) => void; editable: boolean;
}) {
  return <Field label={label} value={value} onChangeText={onChangeText} keyboardType="email-address"
    autoComplete="email" autoCapitalize="none" autoCorrect={false} maxLength={254} editable={editable} />;
}

function CodeField({ value, onChangeText, editable }: {
  value: string; onChangeText: (value: string) => void; editable: boolean;
}) {
  return <Field label="Verification code" value={value} onChangeText={(text) => onChangeText(text.replace(/\D/g, '').slice(0, 6))}
    autoComplete="one-time-code" keyboardType="number-pad" editable={editable} />;
}

function NewPasswords({ password, confirm, onPassword, onConfirm, editable }: {
  password: string; confirm: string; onPassword: (value: string) => void; onConfirm: (value: string) => void; editable: boolean;
}) {
  return (
    <>
      <PasswordField label="New password" purpose="new" value={password} onChangeText={onPassword} editable={editable} />
      <PasswordField label="Confirm new password" purpose="new" value={confirm} onChangeText={onConfirm} editable={editable} />
      <AppText variant="small" tone="muted">Use at least 12 characters.</AppText>
    </>
  );
}

function newPasswordError(password: string, confirm: string) {
  if ([...password].length < 12 || new TextEncoder().encode(password).length > 72) return passwordRequirements;
  return password === confirm ? '' : 'The passwords don’t match.';
}

function useCredentialRequest(active: boolean, disabled: boolean, describeError?: DescribeError) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reset = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setError('');
  }, []);

  useEffect(() => {
    if (!active) reset();
    return () => { request.current?.abort(); };
  }, [active, reset]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (!active || disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    Keyboard.dismiss();
    try {
      await action(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(describeError?.(cause) || 'Keynivo could not complete the request. Try again.');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return { busy, error, setError, reset, run };
}

export function CredentialSettings({
  email, active, disabled = false, onStartEmailChange, onConfirmEmailChange, onChangePassword, onForgotPassword, describeError,
}: {
  email: string;
  active: boolean;
  disabled?: boolean;
  onStartEmailChange: (newEmail: string, currentPassword: string, signal: AbortSignal) => Promise<string>;
  onConfirmEmailChange: (challenge: string, code: string, signal: AbortSignal) => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string, signal: AbortSignal) => Promise<void>;
  onForgotPassword: () => void;
  describeError?: DescribeError;
}) {
  const theme = useTheme();
  const [form, setForm] = useState<'email' | 'password' | null>(null);
  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState<CodeRequest | null>(null);
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const { busy, error, setError, reset, run } = useCredentialRequest(active, disabled, describeError);
  const editable = active && !disabled && !busy;

  useEffect(() => {
    if (active) return;
    setCurrentPassword('');
    setPassword('');
    setConfirm('');
    setCode('');
  }, [active]);

  function close() {
    Keyboard.dismiss();
    reset();
    setForm(null);
    setNewEmail('');
    setCurrentPassword('');
    setPassword('');
    setConfirm('');
    setPending(null);
    setCode('');
  }

  function requestEmailChange() {
    const destination = newEmail.trim().toLowerCase();
    if (!editable || !currentPassword || !destination) return;
    if (destination === email.toLowerCase()) {
      setError('Enter a different email address.');
      return;
    }
    void run(async (signal) => {
      const challenge = await onStartEmailChange(destination, currentPassword, signal);
      if (signal.aborted) return;
      setPending({ email: destination, challenge });
      setCurrentPassword('');
    });
  }

  function confirmEmailChange() {
    if (!editable || !pending || !numericCode.test(code)) return;
    void run(async (signal) => {
      await onConfirmEmailChange(pending.challenge, code, signal);
      if (!signal.aborted) {
        close();
        setNotice('Email address updated.');
      }
    });
  }

  function changePassword() {
    if (!editable || !currentPassword) return;
    const validation = newPasswordError(password, confirm);
    if (validation) { setError(validation); return; }
    void run(async (signal) => {
      await onChangePassword(currentPassword, password, signal);
      if (!signal.aborted) {
        close();
        setNotice('Password updated.');
      }
    });
  }

  const title = form === 'email' ? (pending ? 'Verify new email' : 'Change email') : 'Change password';
  const dismiss = () => { if (!busy) close(); };

  return (
    <Card>
      <AppText variant="heading" accessibilityRole="header">Email and password</AppText>
      <Button title="Change email" intent="secondary" disabled={!editable} onPress={() => { setNotice(''); setForm('email'); }} />
      <Button title="Change password" intent="secondary" disabled={!editable} onPress={() => { setNotice(''); setForm('password'); }} />
      {notice && <AppText variant="small" accessibilityLiveRegion="polite">{notice}</AppText>}
      <Modal
        visible={active && form !== null}
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={dismiss}
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
        accessibilityLabel={title}
      >
        <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <SafeAreaView style={[styles.backdrop, { backgroundColor: theme.dark ? '#000000B3' : '#08120F7A' }]}>
            <Pressable accessible={false} importantForAccessibility="no" tabIndex={-1}
              onPress={dismiss} style={StyleSheet.absoluteFill} />
            <View accessibilityViewIsModal onAccessibilityEscape={dismiss}
              style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <ScrollView style={styles.scroll} contentContainerStyle={styles.fields}
                keyboardShouldPersistTaps="handled" bounces={false}>
                <AppText variant="heading" accessibilityRole="header">{title}</AppText>
                {form === 'email' && (pending ? <>
                  <AppText tone="muted">Enter the six-digit code sent to {pending.email}.</AppText>
                  <CodeField value={code} onChangeText={setCode} editable={editable} />
                  <ErrorText message={error} />
                  <Button title="Confirm email change" busy={busy} disabled={!editable || !numericCode.test(code)} onPress={confirmEmailChange} />
                  <Button title="Request a new code" intent="secondary" disabled={!editable} onPress={() => {
                    setPending(null);
                    setCode('');
                    setError('');
                  }} />
                </> : <>
                  <EmailField label="New email" value={newEmail} onChangeText={setNewEmail} editable={editable} />
                  <PasswordField label="Current password" value={currentPassword} onChangeText={setCurrentPassword} editable={editable} />
                  <ErrorText message={error} />
                  <Button title="Send verification code" busy={busy} disabled={!editable || !currentPassword || !newEmail.trim()}
                    onPress={requestEmailChange} />
                </>)}
                {form === 'password' && <>
                  <PasswordField label="Current password" value={currentPassword} onChangeText={setCurrentPassword} editable={editable} />
                  <NewPasswords password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm} editable={editable} />
                  <ErrorText message={error} />
                  <Button title="Save password" busy={busy} disabled={!editable || !currentPassword || !password || !confirm}
                    onPress={changePassword} />
                  <Button title="Forgot password?" intent="secondary" disabled={!editable} onPress={() => {
                    close();
                    onForgotPassword();
                  }} />
                </>}
                <Button title="Cancel" intent="secondary" disabled={busy} onPress={dismiss} />
              </ScrollView>
            </View>
          </SafeAreaView>
        </KeyboardAvoidingView>
      </Modal>
    </Card>
  );
}

export function ForgotPassword({
  initialEmail = '', fixedEmail = false, active, disabled = false, onRequestCode, onResetPassword, onBack, onDone, describeError,
}: {
  initialEmail?: string;
  fixedEmail?: boolean;
  active: boolean;
  disabled?: boolean;
  onRequestCode: (email: string, signal: AbortSignal, requestNonce: string) => Promise<string>;
  onResetPassword: (challenge: string, code: string, newPassword: string, signal: AbortSignal) => Promise<void>;
  onBack: () => void;
  onDone: (email: string) => void;
  describeError?: DescribeError;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [pending, setPending] = useState<(CodeRequest & { resendAfter: number }) | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const codeAttempt = useRef<{ email: string; nonce: string } | null>(null);
  const { busy, error, setError, run } = useCredentialRequest(active, disabled, describeError);
  const editable = active && !disabled && !busy;

  useEffect(() => {
    if (active) return;
    setCode('');
    setPassword('');
    setConfirm('');
  }, [active]);

  function requestCode() {
    const destination = email.trim().toLowerCase();
    if (!editable || !destination) return;
    if (pending && Date.now() < pending.resendAfter) {
      setError('Wait one minute between reset emails. Check your inbox for the latest code.');
      return;
    }
    void run(async (signal) => {
      if (codeAttempt.current?.email !== destination) {
        codeAttempt.current = { email: destination, nonce: base64urlnopad.encode(getRandomValues(new Uint8Array(32))) };
      }
      const challenge = await onRequestCode(destination, signal, codeAttempt.current.nonce);
      if (signal.aborted) return;
      codeAttempt.current = null;
      setPending({ email: destination, challenge, resendAfter: Date.now() + 60_000 });
      setCode('');
      setPassword('');
      setConfirm('');
    });
  }

  function resetPassword() {
    if (!editable || !pending || !numericCode.test(code)) return;
    const validation = newPasswordError(password, confirm);
    if (validation) { setError(validation); return; }
    void run(async (signal) => {
      await onResetPassword(pending.challenge, code, password, signal);
      if (!signal.aborted) onDone(pending.email);
    });
  }

  return (
    <>
      <AppText variant="title" accessibilityRole="header">Reset password</AppText>
      {pending ? <>
        <AppText tone="muted">If {pending.email} is eligible for password reset, you’ll receive a six-digit code.</AppText>
        <CodeField value={code} onChangeText={setCode} editable={editable} />
        <NewPasswords password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm} editable={editable} />
        <ErrorText message={error} />
        <Button title="Reset password" busy={busy} disabled={!editable || !numericCode.test(code) || !password || !confirm}
          onPress={resetPassword} />
        <Button title="Request a new code" intent="secondary" disabled={!editable} onPress={requestCode} />
        {!fixedEmail && <Button title="Use a different email" intent="secondary" disabled={!editable} onPress={() => {
          codeAttempt.current = null;
          setPending(null);
          setCode('');
          setPassword('');
          setConfirm('');
          setError('');
        }} />}
      </> : <>
        {fixedEmail ? <AppText tone="muted">Send a password reset code to {email}.</AppText> : <>
          <AppText tone="muted">Enter the email you use to sign in to Keynivo.</AppText>
          <EmailField value={email} onChangeText={setEmail} editable={editable} />
        </>}
        <ErrorText message={error} />
        <Button title="Send reset code" busy={busy} disabled={!editable || !email.trim()} onPress={requestCode} />
      </>}
      <Button title="Back" intent="secondary" disabled={busy} onPress={onBack} />
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: pageLayout.gutter, paddingVertical: 16 },
  panel: { width: '100%', maxWidth: 440, maxHeight: '100%', borderRadius: 20, borderWidth: StyleSheet.hairlineWidth },
  scroll: { flexGrow: 0, flexShrink: 1 },
  fields: { gap: 12, padding: 20 },
  passwordInput: { paddingRight: 52 },
  passwordToggle: { position: 'absolute', right: 2, bottom: 2 },
});
