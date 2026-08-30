# ER Scanner (/qr-scanner) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a volunteer-only `/qr-scanner` page ("ER Scanner") that scans the same VCM QR codes as `/compare` but displays only the parsed scanned QR data (no DB comparison) and saves records via `/scan/upload` with blank `db_results` and `has_discrepancy: false`.

**Architecture:** New parse-only API endpoint `POST /api/scan/parse` reuses the existing parsing pipeline (VCM parse → position→name resolution → metadata parse → geography lookup) while skipping the DuckDB query and discrepancy computation. The web QR-scanner camera subsystem moves to `src/components/qr-scanner/` so both pages share it; a new `ScannedQrDataView` renders the single-column view. Route protection mirrors `/compare` in middleware and nav.

**Tech Stack:** NestJS 11 + class-validator + pg (API); Next.js 15 App Router, React 19, Tailwind with design tokens, jsQR (web); Jest 30 (API tests).

## Global Constraints

- Spec: `docs/superpowers/specs/2026-08-26-qr-scanner-page-design.md` (approved).
- No hardcoded hex colors in `apps/web` — Tailwind token classes only (`bg-surface`, `text-title`, `rounded-card`, …); ESLint enforces.
- Use `Number.parseInt()` not global `parseInt`; `globalThis` instead of bare `window`; `node:` prefix for node builtins; `<label htmlFor>` must match input `id`; no nested ternaries in JSX; no array index as React key; props typed `Readonly<{...}>`.
- API: no ORM; errors as framework exceptions; tests are mock-based units colocated in `__tests__/`; integration tests silently skip via `itDb()` pattern.
- Upload behavior MUST stay unchanged: qr-scanner uploads count toward the 2-scan limit and set `ref_precincts.validation_status` like `/compare`.
- Back-navigation after done/uploaded → `/validate`. Nav label exactly `ER Scanner`.

---

### Task 1: API — `POST /api/scan/parse` endpoint (service + DTO + controller)

**Files:**
- Modify: `apps/api/src/modules/scan/interfaces.ts`
- Create: `apps/api/src/modules/scan/dto/scan-parse.dto.ts`
- Modify: `apps/api/src/modules/scan/scan.service.ts`
- Modify: `apps/api/src/modules/scan/scan.controller.ts`
- Test: `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`, `apps/api/src/modules/scan/__tests__/scan.controller.spec.ts`

**Interfaces:**
- Consumes: existing private methods on `ScanService`: `extractPrecinctFromQr(dto)`, `parseQrData(dto): ContestResult[]`, `resolveQrPositions(qr): Promise<void>`, `parseMetadataQr(raw): VcmMetadata | null`.
- Produces: `ScanService.parse(dto: ScanParseDto): Promise<ParseResult>` where `ParseResult = { precinct_id: string; region?; province?; municipality?; barangay?; pollplace?; qr_parsed: ContestResult[]; qr_metadata?: VcmMetadata; warning?: string }`. Controller exposes `POST api/scan/parse`. Later tasks (web) consume the JSON shape of `ParseResult`.

- [ ] **Step 1: Add `ParseResult` interface**

In `apps/api/src/modules/scan/interfaces.ts`, append after `ComparisonResult`:

```ts
export interface ParseResult {
  precinct_id: string;
  region?: string;
  province?: string;
  municipality?: string;
  barangay?: string;
  pollplace?: string;
  qr_parsed: ContestResult[];
  /** Parsed metadata from the metadata QR, if available */
  qr_metadata?: VcmMetadata;
  /** Warning message if auto-detect failed */
  warning?: string;
}
```

And extend the import line at the top of `scan.service.ts`:

```ts
import { ComparisonResult, ContestResult, CandidateVote, Discrepancy, VcmMetadata, ParseResult } from './interfaces';
```

- [ ] **Step 2: Write failing unit tests for `parse`**

In `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`, add a new describe block inside the top-level `describe('ScanService (unit — mocks)')` (after the `compare` describe):

