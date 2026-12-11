import { createContext, useContext } from 'react';
import { useColorScheme } from 'react-native';

export type AppearanceMode = 'light' | 'dark';

type Appearance = {
  mode: AppearanceMode;
  setAppearance: (mode: AppearanceMode) => Promise<void>;
};

export const AppearanceContext = createContext<Appearance | null>(null);

export function resolveAppearance(preference: AppearanceMode | null, device: AppearanceMode | null | undefined): AppearanceMode {
  return preference ?? (device === 'dark' ? 'dark' : 'light');
}

async function unavailable() {
  throw new Error('The appearance preference could not be saved.');
}

export function useAppearance(): Appearance {
  const appearance = useContext(AppearanceContext);
  const device = useColorScheme();
  return appearance ?? { mode: resolveAppearance(null, device), setAppearance: unavailable };
}
