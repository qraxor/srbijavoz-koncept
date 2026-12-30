import React, { PropsWithChildren, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, PressableProps, StyleProp, ViewStyle } from 'react-native';

export function ScreenMotion({ children, style }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  const progress = useRef(new Animated.Value(0)).current;
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReduceMotion(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion === null) return;
    if (reduceMotion) {
      progress.setValue(1);
      return;
    }
    Animated.timing(progress, { toValue: 1, duration: 220, useNativeDriver: true }).start();
  }, [progress, reduceMotion]);

  const motionStyle =
    reduceMotion !== false
      ? { opacity: 1 }
      : {
          opacity: progress,
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
        };
  return <Animated.View style={[{ flex: 1 }, style, motionStyle]}>{children}</Animated.View>;
}

/** Tracks the OS reduce-motion preference (null until the first async read resolves). */
export function useReducedMotion(): boolean | null {
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReduceMotion(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  return reduceMotion;
}

export function MotionPressable({ children, style, ...props }: PressableProps) {
  return (
    <Pressable {...props} style={(state) => [typeof style === 'function' ? style(state) : style, state.pressed && { transform: [{ scale: 0.985 }], opacity: 0.92 }]}>
      {children}
    </Pressable>
  );
}
