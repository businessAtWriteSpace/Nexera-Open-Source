import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentRef } from 'react';
import { Animated, AppState, View, type FlatList, type FlatListProps, type LayoutRectangle } from 'react-native';
import type { VaultEntry } from '../vault/format';

type CellFrame = Pick<LayoutRectangle, 'y' | 'height'> & { index: number };
type CellView = ComponentRef<typeof View>;
type DragPosition = { from: number; to: number; height: number };
type Drag = DragPosition & {
  entries: VaultEntry[];
  startTop: number;
  startCenter: number;
  startY: number;
  pageY: number;
  claimed: boolean;
};
type SaveOrder = (next: VaultEntry[], expected: VaultEntry[]) => Promise<void>;

const edgeSize = 72;
const maxScrollStep = 16;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const AuthenticatorOrderContext = createContext<{
  drag: DragPosition | null;
  entries: VaultEntry[];
  record: (id: string, index: number, layout: Pick<LayoutRectangle, 'y' | 'height'>) => void;
  measure: (node: CellView, apply: (layout: Pick<LayoutRectangle, 'y' | 'height'>) => void) => void;
} | null>(null);

type CellProps = ComponentProps<NonNullable<FlatListProps<VaultEntry>['CellRendererComponent']>>;

export function AuthenticatorOrderCell({ index, item, onLayout, onFocusCapture, style, children }: CellProps) {
  const context = useContext(AuthenticatorOrderContext);
  const cell = useRef<CellView>(null);
  const measure = context?.measure;
  const record = context?.record;
  const entries = context?.entries;

  useEffect(() => {
    if (!cell.current || !measure || !record) return;
    // Some layouts only emit onLayout when the cell size changes, even if it moved to another slot.
    let current = true;
    measure(cell.current, (layout) => { if (current) record(item.id, index, layout); });
    return () => { current = false; };
  }, [entries, index, item.id, measure, record]);

  const drag = context?.drag;
  const offset = !drag ? 0
    : drag.from < index && index <= drag.to ? -drag.height
    : drag.to <= index && index < drag.from ? drag.height
    : 0;

  return (
    <View ref={cell} collapsable={false} style={style} onFocusCapture={onFocusCapture} onLayout={(event) => {
      onLayout?.(event);
      record?.(item.id, index, event.nativeEvent.layout);
    }}>
      <View style={drag?.from === index ? { opacity: 0 } : offset ? { transform: [{ translateY: offset }] } : undefined}>
        {children}
      </View>
    </View>
  );
}

