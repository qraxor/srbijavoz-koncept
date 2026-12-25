import { createContext, useContext } from 'react';

export const lightColors = {
  bg: '#F3F0E8',
  surface: '#FFFFFF',
  ink: '#0E2142',
  muted: '#5B6781',
  accent: '#D6382E',
  soft: '#DDE6F5',
  success: '#1F7A4D',
  warning: '#B26A00',
  divider: '#E3DED2',
  switchOff: '#77839A',
  routeBlue: '#1D63DC',
  routeRed: '#D9383A',
  routeGreen: '#1E8E5A',
};
export const c = lightColors;
export const r = { card: 20, field: 16, pill: 20 };
export type ThemeName = 'light' | 'dark' | 'system';
export const darkColors = {
  bg: '#0B1730',
  surface: '#14264A',
  ink: '#F3F0E8',
  muted: '#C2CBDA',
  accent: '#D6382E',
  soft: '#24395F',
  success: '#54C58A',
  warning: '#FFC266',
  divider: '#344767',
  switchOff: '#4A6390',
  routeBlue: '#5B9BFF',
  routeRed: '#FF6B6D',
  routeGreen: '#4CD08A',
};
export type Colors = typeof lightColors;
const ColorsContext = createContext<Colors>(lightColors);
export const ColorsProvider = ColorsContext.Provider;
export const useColors = (): Colors => useContext(ColorsContext);
export const fontSize = (size: number, large: boolean): number => Math.round(size * (large ? 1.2 : 1));
export const fontName = {
  heading: 'Unbounded_700Bold',
  subheading: 'Unbounded_700Bold',
  body: 'Onest_400Regular',
  medium: 'Onest_500Medium',
  semibold: 'Onest_600SemiBold',
  bold: 'Onest_700Bold',
};
