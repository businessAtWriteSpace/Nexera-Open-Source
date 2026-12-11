import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useTheme } from '../theme/tokens';
import { AppText, Card, pageLayout } from './ui';

export function ScreenLoading({ title }: { title: string }) {
  const theme = useTheme();

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={title}
      accessibilityLiveRegion="polite"
      style={[styles.screen, { backgroundColor: theme.background }]}
    >
      <View style={styles.card}>
        <Card>
          <View style={[styles.icon, { backgroundColor: theme.accentSoft }]}>
            <ActivityIndicator size="large" color={theme.accent} />
          </View>
          <AppText variant="heading" style={styles.title}>{title}</AppText>
        </Card>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: pageLayout.gutter },
  card: { width: '100%', maxWidth: 360 },
  icon: { width: 56, height: 56, borderRadius: 16, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  title: { textAlign: 'center' },
});
