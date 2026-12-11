import { X } from 'lucide-react-native';
import { useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import policies from '../legal/policies.json';
import { useTheme } from '../theme/tokens';
import { AppText } from './ui';

type PolicyKey = keyof typeof policies;

export function SignupPolicies({ disabled }: { disabled: boolean }) {
  const [sheet, setSheet] = useState<{ key: PolicyKey; visible: boolean }>({ key: 'privacy', visible: false });
  const close = () => setSheet((current) => ({ ...current, visible: false }));

  function policyLink(key: PolicyKey, label: string) {
    return (
      <AppText
        variant="small"
        tone={disabled ? 'muted' : 'accentText'}
        accessibilityRole="link"
        accessibilityState={{ disabled }}
        style={styles.linkText}
        onPress={disabled ? undefined : () => {
          Keyboard.dismiss();
          setSheet({ key, visible: true });
        }}
      >{label}</AppText>
    );
  }

  return (
    <>
      <AppText variant="small" tone="muted">
        {'By creating an account, you agree to the '}{policyLink('terms', 'Terms and Conditions')}
        {' and acknowledge the '}{policyLink('privacy', 'Privacy Policy')}{'.'}
      </AppText>
      <PolicySheet policyKey={sheet.key} visible={sheet.visible} onClose={close} />
    </>
  );
}

export function PolicySheet({ policyKey, visible, onClose }: { policyKey: PolicyKey; visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const policy = policies[policyKey];

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
      accessibilityLabel={policy.title}
    >
      <SafeAreaView edges={['top', 'left', 'right']} style={styles.overlay}>
        <Pressable
          accessible={false}
          importantForAccessibility="no"
          tabIndex={-1}
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <SafeAreaView
          edges={['bottom']}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}
        >
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <AppText variant="heading" accessibilityRole="header" style={styles.title}>{policy.title}</AppText>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close policy"
              onPress={onClose}
              style={({ pressed }) => [styles.close, pressed && { backgroundColor: theme.pressed }]}
            >
              <X size={22} color={theme.text} />
            </Pressable>
          </View>
          <ScrollView
            key={policyKey}
            style={styles.scroll}
            contentContainerStyle={styles.content}
            bounces={false}
            overScrollMode="never"
          >
            {policy.sections.map(({ heading, paragraphs }) => (
              <View key={heading} style={styles.section}>
                <AppText variant="label" accessibilityRole="header">{heading}</AppText>
                {paragraphs.map((paragraph) => <AppText key={paragraph}>{paragraph}</AppText>)}
              </View>
            ))}
          </ScrollView>
        </SafeAreaView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  linkText: { textDecorationLine: 'underline' },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', paddingHorizontal: 12, backgroundColor: 'rgba(0, 0, 0, 0.55)' },
  sheet: {
    width: '100%', maxWidth: 640, height: '82%', maxHeight: 720,
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    borderWidth: 1, borderBottomWidth: 0, overflow: 'hidden',
  },
  header: {
    minHeight: 68, flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1 },
  close: { width: 44, height: 44, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  scroll: { flex: 1, minHeight: 0 },
  content: { padding: 20, gap: 18 },
  section: { gap: 6 },
});
