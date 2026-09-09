/** Shared haptic feedback — used by the camera scanner and the keyboard-wedge hook. */
export function hapticPulse() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(50);
    }
  } catch {
    // ignore
  }
}