```ts
describe('parse', () => {
  it('returns parsed QR without querying Parquet/DuckDB', async () => {
    const svc = makeScanService();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

    const result = await svc.parse({
      precinct_id: '01010001',
      qr_raw_1: 'NATIONAL\n00399000:1=100',
    });

    expect(result.precinct_id).toBe('01010001');
    expect(result.qr_parsed.length).toBeGreaterThan(0);
    expect(result.qr_parsed[0].contest_code).toBe('00399000');
    expect(mockExecFileSync).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('db_results');
    expect(result).not.toHaveProperty('has_discrepancy');
    expect(result).not.toHaveProperty('discrepancy_details');
  });

  it('auto-detects precinct from metadata QR', async () => {
    const svc = makeScanService();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

    const result = await svc.parse({
      precinct_id: 'auto-detect',
      qr_raw_1: 'NATIONAL\n00399000:1=100',
      qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=3',
    });

    expect(result.precinct_id).toBe('10120012');
  });

  it('warns when auto-detect fails', async () => {
    const svc = makeScanService();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

    const result = await svc.parse({
      precinct_id: 'auto-detect',
      qr_raw_1: 'NATIONAL\n00399000:1=100',
    });

    expect(result.precinct_id).toBe('unknown');
    expect(result.warning).toContain('Could not auto-detect precinct');
  });

  it('includes geography lookup when the precinct is found', async () => {
    const svc = makeScanService();
    // First query = resolveQrPositions (position-based candidates), second = geography
    mockQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{ reg_name: 'NCR', prv_name: 'METRO MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1', pollplace: 'VC1' }],
        rowCount: 1,
      });

    const result = await svc.parse({
      precinct_id: '01010001',
      qr_raw_1: 'NATIONAL\n00399000:1=100',
    });

    expect(result.region).toBe('NCR');
    expect(result.province).toBe('METRO MANILA');
    expect(result.pollplace).toBe('VC1');
  });

  it('parses the metadata QR into qr_metadata', async () => {
    const svc = makeScanService();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

    const result = await svc.parse({
      precinct_id: '10120012',
      qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=3',
    });

    expect(result.qr_metadata).toEqual({
      type: '12',
      precinct_id: '10120012',
      report_hash: 'HASH1',
      result_hash: 'HASH2',
      registered_voters: 922,
      cast_ballots: 3,
      remaining_ballots: 0,
      voter_turnout_pct: 0,
    });
  });

  it('survives a geography lookup failure', async () => {
    const svc = makeScanService();
    mockQuery.mockRejectedValue(new Error('DB down'));

    const result = await svc.parse({
      precinct_id: '01010001',
      qr_raw_1: 'NATIONAL\n00399000:1=100',
    });

    expect(result.precinct_id).toBe('01010001');
    expect(result.qr_parsed.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `pnpm --filter @ppcrv/api test scan.service.unit.spec`
Expected: FAIL — `svc.parse is not a function`.

- [ ] **Step 4: Create `dto/scan-parse.dto.ts`**

```ts
import { ScanCompareDto } from './scan-compare.dto';

export class ScanParseDto extends ScanCompareDto {}
```

- [ ] **Step 5: Implement `ScanService.parse`**

In `apps/api/src/modules/scan/scan.service.ts`, add the import of `ScanParseDto` next to the existing DTO imports:

```ts
import { ScanParseDto } from './dto/scan-parse.dto';
```

Add this public method immediately after `compare()` (before `upload()`):

```ts
  /**
   * Parse scanned QR codes without comparing against DB results.
   * Same parsing pipeline as compare(), but no Parquet/DuckDB query and
   * no discrepancy computation — used by the /qr-scanner page.
   */
  async parse(dto: ScanParseDto): Promise<ParseResult> {
    let warning: string | undefined;

    // Auto-detect precinct from QR if not provided
    let precinctId = dto.precinct_id;
    if (precinctId === 'auto-detect' || !precinctId) {
      const detected = this.extractPrecinctFromQr(dto);
      if (detected) {
        precinctId = detected;
      } else {
        precinctId = 'unknown';
        warning = 'Could not auto-detect precinct from scanned QR codes. Did you scan a metadata QR?';
      }
    }

    const qrParsed = this.parseQrData(dto);

    // Resolve VCM position numbers to real candidate names
    await this.resolveQrPositions(qrParsed);

    // Parse metadata QR (try all 3, pick the first match)
    const qrMetadata =
      this.parseMetadataQr(dto.qr_raw_1 || '') ??
      this.parseMetadataQr(dto.qr_raw_2 || '') ??
      this.parseMetadataQr(dto.qr_raw_3 || '') ??
      undefined;

    // Look up geography for the response (best-effort)
    let region, province, municipality, barangay, pollplace;
    try {
      const geo = await this.pool.query(
        `SELECT reg_name, prv_name, mun_name, brgy_name, pollplace
         FROM ref_precincts WHERE acm_id = $1`,
        [precinctId],
      );
      if (geo.rows.length > 0) {
        region = geo.rows[0].reg_name;
        province = geo.rows[0].prv_name;
        municipality = geo.rows[0].mun_name;
        barangay = geo.rows[0].brgy_name;
        pollplace = geo.rows[0].pollplace;
      }
    } catch {
      // Geography lookup is best-effort
    }

    return {
      precinct_id: precinctId,
      region,
      province,
      municipality,
      barangay,
      pollplace,
      qr_parsed: qrParsed,
      qr_metadata: qrMetadata,
      warning,
    };
  }
