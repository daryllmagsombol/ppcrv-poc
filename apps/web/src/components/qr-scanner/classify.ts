/** Receipt categories that make up a complete scan session.
    A national receipt needs NATIONAL + PARTY LIST; a BARMM receipt is a
    single LOCAL QR carrying both contests. Metadata completes either set. */
export const RECEIPT_SETS: string[][] = [
  ['NATIONAL', 'PARTY LIST'],
  ['LOCAL'],
];
export const METADATA_CATEGORY = 'Metadata';
export const KNOWN_CATEGORIES = [...new Set(RECEIPT_SETS.flat()), METADATA_CATEGORY];

/**
 * Extract the category label from a VCM QR text.
 *
 * Format A (multi-line):  "NATIONAL\ncontest_code:pos=votes|..."
 * Format B (single-line): "NATIONAL contest_code:pos=votes|..."
 *
 * Returns the category string ("NATIONAL", "PARTY LIST", "LOCAL") or null if unknown.
 */
export function classifyQr(raw: string): string | null {
  const text = raw.trim();

  // Metadata QR — comma-separated with stats block
  // (case-insensitive flag makes a-f redundant alongside A-F — Sonar: no
  // duplicate characters in a character class)
  if (/^\d+,\d{8,},[0-9A-F]+,[0-9A-F]+,RV=/i.test(text)) return METADATA_CATEGORY;

  // Extract category from VCM format
  const lines = text.split('\n');
  let category = '';
  if (lines.length >= 2) {
    // Format A: category on line 1
    category = lines[0].trim();
  } else {
    // Format B: category before "contest_code:" pattern
    // (regex.exec() instead of .match() — Sonar; `|` deduped out of the class)
    const colonMatch = /\s(\d+:[0-9|=]+)$/.exec(text);
    if (colonMatch) {
      const colonIndex = text.lastIndexOf(colonMatch[0]);
      category = text.slice(0, colonIndex).trim();
    }
  }

  return KNOWN_CATEGORIES.includes(category) ? category : null;
}

/** True once Metadata + every receipt of one receipt set has been captured. */
export function isScanComplete(captured: Set<string>): boolean {
  if (!captured.has(METADATA_CATEGORY)) return false;
  return RECEIPT_SETS.some(set => set.every(c => captured.has(c)));
}
