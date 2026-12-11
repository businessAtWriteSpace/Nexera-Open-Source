import { useIsFocused } from '@react-navigation/native';
import { Check, Search, X } from 'lucide-react-native';
import { useEffect, useMemo, useState, type ComponentProps, type PropsWithChildren, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, AppState, BackHandler, FlatList, Keyboard, Platform, StyleSheet, View } from 'react-native';
import { AuthenticatorActions } from '../components/AuthenticatorActions';
import { AuthenticatorRow } from '../components/AuthenticatorRow';
import { useConfirmation } from '../components/ConfirmationDialog';
import { AuthenticatorOrderCell, AuthenticatorOrderContext, useAuthenticatorReorder } from '../components/useAuthenticatorReorder';
import { AppText, Field, IconButton, pageLayout } from '../components/ui';
import { copyAuthenticatorCode } from '../features/authenticators/clipboard';
import { nextTotpTickDelay, totpAt, totpWindowAt } from '../features/authenticators/totp';
import { cloudOrderConflict } from '../services/vaultCloud';
import { useTheme } from '../theme/tokens';
import type { VaultEntry } from '../vault/crypto';

type AuthenticatorListProps = {
  entries: VaultEntry[];
  onAdd: () => void;
  onEdit: (entry: VaultEntry) => void;
  onDelete: (entry: VaultEntry) => Promise<void>;
  onReorder?: (next: VaultEntry[], expected: VaultEntry[]) => Promise<void>;
  orderConflict?: boolean;
  onSettings: () => void;
};

type Notice = { message: string; tone: 'success' | 'danger' };

const actionsBottom = 20;
const noop = () => {};

function TimedAuthenticatorRow({ entry, time, ...actions }: {
  entry: VaultEntry;
  time: number;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
  reorder?: ComponentProps<typeof AuthenticatorRow>['reorder'];
}) {
  const { start, secondsRemaining, fractionRemaining } = totpWindowAt(entry.period, time);
  const code = useMemo(() => start < 0 ? null : totpAt(entry, start).code, [entry, start]);

  return (
    <AuthenticatorRow
      entry={entry}
      code={code}
      remainingSeconds={secondsRemaining}
      remainingFraction={fractionRemaining}
      {...actions}
    />
  );
}

function AuthenticatorDivider() {
  const theme = useTheme();
  return (
    <View style={styles.listGutter}>
      <View style={[styles.width, styles.divider, { borderTopColor: theme.border }]} />
    </View>
  );
}

function AuthenticatorHeader({ children, searchToggle, useSystemWordmark }: PropsWithChildren<{
  searchToggle?: ReactNode;
  useSystemWordmark?: boolean;
}>) {
  const theme = useTheme();
  return (
    <View style={[styles.headerGutter, { borderBottomColor: theme.border }]}>
      <View style={styles.width}>
        <View style={styles.header}>
          <View style={styles.headerSide} />
          <AppText accessibilityRole="header" tone="accentText" numberOfLines={1} adjustsFontSizeToFit
            style={[styles.wordmark, useSystemWordmark && styles.systemWordmark]}>
            KEYNIVO
          </AppText>
          <View style={styles.headerSide}>{searchToggle}</View>
        </View>
        {children}
      </View>
    </View>
  );
}

export function AuthenticatorsStartupScreen({ useSystemWordmark }: { useSystemWordmark: boolean }) {
  const theme = useTheme();
  return (
    <View accessibilityState={{ busy: true }} style={[styles.screen, { backgroundColor: theme.background }]}>
      <AuthenticatorHeader useSystemWordmark={useSystemWordmark} />
      <AuthenticatorActions bottom={actionsBottom} right={pageLayout.gutter} expanded={false} disabled
        onToggle={noop} onAdd={noop} onSettings={noop} />
    </View>
  );
}

