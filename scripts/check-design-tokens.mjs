#!/usr/bin/env node
/**
 * Design-token consistency check.
 *
 * Verifies:
 *   1. `apps/web/src/design-tokens/index.ts` exists and exposes hex token values.
 *   2. Every hex value documented in `docs/DESIGN-SYSTEM.md` (table rows) exists
 *      in the token module (the single source of truth).
 *   3. No hardcoded hex appears in `.ts`/`.tsx` files under `apps/web/src`
 *      outside the `design-tokens/` directory (the "no hardcoded hex in
 *      components" guard).
 *
 * Usage (from repo root):
 *   node scripts/check-design-tokens.mjs                 # full check (1+2+3)
 *   node scripts/check-design-tokens.mjs --allow-hardcoded  # skips check 3 (Phase 0)
 *
 * Exit code 0 = pass, 1 = fail. CI runs the full check from Phase 1 onward.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const TOKEN_FILE = join(REPO_ROOT, "apps/web/src/design-tokens/index.ts");
const DESIGN_DOC = join(REPO_ROOT, "docs/DESIGN-SYSTEM.md");
const SRC_DIR = join(REPO_ROOT, "apps/web/src");
const TOKENS_DIR = join(SRC_DIR, "design-tokens");

const ALLOW_HARDCODED = process.argv.includes("--allow-hardcoded");

const HEX_RE = /#[0-9A-Fa-f]{6}/g;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const TS_FILE_RE = /\.(ts|tsx)$/;

// Documented values that are intentionally NOT expressed as hex in the token
// module. The scrim is an rgb() tuple per the Figma spec ("#000000 25%").
const NON_HEX_TOKEN_VALUES = new Map([
  ["#000000", "rgb(0 0 0 / 25%)"], // docs `color/scrim` ↔ token `colors.scrim`
]);

let failed = false;

function report(checkNum, label, ok, detail) {
  const status = ok ? "PASS" : "FAIL";
  console.log(`[${checkNum}/3] ${label} ... ${status}${detail ? ` (${detail})` : ""}`);
}

function readOrDie(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch (err) {
    report("?", "Read file", false, `cannot read ${filePath}: ${err.message}`);
    process.exit(1);
  }
}

// ---- Check 1: token module parses and contains hex values -----------------
const tokenSource = readOrDie(TOKEN_FILE);
const tokenHexes = new Set(tokenSource.match(HEX_RE) ?? []);
const check1Ok = tokenHexes.size > 0 && tokenSource.includes("export const colors");
report(
  1,
  "Design-token module",
  check1Ok,
  `${tokenHexes.size} hex value(s) in apps/web/src/design-tokens/index.ts`
);
if (!check1Ok) failed = true;

// ---- Check 2: every documented hex in the design doc exists in the tokens --
const docSource = readOrDie(DESIGN_DOC);
const docHexes = new Set();
for (const line of docSource.split("\n")) {
  if (!TABLE_ROW_RE.test(line)) continue;
  for (const match of line.matchAll(HEX_RE)) docHexes.add(match[0].toUpperCase());
}

const tokenHexesUpper = new Set([...tokenHexes].map((hex) => hex.toUpperCase()));
const missing = [...docHexes].filter((hex) => {
  if (tokenHexesUpper.has(hex)) return false;
  const expected = NON_HEX_TOKEN_VALUES.get(hex);
  return expected === undefined || !tokenSource.includes(expected);
});

report(
  2,
  "Doc ↔ token sync",
  missing.length === 0,
  `${docHexes.size} documented token hex value(s) verified`
);
if (missing.length > 0) {
  for (const hex of missing) console.error(`    MISSING from design-tokens/index.ts: ${hex}`);
  failed = true;
}

// ---- Check 3: no hardcoded hex in src/ outside design-tokens/ --------------
function collectHardcoded(dir, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === TOKENS_DIR || full.startsWith(`${TOKENS_DIR}/`)) continue;
      collectHardcoded(full, files);
    } else if (entry.isFile() && TS_FILE_RE.test(entry.name)) {
      const source = readFileSync(full, "utf8");
      const count = (source.match(HEX_RE) ?? []).length;
      if (count > 0) files.set(full, count);
    }
  }
  return files;
}

const hardcodedFiles = collectHardcoded(SRC_DIR, new Map());

if (ALLOW_HARDCODED) {
  report(3, "No hardcoded hex in src/", true, "SKIPPED (--allow-hardcoded) — guard active from Phase 1");
} else if (hardcodedFiles.size === 0) {
  report(3, "No hardcoded hex in src/", true, "no hardcoded hex outside design-tokens/");
} else {
  failed = true;
  report(
    3,
    "No hardcoded hex in src/",
    false,
    `${hardcodedFiles.size} file(s) contain hardcoded hex outside design-tokens/`
  );
  for (const [file, count] of hardcodedFiles) {
    console.error(`    ${relative(REPO_ROOT, file)}: ${count} hex value(s)`);
  }
}

console.log(
  failed
    ? "\nFAIL — design-token consistency check found problems."
    : "\nPASS — all design-token consistency checks passed."
);
process.exit(failed ? 1 : 0);
