import { useCallback, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { useColorScheme } from 'react-native';
import { AppearanceContext, resolveAppearance, type AppearanceMode } from './appearance';
import { readAppearancePreference, saveAppearancePreference } from './appearancePreferences';

export function AppearanceProvider({ children }: PropsWithChildren) {
  const device = useColorScheme();
  const [preference, setPreference] = useState<AppearanceMode | null>(null);

  useEffect(() => {
    let mounted = true;
    void readAppearancePreference().catch(() => null).then((stored) => {
      if (mounted) setPreference((selected) => selected ?? stored);
    });
    return () => { mounted = false; };
  }, []);

  const setAppearance = useCallback(async (mode: AppearanceMode) => {
    await saveAppearancePreference(mode);
    setPreference(mode);
  }, []);

  const mode = resolveAppearance(preference, device);
  const appearance = useMemo(() => ({ mode, setAppearance }), [mode, setAppearance]);

  return <AppearanceContext.Provider value={appearance}>{children}</AppearanceContext.Provider>;
}
