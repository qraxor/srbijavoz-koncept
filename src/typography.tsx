import React from 'react';
import { StyleSheet, Text as RNText, type TextProps, type TextStyle } from 'react-native';
import { fontName } from './theme';

function familyFor(weight: TextStyle['fontWeight']): string {
  switch (String(weight)) {
    case '500':
      return fontName.medium;
    case '600':
      return fontName.semibold;
    case '700':
    case 'bold':
      return fontName.bold;
    case '800':
    case '900':
      return fontName.heading;
    default:
      return fontName.body;
  }
}

/**
 * App-wide Text with Onest as the default family and Unbounded for bold
 * headings. Existing styles can still override fontFamily when needed.
 */
export function Text({ style, ...rest }: TextProps) {
  const flat = StyleSheet.flatten(style) ?? {};
  const fontFamily = flat.fontFamily ?? familyFor(flat.fontWeight);
  return <RNText {...rest} style={[style, { fontFamily, fontWeight: 'normal' }]} />;
}

export default Text;