export function AuthenticatorsScreen({ entries, onAdd, onEdit, onDelete, onReorder, orderConflict, onSettings }: AuthenticatorListProps) {
  const theme = useTheme();
  const focused = useIsFocused();
  const confirm = useConfirmation();
  const [actionsExpanded, setActionsExpanded] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [time, setTime] = useState(Date.now);
  const [notice, setNotice] = useState<Notice | null>(null);
  const order = useAuthenticatorReorder(entries, focused && !searchOpen, onReorder, () => {
    showNotice('Could not save the authenticator order. Try again.', 'danger');
  });
  const orderedEntries = order.entries;

  useEffect(() => {
    if (!focused) {
      setActionsExpanded(false);
      setNotice(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      setTime(Date.now());
      // Realign after each tick so an app started mid-second still rolls over on the next UTC boundary.
      timer = setTimeout(update, nextTotpTickDelay(Date.now()));
    };
    const handleAppState = (state: string) => {
      clearTimeout(timer);
      if (state === 'active') update();
    };
    handleAppState(AppState.currentState ?? 'active');
    const subscription = AppState.addEventListener('change', handleAppState);
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [focused]);

  useEffect(() => {
    if (entries.length === 0) {
      setQuery('');
      setSearchOpen(false);
    }
  }, [entries.length]);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(null), notice.tone === 'success' ? 2_000 : 3_500);
    return () => clearTimeout(timeout);
  }, [notice]);

  useEffect(() => {
    if (!focused || !actionsExpanded) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setActionsExpanded(false);
      return true;
    });
    return () => subscription.remove();
  }, [focused, actionsExpanded]);

  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? orderedEntries.filter(({ account, issuer }) => `${issuer} ${account}`.toLocaleLowerCase().includes(term)) : orderedEntries;
  }, [orderedEntries, query]);

  function showNotice(message: string, tone: Notice['tone']) {
    setNotice({ message, tone });
    AccessibilityInfo.announceForAccessibility(message);
  }

  async function copyCode(entry: VaultEntry) {
    try {
      const at = Date.now();
      const { end: validUntil } = totpWindowAt(entry.period, at);
      const { code } = totpAt(entry, at);
      if (await copyAuthenticatorCode(code, validUntil)) {
        setTime(Date.now());
        showNotice('Code copied', 'success');
        return;
      }
    } catch {
      // Copy can fail if the system clipboard is unavailable.
    }
    showNotice('Could not copy the code. Try again.', 'danger');
  }

  function confirmDelete(entry: VaultEntry) {
    const account = entry.issuer ? `${entry.issuer} (${entry.account})` : entry.account;
    confirm({
      title: 'Delete this authenticator?',
      message: `Remove ${account} from Keynivo? Make sure you can still sign in to the service before deleting its code.`,
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        void onDelete(entry).catch(() => showNotice('Could not delete the authenticator. Try again.', 'danger'));
      },
    });
  }

  function toggleSearch() {
    setActionsExpanded(false);
    setSearchOpen(!searchOpen);
    if (searchOpen) {
      setQuery('');
      Keyboard.dismiss();
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <AuthenticatorHeader searchToggle={entries.length > 0 && (
        <IconButton label={searchOpen ? 'Close search' : 'Search authenticators'} onPress={toggleSearch}>
          {searchOpen ? <X color={theme.text} size={21} /> : <Search color={theme.text} size={21} />}
        </IconButton>
      )}>
        {searchOpen && entries.length > 0 && (
          <View style={styles.search}>
            <Field
              label="Search"
              placeholder="Service or account"
              value={query}
              onChangeText={setQuery}
              autoFocus
              autoCorrect={false}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              returnKeyType="search"
            />
          </View>
        )}
      </AuthenticatorHeader>
      {orderConflict && (
        <View style={styles.listGutter}>
          <AppText style={[styles.width, styles.orderNotice]} tone="muted" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {cloudOrderConflict}
          </AppText>
        </View>
      )}
      <View
        style={styles.listArea}
        onLayout={(event) => order.resize(event.nativeEvent.layout.height)}
        onMoveShouldSetResponderCapture={order.claim}
        onResponderGrant={(event) => order.move(event.nativeEvent.pageY)}
        onResponderMove={(event) => order.move(event.nativeEvent.pageY)}
        onResponderRelease={(event) => order.finish(event.nativeEvent.pageY)}
        onResponderTerminationRequest={() => false}
        onResponderTerminate={order.cancel}
      >
        <AuthenticatorOrderContext.Provider value={order.context}>
          <FlatList
            ref={order.list}
            data={filtered}
            keyExtractor={(entry) => entry.id}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            scrollEnabled={!order.draggedEntry}
            removeClippedSubviews={order.draggedEntry ? false : undefined}
            scrollEventThrottle={16}
            onScroll={(event) => order.scroll(event.nativeEvent.contentOffset.y)}
            onContentSizeChange={order.resizeContent}
            contentContainerStyle={[styles.list, actionsExpanded && styles.expandedList]}
            CellRendererComponent={AuthenticatorOrderCell}
            ItemSeparatorComponent={AuthenticatorDivider}
            ListEmptyComponent={(
              <View style={styles.listGutter}>
                <View style={[styles.width, styles.empty]}>
                  <AppText variant="heading">{entries.length ? 'No matching authenticators' : 'Add your first authenticator'}</AppText>
                  <AppText tone="muted">{entries.length
                    ? 'Try a different service or account name.'
                    : 'Use the menu to scan a setup QR code or enter a setup key.'}</AppText>
                </View>
              </View>
            )}
            renderItem={({ item, index }) => (
              <TimedAuthenticatorRow
                entry={item}
                time={time}
                onCopy={() => void copyCode(item)}
                onEdit={() => { setActionsExpanded(false); onEdit(item); }}
                onDelete={() => confirmDelete(item)}
                reorder={order.controls(index)}
              />
            )}
          />
        </AuthenticatorOrderContext.Provider>
        {order.draggedEntry && (
          <Animated.View
            pointerEvents="none"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.draggedRow, {
              borderColor: theme.accent, backgroundColor: theme.background, transform: [{ translateY: order.position }],
            }]}
          >
            <TimedAuthenticatorRow entry={order.draggedEntry} time={time} onCopy={noop} onEdit={noop} onDelete={noop} />
          </Animated.View>
        )}
      </View>
      {notice && focused && !order.draggedEntry && (
        <View pointerEvents="none" style={styles.noticePosition}>
          <View style={[styles.notice, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            {notice.tone === 'success' && <Check color={theme.accentText} size={18} />}
            <AppText variant="label" tone={notice.tone === 'danger' ? 'danger' : 'text'} style={styles.noticeText}>
              {notice.message}
            </AppText>
          </View>
        </View>
      )}
      {!order.draggedEntry && <AuthenticatorActions
        bottom={actionsBottom}
        right={pageLayout.gutter}
        expanded={actionsExpanded}
        onToggle={() => { Keyboard.dismiss(); setActionsExpanded(!actionsExpanded); }}
        onAdd={() => { setActionsExpanded(false); onAdd(); }}
        onSettings={() => { setActionsExpanded(false); onSettings(); }}
      />}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  width: { alignSelf: 'center', width: '100%', maxWidth: pageLayout.maxWidth },
  headerGutter: { paddingHorizontal: pageLayout.gutter, borderBottomWidth: StyleSheet.hairlineWidth },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 72, paddingVertical: 8 },
  headerSide: { width: 44 },
  wordmark: { flex: 1, textAlign: 'center', fontFamily: 'BebasNeue_400Regular', fontSize: 42, lineHeight: 48, letterSpacing: 1.6 },
  systemWordmark: { fontFamily: Platform.select({ ios: 'System', default: 'sans-serif' }), fontWeight: '700' },
  search: { paddingBottom: 14 },
  orderNotice: { paddingTop: 10, paddingBottom: 6 },
  listArea: { flex: 1, minHeight: 0, overflow: 'hidden' },
  draggedRow: {
    position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3, elevation: 6,
    borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000000', shadowOpacity: 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
  },
  list: { paddingBottom: 96 },
  expandedList: { paddingBottom: 216 },
  listGutter: { paddingHorizontal: pageLayout.gutter },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  empty: { gap: 6, paddingTop: 34 },
  noticePosition: { position: 'absolute', bottom: actionsBottom + 8, left: pageLayout.gutter, right: pageLayout.gutter + 72, alignItems: 'flex-start' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 360, borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 11 },
  noticeText: { flexShrink: 1 },
});
