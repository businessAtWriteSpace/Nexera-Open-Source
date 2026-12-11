import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AppState, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '../theme/tokens';
import { AppText, Button, pageLayout } from './ui';

type ConfirmationRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
};
type ShowConfirmation = (request: ConfirmationRequest) => void;

const ConfirmationContext = createContext<ShowConfirmation | null>(null);

export function useConfirmation() {
  const show = useContext(ConfirmationContext);
  if (!show) throw new Error('useConfirmation requires a ConfirmationProvider.');
  return show;
}

export function ConfirmationProvider({ children }: PropsWithChildren) {
  const theme = useTheme();
  const [request, setRequest] = useState<ConfirmationRequest | null>(null);
  const activeRequest = useRef<ConfirmationRequest | null>(null);
  const confirmedAction = useRef<(() => void) | null>(null);

  const show = useCallback<ShowConfirmation>((next) => {
    if (activeRequest.current || confirmedAction.current || AppState.currentState === 'background') return;
    Keyboard.dismiss();
    activeRequest.current = next;
    setRequest(next);
  }, []);

  const dismiss = useCallback(() => {
    activeRequest.current = null;
    setRequest(null);
  }, []);

  const runConfirmedAction = useCallback(() => {
    const action = confirmedAction.current;
    confirmedAction.current = null;
    if (AppState.currentState !== 'background') action?.();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        confirmedAction.current = null;
        dismiss();
      }
    });
    return () => subscription.remove();
  }, [dismiss]);

  useEffect(() => {
    // iOS waits for the presentation to dismiss before callbacks can open biometric UI.
    if (!request && Platform.OS !== 'ios') runConfirmedAction();
  }, [request, runConfirmedAction]);

  function confirm() {
    const current = activeRequest.current;
    if (!current) return;
    confirmedAction.current = current.onConfirm;
    dismiss();
  }

  return (
    <ConfirmationContext.Provider value={show}>
      {children}
      <Modal
        visible={request !== null}
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
        onRequestClose={dismiss}
        onDismiss={runConfirmedAction}
        accessibilityLabel={request?.title}
      >
        {request && (
          <SafeAreaView style={[styles.backdrop, { backgroundColor: theme.dark ? '#000000B3' : '#08120F7A' }]}>
            <Pressable
              accessible={false}
              importantForAccessibility="no"
              tabIndex={-1}
              onPress={dismiss}
              style={StyleSheet.absoluteFill}
            />
            <View
              accessibilityViewIsModal
              onAccessibilityEscape={dismiss}
              style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}
            >
              <ScrollView style={styles.scroll} contentContainerStyle={styles.message} bounces={false}>
                <AppText variant="heading" accessibilityRole="header">{request.title}</AppText>
                <AppText tone="muted">{request.message}</AppText>
              </ScrollView>
              <View style={styles.buttons}>
                <View style={styles.button}><Button title="Cancel" intent="secondary" onPress={dismiss} /></View>
                <View style={styles.button}>
                  <Button title={request.confirmLabel} intent={request.destructive ? 'danger' : 'primary'} onPress={confirm} />
                </View>
              </View>
            </View>
          </SafeAreaView>
        )}
      </Modal>
    </ConfirmationContext.Provider>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: pageLayout.gutter },
  panel: { width: '100%', maxWidth: 400, maxHeight: '100%', borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, padding: 20, gap: 18 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  message: { gap: 8 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { flexGrow: 1, flexBasis: 106 },
});