export function useAuthenticatorReorder(entries: VaultEntry[], enabled: boolean, onSave: SaveOrder | undefined, onError: () => void) {
  const [drag, setDrag] = useState<DragPosition | null>(null);
  const [pendingOrder, setPendingOrder] = useState<{ next: VaultEntry[]; expected: VaultEntry[] } | null>(null);
  const [position] = useState(() => new Animated.Value(0));
  const list = useRef<FlatList<VaultEntry>>(null);
  const frames = useRef(new Map<string, CellFrame>()).current;
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const scrollOffset = useRef(0);
  const active = useRef<Drag | null>(null);
  const autoScrollFrame = useRef<number | null>(null);
  const saving = useRef(false);
  const record = useCallback((id: string, index: number, { y, height }: Pick<LayoutRectangle, 'y' | 'height'>) => {
    frames.set(id, { index, y, height });
  }, [frames]);
  const measure = useCallback((node: CellView, apply: (layout: Pick<LayoutRectangle, 'y' | 'height'>) => void) => {
    const content = list.current?.getNativeScrollRef()?.getInnerViewRef();
    if (content) node.measureLayout(content, (_x, y, _width, height) => apply({ y, height }), () => {});
  }, []);
  const ordered = pendingOrder?.expected === entries ? pendingOrder.next : entries;
  const currentDrag = active.current?.entries === entries ? drag : null;
  const context = useMemo(() => ({ drag: currentDrag, entries: ordered, record, measure }), [currentDrag, ordered, record, measure]);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollFrame.current !== null) cancelAnimationFrame(autoScrollFrame.current);
    autoScrollFrame.current = null;
  }, []);

  const cancel = useCallback(() => {
    active.current = null;
    stopAutoScroll();
    setDrag(null);
  }, [stopAutoScroll]);

  useEffect(() => {
    if (!enabled || (active.current && active.current.entries !== entries)) cancel();
  }, [cancel, enabled, entries]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') cancel();
    });
    return () => { subscription.remove(); stopAutoScroll(); };
  }, [cancel, stopAutoScroll]);

  function persist(from: number, to: number, expected: VaultEntry[]) {
    if (!enabled || !onSave || active.current || saving.current || from === to) return;
    const next = [...expected];
    const [entry] = next.splice(from, 1);
    if (!entry) return;
    next.splice(to, 0, entry);
    saving.current = true;
    setPendingOrder({ next, expected });
    void onSave(next, expected).catch(onError).finally(() => {
      saving.current = false;
      setPendingOrder(null);
    });
  }

  function start(index: number, pageY: number) {
    if (!enabled || !onSave || saving.current || active.current || entries.length < 2) return false;
    const frame = frames.get(entries[index]?.id);
    if (!frame || frame.index !== index || viewportHeight.current <= 0) return false;
    const startTop = frame.y - scrollOffset.current;
    position.setValue(startTop);
    active.current = {
      entries, from: index, to: index, height: frame.height, startTop,
      startCenter: frame.y + frame.height / 2, startY: pageY, pageY, claimed: false,
    };
    setDrag({ from: index, to: index, height: frame.height });
    return true;
  }

  function centerInViewport(current: Drag) {
    return current.startTop + current.pageY - current.startY + current.height / 2;
  }

  function updateTarget(current: Drag) {
    const middle = centerInViewport(current);
    const top = clamp(middle - current.height / 2, 0, Math.max(0, viewportHeight.current - current.height));
    position.setValue(top);
    const contentY = middle + scrollOffset.current;
    const direction = contentY < current.startCenter ? -1 : 1;
    // Compare the dragged center with measured row midpoints, starting at the original slot.
    let to = current.from;
    for (let index = current.from + direction; index >= 0 && index < current.entries.length; index += direction) {
      const frame = frames.get(current.entries[index].id);
      if (!frame || frame.index !== index || (contentY - frame.y - frame.height / 2) * direction < 0) break;
      to = index;
    }
    if (to !== current.to) {
      current.to = to;
      setDrag({ from: current.from, to, height: current.height });
    }
  }

  function autoScroll() {
    autoScrollFrame.current = null;
    const current = active.current;
    if (!current?.claimed) return;
    const center = centerInViewport(current);
    const edge = Math.min(edgeSize, viewportHeight.current / 3);
    const distance = center - clamp(center, edge, viewportHeight.current - edge);
    if (!distance) return;
    const step = clamp(distance / 4, -maxScrollStep, maxScrollStep);
    const offset = clamp(scrollOffset.current + step, 0, Math.max(0, contentHeight.current - viewportHeight.current));
    if (offset === scrollOffset.current) return;
    list.current?.scrollToOffset({ offset, animated: false });
    autoScrollFrame.current = requestAnimationFrame(autoScroll);
  }

  function move(pageY: number) {
    const current = active.current;
    if (!current?.claimed) return;
    current.pageY = pageY;
    updateTarget(current);
    if (autoScrollFrame.current === null) autoScrollFrame.current = requestAnimationFrame(autoScroll);
  }

  function finish(pageY: number) {
    const current = active.current;
    if (!current?.claimed) return;
    move(pageY);
    cancel();
    if (current.entries === entries) persist(current.from, current.to, entries);
  }

  return {
    entries: ordered,
    draggedEntry: currentDrag ? entries[currentDrag.from] : undefined,
    position,
    list,
    context,
    resize: (height: number) => { viewportHeight.current = height; },
    resizeContent: (_width: number, height: number) => { contentHeight.current = height; },
    scroll: (offset: number) => {
      scrollOffset.current = Math.max(0, offset);
      if (active.current?.claimed) updateTarget(active.current);
    },
    claim: () => {
      if (!active.current) return false;
      active.current.claimed = true;
      return true;
    },
    move,
    finish,
    cancel,
    controls: (index: number) => enabled && onSave && !pendingOrder && entries.length > 1 ? {
      start: (pageY: number) => start(index, pageY),
      release: () => { if (active.current && !active.current.claimed) cancel(); },
      up: index > 0 ? () => persist(index, index - 1, entries) : undefined,
      down: index < entries.length - 1 ? () => persist(index, index + 1, entries) : undefined,
    } : undefined,
  };
}