```

- [ ] **Step 6: Run unit tests to verify they pass**

Run: `pnpm --filter @ppcrv/api test scan.service.unit.spec`
Expected: PASS (all existing tests still green).

- [ ] **Step 7: Add controller route + failing controller test**

In `apps/api/src/modules/scan/scan.controller.ts`, add the import and route:

```ts
import { ScanParseDto } from './dto/scan-parse.dto';
```

```ts
  @Post('parse')
  async parse(@Body() dto: ScanParseDto) {
    return this.scanService.parse(dto);
  }
```

In `apps/api/src/modules/scan/__tests__/scan.controller.spec.ts`, add inside the top-level describe (after the `POST /api/scan/compare` block):

```ts
  describe('POST /api/scan/parse', () => {
    itDb('should return parsed result without comparison fields', async () => {
      const result = await controller.parse({
        precinct_id: precinctId,
      });
      expect(result).toHaveProperty('precinct_id', precinctId);
      expect(result).toHaveProperty('qr_parsed');
      expect(result).not.toHaveProperty('has_discrepancy');
      expect(result).not.toHaveProperty('db_results');
    });
  });
```

- [ ] **Step 8: Run the full API scan test suite**

Run: `pnpm --filter @ppcrv/api test scan`
Expected: PASS (controller `itDb` tests skip silently when PostgreSQL is unavailable).

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/modules/scan
git commit -m "feat(api): add POST /api/scan/parse parse-only QR endpoint"
```

---

### Task 2: Web — move qr-scanner subsystem + extract classify helpers to shared location

**Files:**
- Move: `apps/web/src/app/compare/components/qr-scanner/` → `apps/web/src/components/qr-scanner/` (7 entries: `index.tsx`, `state-machine.ts`, `use-camera.ts`, `use-qr-decoder.ts`, `decoders/`, `geometry.ts`, `qr-overlay.tsx`)
- Move: `apps/web/src/app/compare/components/category-progress.tsx` → `apps/web/src/components/category-progress.tsx` (the new page needs it too)
- Create: `apps/web/src/components/qr-scanner/classify.ts`
- Modify: `apps/web/src/app/compare/page.tsx`

**Interfaces:**
- Produces: `QRScanner` (props unchanged from current `QRScannerProps`), `CategoryProgress` (props unchanged), and from `classify.ts`: `RECEIPT_SETS: string[][]`, `METADATA_CATEGORY = 'Metadata'`, `KNOWN_CATEGORIES: string[]`, `classifyQr(raw: string): string | null`, `isScanComplete(captured: Set<string>): boolean`. Tasks 3–5 consume these via `@/components/...` imports.

- [ ] **Step 1: Move the directories with git mv**

```bash
git mv apps/web/src/app/compare/components/qr-scanner apps/web/src/components/qr-scanner
git mv apps/web/src/app/compare/components/category-progress.tsx apps/web/src/components/category-progress.tsx
```

(Internal relative imports inside the subsystem — e.g. `./decoders`, `./state-machine` — stay valid because the whole directory moves together.)

- [ ] **Step 2: Create `apps/web/src/components/qr-scanner/classify.ts`**

Move the classification logic verbatim out of `compare/page.tsx` (lines 16–79 today):

```ts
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
```

- [ ] **Step 3: Update `compare/page.tsx` to import from shared locations**

Replace the imports at the top of `apps/web/src/app/compare/page.tsx`:

```tsx
import { useState, useCallback, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { QRScanner } from '@/components/qr-scanner';
import { CategoryProgress } from '@/components/category-progress';
import { ComparisonView } from './components/comparison-view';
import {
  classifyQr,
  isScanComplete,
  METADATA_CATEGORY,
  KNOWN_CATEGORIES,
} from '@/components/qr-scanner/classify';
```

Then delete the now-duplicated definitions from `compare/page.tsx`: the `RECEIPT_SETS`, `METADATA_CATEGORY`, `KNOWN_CATEGORIES` constants, the `classifyQr` function, and the `isScanComplete` function (everything between the `Stage` type and the `ComparisonResult` interface). Everything else in the file stays as-is.

- [ ] **Step 4: Verify lint + typecheck + build**

Run: `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: no errors. If `next build` reports unresolved imports, fix the paths and re-run.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components apps/web/src/app/compare/page.tsx
git commit -m "refactor(web): move qr-scanner subsystem and classify helpers to shared components"
```

---

### Task 3: Web — `ScannedQrDataView` component

**Files:**
- Create: `apps/web/src/components/scanned-qr-data-view.tsx`

