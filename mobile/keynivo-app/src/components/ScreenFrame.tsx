import type { ComponentProps, PropsWithChildren } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '../theme/tokens';
import { ScreenHeader } from './ScreenHeader';

export function ScreenFrame({ children, ...header }: PropsWithChildren<ComponentProps<typeof ScreenHeader>>) {
  const theme = useTheme();

  return (
    <View style={[styles.frame, { backgroundColor: theme.background }]}>
      <ScreenHeader {...header} />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ frame: { flex: 1, minHeight: 0 } });
