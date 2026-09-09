/** Pure keystroke buffer for HID keyboard-wedge scanners.
    A wedge "types" decoded text as a rapid burst (~1-10ms/char) ending with
    Enter. An embedded newline in the QR payload is typed as an Enter key and
    is payload data, NOT a terminator — so the flush is driven by a silence
    gap: a human types far slower, so a >flushGapMs gap between keystrokes
    marks a stale burst. Bursts shorter than minChars are discarded (stray
    typing protection). */

export interface WedgeBufferState {
  chars: string;
  lastAt: number | null;
}

export interface WedgeFeedResult {
  state: WedgeBufferState;
  /** Non-null when a complete scan burst was flushed (>= minChars). */
  flushed: string | null;
}

export const WEDGE_FLUSH_GAP_MS = 100;
export const WEDGE_MIN_CHARS = 4;

export function feedWedgeKeystroke(
  state: WedgeBufferState,
  input: { key: string; now: number },
  opts: { flushGapMs?: number; minChars?: number } = {},
): WedgeFeedResult {
  const flushGapMs = opts.flushGapMs ?? WEDGE_FLUSH_GAP_MS;
  const minChars = opts.minChars ?? WEDGE_MIN_CHARS;

  // Non-printable keys (modifiers, arrows, Tab, …) never touch the buffer.
  // Enter IS buffered: it is how a wedge types an embedded newline in a
  // multi-line QR payload (see flush semantics in use-keyboard-wedge.ts).
  if (input.key.length !== 1 && input.key !== 'Enter') {
    return { state, flushed: null };
  }
  const char = input.key === 'Enter' ? '\n' : input.key;

  const isStale = state.lastAt !== null && input.now - state.lastAt > flushGapMs;
  if (isStale) {
    // New burst begins — flush the previous burst if it was long enough.
    return {
      state: { chars: char, lastAt: input.now },
      flushed: state.chars.length >= minChars ? state.chars : null,
    };
  }

  return {
    state: { chars: state.chars + char, lastAt: input.now },
    flushed: null,
  };
}
