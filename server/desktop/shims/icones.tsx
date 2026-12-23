// Icônes Ionicons de l'app, sans le chargeur de polices du téléphone.
// @ts-nocheck
import React from 'react';
import { Text } from 'react-native-web';
import glyphes from '../../../node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json';
import police from '../../../node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.ttf';
document.fonts.add(new FontFace('ionicons', `url(${police})`));
document.fonts.load('16px ionicons');
export const Ionicons = ({ name, size = 12, color, style, ...p }) => (
  <Text selectable={false} aria-hidden {...p} style={[{ fontSize: size, color }, style, { fontFamily: 'ionicons', fontWeight: 'normal', fontStyle: 'normal' }]}>{String.fromCodePoint(glyphes[name] ?? 63)}</Text>
);
