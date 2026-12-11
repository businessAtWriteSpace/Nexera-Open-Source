import { useIsFocused } from '@react-navigation/native';
import { getRandomValues } from 'expo-crypto';
import { Square, SquareCheck } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { ScreenFrame } from '../components/ScreenFrame';
import { ScreenLoading } from '../components/ScreenLoading';
import { AppText, Button, ErrorText, Screen, pageLayout } from '../components/ui';
import { TransferQr } from '../features/authenticators/TransferQr';
import { createTransferExport, TRANSFER_FRAME_INTERVAL, type TransferExport } from '../features/authenticators/transfer';
import { useTheme } from '../theme/tokens';
import type { VaultEntry } from '../vault/crypto';

export function TransferScreen({ entries, onBack }: { entries: VaultEntry[]; onBack: () => void }) {
  const theme = useTheme();
  const focused = useIsFocused();
  const [selected, setSelected] = useState(() => new Set(entries.map((entry) => entry.id)));
  const [transfer, setTransfer] = useState<TransferExport>();
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [error, setError] = useState('');
  const [preparing, setPreparing] = useState(false);
  const preparationFrame = useRef<number | null>(null);
  const chosen = entries.filter((entry) => selected.has(entry.id));
  const allSelected = entries.length === chosen.length;

  const cancelPreparation = useCallback(() => {
    if (preparationFrame.current !== null) cancelAnimationFrame(preparationFrame.current);
    preparationFrame.current = null;
  }, []);

  const reset = useCallback((message = '') => {
    cancelPreparation();
    setPreparing(false);
    setTransfer(undefined);
    setFrame(0);
    setPlaying(true);
    setError(message);
  }, [cancelPreparation]);

  useEffect(() => cancelPreparation, [cancelPreparation]);

  useEffect(() => {
    if (!focused) reset();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background') reset();
    });
    return () => listener.remove();
  }, [focused, reset]);

  useEffect(() => {
    if (!transfer) return;
    const timeout = setTimeout(() => reset('This transfer expired. Show a new transfer QR to continue.'), Math.max(0, transfer.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [reset, transfer]);

  useEffect(() => {
    if (!playing || !transfer || transfer.frames.length < 2) return;
    const interval = setInterval(() => setFrame((current) => (current + 1) % transfer.frames.length), TRANSFER_FRAME_INTERVAL);
    return () => clearInterval(interval);
  }, [playing, transfer]);

  function toggleSelection(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function showTransfer() {
    if (!chosen.length || !focused || AppState.currentState === 'background' || preparationFrame.current !== null) return;
    setError('');
    setPreparing(true);
    // Let the loading view paint before encoding large selections on the JS thread.
    preparationFrame.current = requestAnimationFrame(() => {
      preparationFrame.current = requestAnimationFrame(() => {
        preparationFrame.current = null;
        try {
          if (AppState.currentState !== 'background') {
            setTransfer(createTransferExport(chosen, (length) => getRandomValues(new Uint8Array(length))));
          }
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'Unable to generate a transfer QR code.');
        } finally {
          setPreparing(false);
        }
      });
    });
  }

  function leaveTransfer() {
    reset();
    onBack();
  }

  if (preparing) {
    return (
      <ScreenFrame title="Transfer authenticators" onBack={leaveTransfer}>
        <ScreenLoading title="Preparing transfer…" />
      </ScreenFrame>
    );
  }

  if (transfer) {
    const total = transfer.frames.length;
    const qrLabel = total === 1 ? 'Transfer QR code' : `Transfer QR code ${frame + 1} of ${total}`;
    return (
      <ScreenFrame title={total === 1 ? 'Transfer QR code' : 'Transfer QR codes'} onBack={leaveTransfer}>
        <Screen>
          <AppText tone="muted" style={styles.center}>On the new phone, open Add authenticator and tap Scan QR code.</AppText>
          <TransferQr value={transfer.frames[frame]} label={qrLabel} />
          {total > 1 && <>
            <AppText variant="small" tone="muted" style={styles.center}>QR code {frame + 1} of {total}</AppText>
            <View style={styles.controls}>
              <Button title={playing ? 'Pause' : 'Play'} intent="secondary" onPress={() => setPlaying((current) => !current)} />
              <Button title="Previous" intent="secondary" onPress={() => {
                setPlaying(false);
                setFrame((current) => (current + total - 1) % total);
              }} />
              <Button title="Next" intent="secondary" onPress={() => {
                setPlaying(false);
                setFrame((current) => (current + 1) % total);
              }} />
            </View>
          </>}
          <AppText variant="small" tone="muted" style={styles.center}>
            {total === 1 ? 'Keep this QR code private.' : 'Keep these QR codes private.'} The transfer contains the selected setup keys.
          </AppText>
          <Button title="Finish transfer" intent="secondary" onPress={() => reset()} />
        </Screen>
      </ScreenFrame>
    );
  }

  if (!entries.length) {
    return (
      <ScreenFrame title="Transfer authenticators" onBack={leaveTransfer}>
        <Screen>
          <AppText tone="muted">Add at least one authenticator before transferring to a new phone.</AppText>
        </Screen>
      </ScreenFrame>
    );
  }

  return (
    <ScreenFrame title="Transfer authenticators" onBack={leaveTransfer}>
      <View style={styles.selection}>
        <View style={styles.selectionHeader}>
          <AppText variant="label">{chosen.length} of {entries.length} selected</AppText>
          <Button title={allSelected ? 'Deselect all' : 'Select all'} intent="secondary"
            onPress={() => setSelected(allSelected ? new Set() : new Set(entries.map((entry) => entry.id)))} />
        </View>
        <FlatList
          data={entries}
          extraData={selected}
          keyExtractor={(entry) => entry.id}
          contentContainerStyle={styles.options}
          renderItem={({ item }) => {
            const checked = selected.has(item.id);
            const Check = checked ? SquareCheck : Square;
            const label = item.issuer ? `${item.issuer}: ${item.account}` : item.account;
            return (
              <Pressable accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={checked}
                onPress={() => toggleSelection(item.id)}
                style={({ pressed }) => [styles.option, {
                  borderColor: theme.border, backgroundColor: pressed ? theme.pressed : theme.surface,
                }]}>
                <Check size={21} color={checked ? theme.accentText : theme.muted} />
                <AppText variant="label" numberOfLines={2} style={styles.optionText}>{label}</AppText>
              </Pressable>
            );
          }}
        />
        <View style={styles.selectionFooter}>
          <ErrorText message={error} />
          <Button title="Show transfer QR" onPress={showTransfer} disabled={!chosen.length} />
        </View>
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  selection: { flex: 1, paddingHorizontal: pageLayout.gutter, alignSelf: 'center', width: '100%', maxWidth: pageLayout.maxWidth + pageLayout.gutter * 2 },
  selectionHeader: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between', paddingTop: 16, paddingBottom: 12 },
  options: { gap: 8, paddingVertical: 4 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 11, minHeight: 56,
    borderRadius: 16, borderWidth: StyleSheet.hairlineWidth,
  },
  optionText: { flex: 1, minWidth: 0 },
  selectionFooter: { gap: 8, paddingTop: 10, paddingBottom: 16 },
  center: { textAlign: 'center' },
  controls: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 8 },
});