**Interfaces:**
- Consumes: nothing yet.
- Produces: `ScannedQrDataView(props: ScannedQrDataViewProps)` with props `{ precinct_id: string; region?: string; province?: string; municipality?: string; barangay?: string; pollplace?: string; qr_parsed: ContestResult[]; qr_metadata?: VcmMetadata; warning?: string; onUpload: () => void; uploading?: boolean }`. Task 4 renders it with the response of `POST /api/scan/parse`.

- [ ] **Step 1: Create the component**

Single-column layout mirroring the "Scanned QR Data" side of `ComparisonView` (header card, system warning, RAW-QR warning, metadata card, contest tables, upload button). No DB column, no match/discrepancy badge, no discrepancy list.

```tsx
'use client';

interface CandidateVote {
  candidate: string;
  party: string;
  votes: number;
}

interface ContestResult {
  contest_code: string;
  contest_name: string;
  category: string;
  candidates: CandidateVote[];
}

interface VcmMetadata {
  type: string;
  precinct_id: string;
  report_hash: string;
  result_hash: string;
  registered_voters: number;
  cast_ballots: number;
  remaining_ballots: number;
  voter_turnout_pct: number;
}

interface ScannedQrDataViewProps {
  precinct_id: string;
  region?: string;
  province?: string;
  municipality?: string;
  barangay?: string;
  pollplace?: string;
  qr_parsed: ContestResult[];
  qr_metadata?: VcmMetadata;
  warning?: string;
  onUpload: () => void;
  uploading?: boolean;
}

/** BARMM contests have no category mapping — hide the badge instead of
    showing a meaningless "Unknown" label next to the resolved name. */
function showCategoryBadge(category: string): boolean {
  return category.trim().toUpperCase() !== 'UNKNOWN';
}

function ContestTable({
  contest,
}: Readonly<{ contest: ContestResult }>) {
  return (
    <div className="mb-6">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-base font-bold text-title">
          {contest.contest_name}
        </h3>
        {showCategoryBadge(contest.category) && (
          <span className="rounded bg-zebra px-2 py-0.5 text-xs font-semibold uppercase text-title">
            {contest.category}
          </span>
        )}
      </div>
      {/* overflow-x-auto so candidate/votes cells scroll horizontally on mobile */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] border-t-2 border-b-2 border-divider">
          <thead>
            <tr className="text-left text-xs font-semibold uppercase tracking-widest text-body">
              <th className="px-3 py-2">Candidate</th>
              <th className="px-3 py-2 text-right">Votes</th>
            </tr>
          </thead>
          <tbody>
            {contest.candidates.map(c => (
              <tr key={`${contest.contest_code}-${c.candidate}`} className="even:bg-zebra">
                <td className="px-3 py-1.5 text-sm font-medium text-title">
                  {c.candidate}
                </td>
                <td className="px-3 py-1.5 text-right font-mono text-sm tabular-nums text-title">
                  {c.votes.toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ScannedQrDataView({
  precinct_id,
  region,
  province,
  municipality,
  barangay,
  pollplace,
  qr_parsed,
  qr_metadata,
  warning,
  onUpload,
  uploading,
}: Readonly<ScannedQrDataViewProps>) {
  const contestCodes = Array.from(
    new Set(qr_parsed.map(c => c.contest_code)),
  ).filter(c => c !== 'RAW');
  const hasRawQR = qr_parsed.some(c => c.contest_code === 'RAW');

  return (
    <div className="space-y-6">
      {/* Header card */}
      <div className="rounded-card border border-border bg-surface p-4 shadow-card">
        <h2 className="text-2xl font-bold text-title">
          Precinct: {precinct_id}
        </h2>
        {region && (
          <p className="mt-1 text-sm text-body">
            {[barangay, municipality, province, region].filter(Boolean).join(' › ')}
            {pollplace && <span className="ml-2 text-legend">| {pollplace}</span>}
          </p>
        )}
      </div>

      {/* System warning (auto-detect failed, geography lookup error, etc.) */}
      {warning && (
        <div className="rounded-card border border-orange-300 bg-orange-50 p-4">
          <p className="text-sm font-medium text-orange-800">{warning}</p>
        </div>
      )}

      {/* Raw unparsed QR data warning */}
      {hasRawQR && (
        <div className="rounded-card border border-yellow-200 bg-yellow-50 p-4">
          <p className="text-sm text-yellow-800">
            Some QR codes could not be parsed as structured data. Raw text is shown below.
          </p>
          <pre className="mt-2 max-h-48 overflow-y-auto overflow-x-auto rounded bg-yellow-100 p-2 text-xs text-yellow-900">
            {qr_parsed
              .filter(c => c.contest_code === 'RAW')
              .map(c => c.candidates.map(cd => cd.candidate).join('\n'))
              .join('\n---\n')}
          </pre>
        </div>
      )}

      {/* Metadata from the metadata QR */}
      {qr_metadata && (
        <div className="rounded-card border border-border bg-surface p-4 shadow-card">
          <h3 className="mb-3 text-lg font-bold text-title">Report Metadata</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                Report Hash
              </p>
              <p className="break-all font-mono text-xs text-title">
                {qr_metadata.report_hash}
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                Result Hash
              </p>
              <p className="break-all font-mono text-xs text-title">
                {qr_metadata.result_hash}
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                Voter Turnout
              </p>
              <p className="font-mono text-sm text-title">
                {qr_metadata.registered_voters.toLocaleString()} registered
                <span className="mx-1.5 text-legend">|</span>
                {qr_metadata.cast_ballots.toLocaleString()} cast
                <span className="mx-1.5 text-legend">|</span>
                {qr_metadata.voter_turnout_pct}%
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                VCM Type
              </p>
              <p className="font-mono text-sm text-title">{qr_metadata.type}</p>
            </div>
          </div>
        </div>
      )}

      {/* Scanned QR Data tables */}
      <div>
        <h3 className="mb-4 text-lg font-bold text-title">
          Scanned QR Data
        </h3>
        {contestCodes.map(code => {
          const contest = qr_parsed.find(c => c.contest_code === code);
          if (!contest) return null;
          return <ContestTable key={`qr-${code}`} contest={contest} />;
        })}
        {contestCodes.length === 0 && !hasRawQR && (
          <div className="rounded-card border border-dashed border-border p-8 text-center text-sm text-legend">
            No QR data scanned
          </div>
        )}
      </div>

      {/* Upload button */}
      <div className="flex justify-center pt-4">
        <button
          onClick={onUpload}
          disabled={uploading}
          className="rounded-card bg-primary border-2 border-primary px-8 py-3 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
        >
          {uploading ? 'Uploading...' : 'Upload & Save'}
        </button>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Verify lint passes**

Run: `pnpm --filter @ppcrv/web lint`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/components/scanned-qr-data-view.tsx
git commit -m "feat(web): add ScannedQrDataView single-column scan record view"
```

