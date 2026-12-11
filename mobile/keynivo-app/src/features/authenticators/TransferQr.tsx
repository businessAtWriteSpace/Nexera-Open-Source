import qrcode from 'qrcode-generator';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

function createSymbol(value: string) {
  const symbol = qrcode(0, 'M');
  symbol.addData(value);
  symbol.make();
  const count = symbol.getModuleCount();
  const margin = 4;
  const segments: string[] = [];
  for (let row = 0; row < count; row++) {
    let start = 0;
    while (start < count) {
      if (!symbol.isDark(row, start)) {
        start++;
        continue;
      }
      let end = start + 1;
      while (end < count && symbol.isDark(row, end)) end++;
      const length = end - start;
      segments.push(`M${start + margin} ${row + margin}h${length}v1h-${length}z`);
      start = end;
    }
  }
  return { size: count + margin * 2, paths: segments.join('') };
}

export function TransferQr({ value, label }: { value: string; label: string }) {
  const { size, paths } = useMemo(() => createSymbol(value), [value]);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={styles.symbol}>
      <Svg width="100%" height="100%" viewBox={`0 0 ${size} ${size}`}>
        <Rect width={size} height={size} fill="#FFFFFF" />
        <Path d={paths} fill="#000000" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  symbol: { alignSelf: 'center', width: '100%', maxWidth: 340, aspectRatio: 1, backgroundColor: '#FFFFFF' },
});
