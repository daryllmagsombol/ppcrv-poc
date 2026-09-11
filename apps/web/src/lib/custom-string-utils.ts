/**
 * Shared string transforms for the web app.
 * Static class so every page imports one namespace: CustomStringUtils.xxx()
 */

const SMALL_WORDS = new Set(['of', 'the', 'and', 'for', 'in', 'on', 'to', 'a', 'an']);

/** Words that must render exactly as-is (acronyms), never title-cased. */
const ACRONYMS = new Set(['BARMM']);

export class CustomStringUtils {
  /** "SENATOR OF PHILIPPINES" → "Senator of the Philippines"
   *  Lowercases articles/prepositions (of, the, and, etc.) unless they start
   *  the string, preserves acronyms (e.g. BARMM), and inserts "the"
   *  before "Philippines" (design copy). Expects ALL-CAPS input. */
  static toTitleCase(s: string): string {
    return s
      .toLowerCase()
      .split(' ')
      .map((w, i) => {
        const upper = w.toUpperCase();
        if (ACRONYMS.has(upper)) return upper;
        return i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1);
      })
      .map((w) => (w === 'Philippines' ? 'the Philippines' : w))
      .join(' ');
  }

  /** "ADMIN" → "Admin" · "webUser" → "Webuser" — capitalize first letter,
   *  lowercase the rest. */
  static capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  }
}
