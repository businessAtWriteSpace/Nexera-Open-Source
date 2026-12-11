import { Pencil, Trash2 } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { fonts, useTheme } from '../theme/tokens';
import type { VaultEntry } from '../vault/crypto';
import { AppText, ErrorText, layout, pageLayout } from './ui';

const swipeSlop = 12;
const swipeThreshold = 64;
const swipeLimit = 84;
const expiryWarningSeconds = 5;
const clockError = 'Check your device’s date and time to generate codes.';

type ReorderActions = {
  start: (pageY: number) => boolean;
  release: () => void;
  up?: () => void;
  down?: () => void;
};

type Props = {
  entry: VaultEntry;
  code: string | null;
  remainingSeconds: number;
  remainingFraction: number;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
  reorder?: ReorderActions;
};

function Countdown({ remainingSeconds, remainingFraction, period, color }: {
  remainingSeconds: number;
  remainingFraction: number;
  period: number;
  color: string;
}) {
  const theme = useTheme();
  const size = period >= 1000 ? 76 : 58;
  const center = size / 2;
  const strokeWidth = 3;
  const radius = center - strokeWidth;
  const circumference = 2 * Math.PI * radius;

  return (
    <View style={[styles.timer, { width: size, height: size }]}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={center} cy={center} r={radius} fill="none" stroke={theme.border} strokeWidth={strokeWidth} />
        <Circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={[circumference, circumference]}
          strokeDashoffset={circumference * (1 - remainingFraction)}
          transform={`rotate(-90 ${center} ${center})`}
        />
      </Svg>
      <AppText numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={styles.timerText}>
        {remainingSeconds}
      </AppText>
    </View>
  );
}

