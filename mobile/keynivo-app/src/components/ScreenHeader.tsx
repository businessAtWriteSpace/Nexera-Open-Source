import { ArrowLeft } from 'lucide-react-native';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useTheme } from '../theme/tokens';
import { AppText, IconButton, pageLayout } from './ui';

export function ScreenHeader({ title, onBack, backDisabled }: {
  title: string;
  onBack: () => void;
  backDisabled?: boolean;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();

  return (
    <View style={[styles.gutter, { borderBottomColor: theme.border }]}>
      <View style={[styles.header, width < 380 && styles.compactHeader]}>
        <IconButton label="Back" onPress={onBack} disabled={backDisabled}>
          <ArrowLeft color={theme.text} size={21} />
        </IconButton>
        <AppText variant="heading" accessibilityRole="header" style={[styles.title, width < 350 && styles.compactTitle]}>{title}</AppText>
        <View style={styles.spacer} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  gutter: { paddingHorizontal: pageLayout.gutter, borderBottomWidth: StyleSheet.hairlineWidth },
  header: {
    alignSelf: 'center', width: '100%', maxWidth: pageLayout.maxWidth, flexDirection: 'row', alignItems: 'center',
    minHeight: 56, paddingVertical: 6, gap: 12,
  },
  compactHeader: { gap: 0 },
  title: { flex: 1, textAlign: 'center' },
  compactTitle: { fontSize: 17, lineHeight: 24 },
  spacer: { width: 44 },
});
