import { StatusBar } from 'react-native';

import { colors } from '@/theme';

// Status bar for one screen. Every screen declares its own, because a screen stays mounted under the ones opened
// from it and its setting would otherwise carry over to them. `light` = white icons, for use over a photo.
export function AppStatusBar({ light = false }: { light?: boolean }) {
  return (
    <StatusBar
      barStyle={light ? 'light-content' : 'dark-content'}
      // Only used where Android does not draw edge to edge (Expo Go on Android 14): the colour behind the icons.
      backgroundColor={light ? colors.text : colors.background}
    />
  );
}