export function AuthenticatorRow({ entry, code, remainingSeconds, remainingFraction, onCopy, onEdit, onDelete, reorder }: Props) {
  const theme = useTheme();
  const [translation] = useState(() => new Animated.Value(0));
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const heldReorder = useRef<ReorderActions | null>(null);
  const suppressCopy = useRef(false);
  const accountLabel = entry.issuer ? `${entry.issuer}: ${entry.account}` : entry.account;
  const midpoint = entry.digits / 2;
  const expiresSoon = remainingSeconds > 0 && remainingSeconds <= expiryWarningSeconds && remainingSeconds < entry.period;
  const codeColor = expiresSoon ? theme.expiringCode[expiryWarningSeconds - remainingSeconds] : theme.accentText;

  function startReorder({ nativeEvent }: GestureResponderEvent) {
    const pageY = touchStart.current?.y ?? nativeEvent.pageY;
    if (!reorder || !Number.isFinite(pageY)) return;
    suppressCopy.current = true;
    if (reorder.start(pageY)) heldReorder.current = reorder;
  }

  function releaseHold() {
    const held = heldReorder.current;
    heldReorder.current = null;
    held?.release();
  }

  function swipeOffset({ nativeEvent }: GestureResponderEvent) {
    const start = touchStart.current;
    if (!start || heldReorder.current) return 0;
    const x = nativeEvent.pageX - start.x;
    const y = nativeEvent.pageY - start.y;
    return Math.abs(x) > Math.abs(y) * 1.5 ? x : 0;
  }

  function updateSwipe(event: GestureResponderEvent) {
    const offset = swipeOffset(event);
    translation.setValue(Math.max(-swipeLimit, Math.min(swipeLimit, offset)));
  }

  function resetSwipe() {
    touchStart.current = null;
    Animated.spring(translation, { toValue: 0, useNativeDriver: true, speed: 28, bounciness: 0 }).start();
  }

  return (
    <View
      style={styles.row}
      onStartShouldSetResponderCapture={({ nativeEvent }) => {
        touchStart.current = nativeEvent.touches.length === 1 ? { x: nativeEvent.pageX, y: nativeEvent.pageY } : null;
        if (!touchStart.current) releaseHold();
        return false;
      }}
      onMoveShouldSetResponderCapture={(event) => Math.abs(swipeOffset(event)) >= swipeSlop}
      onResponderGrant={(event) => {
        updateSwipe(event);
        return true;
      }}
      onResponderMove={updateSwipe}
      onResponderTerminationRequest={() => true}
      onResponderTerminate={resetSwipe}
      onResponderRelease={(event) => {
        const offset = swipeOffset(event);
        resetSwipe();
        if (offset >= swipeThreshold) onEdit();
        else if (offset <= -swipeThreshold) onDelete();
      }}
    >
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[StyleSheet.absoluteFill, styles.swipeActions]}
      >
        <View style={[styles.swipeAction, styles.editAction, { backgroundColor: theme.accentSoft }]}>
          <Pencil color={theme.accentText} size={20} />
        </View>
        <View style={[styles.swipeAction, styles.deleteAction, { backgroundColor: theme.pressed }]}>
          <Trash2 color={theme.danger} size={20} />
        </View>
      </View>
      <Animated.View style={{ transform: [{ translateX: translation }] }}>
        <Pressable
          accessible
          accessibilityRole={code || reorder ? 'button' : undefined}
          accessibilityLabel={`${accountLabel}, ${code ? code.split('').join(' ') : clockError}`}
          accessibilityHint={code ? 'Copies the code.' : undefined}
          accessibilityValue={code ? { text: `${remainingSeconds} seconds remaining` } : undefined}
          accessibilityActions={[
            { name: 'edit', label: 'Edit authenticator' },
            { name: 'delete', label: 'Delete authenticator' },
            ...(reorder?.up ? [{ name: 'moveUp', label: 'Move up' }] : []),
            ...(reorder?.down ? [{ name: 'moveDown', label: 'Move down' }] : []),
          ]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (nativeEvent.actionName === 'edit') onEdit();
            if (nativeEvent.actionName === 'delete') onDelete();
            if (nativeEvent.actionName === 'moveUp') reorder?.up?.();
            if (nativeEvent.actionName === 'moveDown') reorder?.down?.();
          }}
          onLongPress={reorder ? startReorder : undefined}
          onPressIn={() => { if (!heldReorder.current) suppressCopy.current = false; }}
          onPressOut={releaseHold}
          onPress={code ? () => { if (!suppressCopy.current) onCopy(); } : undefined}
          style={({ pressed }) => [styles.pressable, { backgroundColor: pressed && code ? theme.pressed : theme.background }]}
        >
          <View style={styles.content}>
            <AppText variant="label" numberOfLines={1} ellipsizeMode="tail" style={styles.service}>{accountLabel}</AppText>
            {code ? (
              <View style={styles.codeRow}>
                <AppText variant="code" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} style={[layout.grow, { color: codeColor }]}>
                  {`${code.slice(0, midpoint)} ${code.slice(midpoint)}`}
                </AppText>
                <Countdown remainingSeconds={remainingSeconds} remainingFraction={remainingFraction} period={entry.period} color={codeColor} />
              </View>
            ) : <ErrorText message={clockError} />}
          </View>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { overflow: 'hidden' },
  pressable: { alignItems: 'center', paddingHorizontal: pageLayout.gutter, paddingVertical: 12 },
  content: { width: '100%', minWidth: 0, maxWidth: pageLayout.maxWidth, gap: 4 },
  service: { fontSize: 16, lineHeight: 22 },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  timer: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, flexShrink: 0 },
  timerText: { fontFamily: fonts.bold, fontSize: 18, lineHeight: 24, fontVariant: ['tabular-nums'] },
  swipeActions: { flexDirection: 'row' },
  swipeAction: { flex: 1, justifyContent: 'center', paddingHorizontal: pageLayout.gutter },
  editAction: { alignItems: 'flex-start' },
  deleteAction: { alignItems: 'flex-end' },
});
