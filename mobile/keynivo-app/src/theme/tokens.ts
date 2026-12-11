import { useAppearance } from './appearance';

export const fonts = {
  regular: 'PlusJakartaSans_400Regular',
  medium: 'PlusJakartaSans_500Medium',
  semibold: 'PlusJakartaSans_600SemiBold',
  bold: 'PlusJakartaSans_700Bold',
};

const light = {
  dark: false,
  background: '#F4F6F8',
  surface: '#FFFFFF',
  pressed: '#E9EDF1',
  text: '#17191C',
  muted: '#4E5864',
  border: '#D6DCE2',
  accent: '#1EA672',
  accentPressed: '#28BB82',
  accentText: '#087451',
  onAccent: '#061F16',
  accentSoft: '#DDF4EA',
  danger: '#A81B40',
  expiringCode: ['#B64C5C', '#BE3F51', '#C33247', '#C8233C', '#C8152F'],
};

const dark: typeof light = {
  dark: true,
  background: '#050709',
  surface: '#11191A',
  pressed: '#253331',
  text: '#F3F7F5',
  muted: '#B3C4BC',
  border: '#354544',
  accent: '#1EA672',
  accentPressed: '#28BB82',
  accentText: '#65D9A8',
  onAccent: '#061F16',
  accentSoft: '#13382B',
  danger: '#FF9BB3',
  expiringCode: ['#FFC0C7', '#FFA2AE', '#FF8295', '#FF6179', '#FF425F'],
};

export function useTheme() {
  return useAppearance().mode === 'dark' ? dark : light;
}