---

### Task 4: Web — `/qr-scanner` page

**Files:**
- Create: `apps/web/src/app/qr-scanner/page.tsx`

**Interfaces:**
- Consumes: `QRScanner`, `CategoryProgress`, `classifyQr`, `isScanComplete`, `KNOWN_CATEGORIES` (Task 2), `ScannedQrDataView` (Task 3), API endpoints `POST /api/scan/parse` (Task 1) and `POST /api/scan/upload` (existing).
- Produces: route `/qr-scanner`.

- [ ] **Step 1: Create the page**

Same flow/state machine as `compare/page.tsx`; differences: calls `/scan/parse`, renders `ScannedQrDataView`, uploads with `db_results: []` / `has_discrepancy: false`, back-links go to `/validate`, title "Scan Election Returns".

```tsx
'use client';

import { useState, useCallback, Suspense } from 'react';
import { useRouter } from 'next/navigation';
import { QRScanner } from '@/components/qr-scanner';
import { CategoryProgress } from '@/components/category-progress';
import { ScannedQrDataView } from '@/components/scanned-qr-data-view';
import {
  classifyQr,
  isScanComplete,
  KNOWN_CATEGORIES,
} from '@/components/qr-scanner/classify';

function getApiUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}
const API_URL = getApiUrl();

type Stage = 'idle' | 'scanning' | 'parsing' | 'done' | 'uploaded' | 'error';

interface ParseResult {
  precinct_id: string;
  region?: string;
  province?: string;
  municipality?: string;
  barangay?: string;
  pollplace?: string;
  qr_parsed: any[];
  qr_metadata?: any;
  warning?: string;
}

export default function QrScannerPage() {
  return (
    <Suspense>
      <QrScannerPageInner />
    </Suspense>
  );
}

function QrScannerPageInner() {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>('idle');
  const [qrData, setQrData] = useState<Map<string, string>>(new Map());
  const [allScanned, setAllScanned] = useState(false);
  const [parsed, setParsed] = useState<ParseResult | null>(null);
  const [error, setError] = useState<string>('');
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<{ validation_status: string; scan_count: number } | null>(null);

  const triggerParse = useCallback(async (captured: Map<string, string>) => {
    setStage('parsing');
    setError('');
    try {
      const values = Array.from(captured.values());
      const res = await fetch(`${API_URL}/scan/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          precinct_id: 'auto-detect',
          qr_raw_1: values[0] || '',
          qr_raw_2: values[1] || '',
          qr_raw_3: values[2] || '',
        }),
      });
      if (!res.ok) throw new Error('Failed to parse QR data');
      const data = await res.json();
      setParsed(data);
      setStage('done');
    } catch (err: any) {
      setError(err.message || 'Failed to parse QR data');
      setStage('error');
    }
  }, []);

  const handleScanResult = useCallback(
    (decodedText: string) => {
      setPendingText(decodedText);
    },
    [],
  );

  const handleConfirmAndNext = useCallback(() => {
    if (!pendingText) return;

    const cat = classifyQr(pendingText);
    if (cat) {
      if (qrData.has(cat)) return;
      const updated = new Map(qrData);
      updated.set(cat, pendingText);
      setQrData(updated);

      const capturedCats = new Set([
        ...Array.from(qrData.keys()).filter(k => KNOWN_CATEGORIES.includes(k)),
        cat,
      ]);
      if (isScanComplete(capturedCats)) {
        setAllScanned(true);
      }
    } else {
      const updated = new Map(qrData);
      updated.set(`Unknown-${Date.now()}`, pendingText);
      setQrData(updated);
    }
    setPendingText(null);
  }, [pendingText, qrData]);

  /** User wants to re-scan the current slot */
  const handleReject = useCallback(() => {
    setPendingText(null);
  }, []);

  /** Called via the "Show Scanned Data" button */
  const handleDoneScanning = useCallback(() => {
    triggerParse(qrData);
  }, [qrData, triggerParse]);

  const handleUpload = useCallback(async () => {
    if (!parsed) return;
    setIsUploading(true);
    try {
      const values = Array.from(qrData.values());
      const res = await fetch(`${API_URL}/scan/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          precinct_id: parsed.precinct_id,
          qr_raw_1: values[0] || '',
          qr_raw_2: values[1] || '',
          qr_raw_3: values[2] || '',
          qr_parsed: parsed.qr_parsed,
          db_results: [],
          has_discrepancy: false,
          discrepancy_details: [],
          scanned_by: 'Volunteer',
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || 'Upload failed');
      }
      const data = await res.json();
      setUploadStatus({ validation_status: data.validation_status, scan_count: data.scan_count });
      setIsUploading(false);
      setStage('uploaded');
    } catch (err: any) {
      setIsUploading(false);
      setError(err.message || 'Upload failed');
      setStage('error');
    }
  }, [parsed, qrData]);

  const handleReset = useCallback(() => {
    setStage('idle');
    setQrData(new Map());
    setAllScanned(false);
    setParsed(null);
    setError('');
    setPendingText(null);
    setIsUploading(false);
    setUploadStatus(null);
  }, []);

  const handleScannerError = useCallback((err: string) => {
    setError(err);
    setStage('error');
  }, []);

  const capturedCategories = new Set(
    Array.from(qrData.keys()).filter(k => KNOWN_CATEGORIES.includes(k))
  );
  const hasAnyQr = qrData.size > 0;
  const isComplete = allScanned || isScanComplete(capturedCategories);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 md:px-32 lg:max-w-7xl lg:px-10 xl:px-16">
      <h1 className="mb-8 text-4xl font-extrabold text-primary">
        Scan Election Returns
      </h1>

      {stage === 'idle' && (
        <div className="flex flex-col items-center gap-6 py-12">
          <p className="max-w-md text-center text-lg text-body">
            Scan QR codes from the VCM election-return receipts to capture
            the printed results. No comparison against official data is
            performed.
          </p>
          <button
            onClick={() => setStage('scanning')}
            className="rounded-card bg-primary border-2 border-primary px-8 py-3 text-xs font-semibold text-white transition hover:opacity-90"
          >
            Start Scanning
          </button>
        </div>
      )}

      {stage === 'scanning' && (
        <div className="flex flex-col items-center gap-4 py-4">
          <CategoryProgress
            captured={capturedCategories}
            totalCount={qrData.size}
          />

          <QRScanner
            onScan={handleScanResult}
            onError={handleScannerError}
            scanning={stage === 'scanning'}
            detectedText={pendingText ?? undefined}
            onConfirm={handleConfirmAndNext}
            onReject={handleReject}
            confirmLabel={isComplete ? 'Confirm — Done Scanning' : 'Confirm'}
            showBack={false}
          />

          {hasAnyQr && (
            <button
              onClick={handleDoneScanning}
              className="rounded-card bg-primary border-2 border-primary px-8 py-3 text-xs font-semibold text-white transition hover:opacity-90"
            >
              Show Scanned Data
            </button>
          )}

          {isComplete && hasAnyQr && (
            <button
              onClick={handleReset}
              className="inline-flex min-h-[40px] items-center text-sm text-body underline hover:text-title"
            >
              Start Over
            </button>
          )}
        </div>
      )}

      {stage === 'parsing' && (
        <output className="flex flex-col items-center gap-4 py-12">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-border border-t-primary" />
          <p className="text-body">
            Parsing scanned QR data...
          </p>
        </output>
      )}

      {stage === 'error' && (
        <div
          role="alert"
          className="flex flex-col items-center gap-4 rounded-card border border-red-200 bg-red-50 p-4 sm:p-8"
        >
          <p className="text-center text-red-700">{error}</p>
          {error.toLowerCase().includes('permission') && (
            <div className="max-w-sm text-left text-sm text-red-600">
              <p className="mb-2 font-medium">To fix this:</p>
              <ol className="list-decimal space-y-1 pl-5">
                <li>
                  <strong>iPhone/iPad:</strong> Go to{' '}
                  <em>Settings → Safari → Camera</em> and make sure it&apos;s
                  set to &quot;Allow&quot;
                </li>
                <li>
                  <strong>Android Chrome:</strong> Tap the lock icon in the URL
                  bar → Site Settings → Camera → Allow
                </li>
                <li>
                  <strong>Desktop:</strong> Click the camera icon in the URL bar
                  and grant permission
                </li>
                <li>After changing permissions, refresh the page</li>
              </ol>
            </div>
          )}
          {error.toLowerCase().includes('https') && (
            <div className="max-w-sm text-left text-sm text-red-600">
              <p className="mb-2 font-medium">To fix this:</p>
              <ol className="list-decimal space-y-1 pl-5">
                <li>
                  Make sure the URL starts with <strong>https://</strong>
                </li>
                <li>
                  If you&apos;re testing locally, use{' '}
                  <strong>https://localhost</strong> or{' '}
                  <strong>http://localhost</strong> (local host is treated as
                  secure)
                </li>
              </ol>
            </div>
          )}
          <div className="flex gap-4">
            <button
              onClick={handleReset}
              className="min-h-[40px] rounded-card bg-primary border-2 border-primary px-6 py-2 text-xs font-semibold text-white transition hover:opacity-90"
            >
              Try Again
            </button>
          </div>
        </div>
      )}

      {/* Done stage — shows ScannedQrDataView */}
      {stage === 'done' && parsed && (
        <>
          <ScannedQrDataView
            precinct_id={parsed.precinct_id}
            region={parsed.region}
            province={parsed.province}
            municipality={parsed.municipality}
            barangay={parsed.barangay}
            pollplace={parsed.pollplace}
            qr_parsed={parsed.qr_parsed}
            qr_metadata={parsed.qr_metadata}
            warning={parsed.warning}
            onUpload={handleUpload}
            uploading={isUploading}
          />
          <div className="mt-8 flex flex-col items-center gap-3">
            <button
              onClick={() => router.push('/validate')}
              className="inline-flex min-h-[40px] items-center text-sm font-semibold text-primary underline hover:opacity-70"
            >
              ← Back to Precinct Validation
            </button>
            <button
              onClick={handleReset}
              className="inline-flex min-h-[40px] items-center text-sm text-body underline hover:text-title"
            >
              Scan another receipt
            </button>
          </div>
        </>
      )}

      {/* Uploaded confirmation */}
      {stage === 'uploaded' && parsed && uploadStatus && (
        <>
          <output className="flex flex-col items-center gap-4 rounded-card border border-green-200 bg-green-50 p-4 sm:p-8">
            <p className="text-lg font-semibold text-green-700">
              ✓ Scan record uploaded successfully
            </p>
            <p className="text-sm text-green-600">
              Precinct {parsed.precinct_id} — scanned election returns saved
            </p>
            {uploadStatus.validation_status === 'Partial' && (
              <p className="text-sm font-medium text-amber-700">
                1 of 2 scans recorded. A second volunteer must scan this precinct.
              </p>
            )}
            {uploadStatus.validation_status === 'Yes' && (
              <p className="text-sm font-medium text-green-700">
                Both scans recorded — validation complete.
              </p>
            )}
          </output>
          <div className="mt-8 flex flex-col items-center gap-3">
            <button
              onClick={() => router.push('/validate')}
              className="inline-flex min-h-[40px] items-center text-sm font-semibold text-primary underline hover:opacity-70"
            >
              ← Back to Precinct Validation
            </button>
            <button
              onClick={handleReset}
              className="inline-flex min-h-[40px] items-center text-sm text-body underline hover:text-title"
            >
              Scan another receipt
            </button>
          </div>
        </>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Verify lint + build**

Run: `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/app/qr-scanner
git commit -m "feat(web): add /qr-scanner page for scan-only election return capture"
```

---

### Task 5: Web — nav item + middleware route protection

**Files:**
- Modify: `apps/web/src/app/app-header.tsx:22-34`
- Modify: `apps/web/src/middleware.ts:3,70-81,88`

**Interfaces:**
- Consumes: nothing new. Produces: `/qr-scanner` visible only to VOLUNTEER in nav; ADMIN hitting `/qr-scanner` redirects to `/user-management`; unauthenticated redirects to `/login?next=/qr-scanner`.

- [ ] **Step 1: Add the nav item**

In `apps/web/src/app/app-header.tsx`, change the volunteer block of `getNavItems` to:

```tsx
    ...(isVolunteer
      ? [
          { href: '/validate', label: 'Validate' },
          { href: '/compare', label: 'Compare' },
          { href: '/qr-scanner', label: 'ER Scanner' },
        ]
      : []),
```

- [ ] **Step 2: Protect the route in middleware**

In `apps/web/src/middleware.ts`:

Change line 3:

```ts
const PROTECTED = ['/validate', '/compare', '/user-management', '/qr-scanner'];
```

Extend the volunteer-only check (rule 4):

```ts
  const isVolunteerOnly =
    pathname === '/validate' ||
    pathname.startsWith('/validate/') ||
    pathname === '/compare' ||
    pathname.startsWith('/compare/') ||
    pathname === '/qr-scanner' ||
    pathname.startsWith('/qr-scanner/');
```

Extend the matcher:

```ts
  matcher: ['/login', '/validate', '/compare', '/user-management', '/qr-scanner'],
```

- [ ] **Step 3: Verify lint + build**

Run: `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/app/app-header.tsx apps/web/src/middleware.ts
git commit -m "feat(web): expose ER Scanner nav item for volunteers and gate /qr-scanner route"
```

---

### Task 6: Docs update

**Files:**
- Modify: `docs/api.md` (§4 ScanController table, §5 consumers note)
- Modify: `docs/web.md` (§1 purpose, §3 folder tree, §4 endpoints table, §8 conventions)

**Interfaces:**
- Consumes: final state of Tasks 1–5. Produces: documentation matching source.

- [ ] **Step 1: Update `docs/api.md`**

In §4, add one row to the ScanController table after the `/api/scan/compare` row:

```markdown
| POST | `/api/scan/parse` | Parse up to 3 raw QR strings (VCM/JSON formats), resolve position numbers to candidate names, extract metadata + geography. **No** DB results query, no discrepancy computation — used by the /qr-scanner page |
```

In §5, update the sentence about web callers to include `/api/scan/parse` among endpoints with web callers.

- [ ] **Step 2: Update `docs/web.md`**

- §1 bullet list: under "Volunteer validation tools", add: `and scan-only election-return capture with no DB comparison (\`src/app/qr-scanner/page.tsx\`)`.
- §3 folder tree: under `compare/`, note the scanner subsystem moved: replace the `compare/` line description with `# QR receipt comparison (scanner subsystem shared at src/components/qr-scanner)` and add a `qr-scanner/ # scan-only ER capture` line plus a `components/qr-scanner/, scanned-qr-data-view.tsx` mention under `src/` shared components.
- §4 "Validation & scans" table: add row `| POST | \`/scan/parse\` — body \`{precinct_id:'auto-detect', qr_raw_1..3}\` | \`qr-scanner/page.tsx\` |`.
- §4 Auth section: no change needed (middleware cross-block already documented generically).
- §8 conventions: the QR scanner subsystem bullet — update path reference from `compare/components/qr-scanner/` to `src/components/qr-scanner/` and note both `/compare` and `/qr-scanner` use it.

- [ ] **Step 3: Commit**

```bash
git add docs/api.md docs/web.md
git commit -m "docs: document /api/scan/parse endpoint and /qr-scanner page"
```

---

### Task 7: Final verification

- [ ] **Step 1: Full API test suite**

Run: `pnpm --filter @ppcrv/api test`
Expected: PASS (integration specs skip silently without PostgreSQL).

- [ ] **Step 2: Web lint + production build**

Run: `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: clean.

- [ ] **Step 3: Manual smoke check (dev servers)**

If local Postgres/Redis/DuckDB deps are available: run `pnpm dev`, log in as a VOLUNTEER, verify "ER Scanner" appears in nav, walk through scan flow (camera required, HTTPS), verify `/qr-scanner` loads, and verify an ADMIN account does NOT see the nav item and gets redirected when visiting `/qr-scanner` directly. Skip gracefully if hardware/deps unavailable and say so in the completion report.

- [ ] **Step 4: Report completion**

Summarize tasks completed, test results, and any deviations.
