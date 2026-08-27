/**
 * prepare-geo.mjs — one-time generator for the Analytics choropleth map.
 *
 * Downloads low-res Philippine boundaries (faeldon/philippines-json-maps,
 * 2023 release, MIT) and produces two files under public/analytics/data/:
 *
 *   ph-regions-simple.json  — 17 region outlines (dissolved from provinces)
 *   barmm-provinces.json    — the 6 BARMM provinces present in the ETL parquet
 *                             (Sulu excluded — absent from the dataset and
 *                             removed from BARMM by the 2024 SC ruling)
 *
 * Feature properties are normalized to a single `name` field. Region names
 * use the "Region N – X" display form; BARMM matches the parquet `reg_name`
 * exactly ("BARMM"). Province names are UPPERCASE to match `prv_name`.
 *
 * Run: node scripts/prepare-geo.mjs   (requires network + npx/mapshaper)
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

const RAW_BASE =
  'https://raw.githubusercontent.com/faeldon/philippines-json-maps/master/2023/geojson';

// PSGC region code -> display name. Codes are the file keys in the source repo
// (regions 01–09 use 9-digit codes; newer regions use 10-digit).
const REGION_NAMES = {
  '0100000000': 'Region I – Ilocos',
  '0200000000': 'Region II – Cagayan Valley',
  '0300000000': 'Region III – Central Luzon',
  '0400000000': 'Region IV-A – Calabarzon',
  '0500000000': 'Region V – Bicol',
  '0600000000': 'Region VI – Western Visayas',
  '0700000000': 'Region VII – Central Visayas',
  '0800000000': 'Region VIII – Eastern Visayas',
  '0900000000': 'Region IX – Zamboanga Peninsula',
  '1000000000': 'Region X – Northern Mindanao',
  '1100000000': 'Region XI – Davao',
  '1200000000': 'Region XII – Soccsksargen',
  '1300000000': 'National Capital Region',
  '1400000000': 'Cordillera Administrative Region',
  '1600000000': 'Region XIII – Caraga',
  '1700000000': 'MIMAROPA',
  '1900000000': 'BARMM',
};

const REGION_CODES = [
  '0100000000', // some files use the short 9-digit legacy form
  '0200000000',
  '0300000000',
  '0400000000',
  '0500000000',
  '0600000000',
  '0700000000',
  '0800000000',
  '0900000000',
  '1000000000',
  '1100000000',
  '1200000000',
  '1300000000',
  '1400000000',
  '1600000000',
  '1700000000',
  '1900000000',
];

// Legacy short codes seen in the source repo for regions 01–09.
const SHORT_CODES = {
  '0100000000': '100000000',
  '0200000000': '200000000',
  '0300000000': '300000000',
  '0400000000': '400000000',
  '0500000000': '500000000',
  '0600000000': '600000000',
  '0700000000': '700000000',
  '0800000000': '800000000',
  '0900000000': '900000000',
};

const BARM_PSGC = '1900000000';

// Mindanao region PSGCs (IX–XIII). Provinces from these regions (minus BARMM
// itself) form the muted context layer shown around BARMM in the zoomed view.
const MINDANAO_REGION_PSGCS = new Set([
  '900000000', // IX – Zamboanga Peninsula
  '1000000000', // X – Northern Mindanao
  '1100000000', // XI – Davao
  '1200000000', // XII – SOCCSKSARGEN
  '1600000000', // XIII – Caraga
]);

// Municipality/city context: district files whose PSGC starts with these
// region digits (BARMM '19' excluded — its provinces are drawn separately).
const MUNI_REGION_PREFIXES = ['09', '10', '11', '12', '16'];
const PROVDIST_LIST_API =
  'https://api.github.com/repos/faeldon/philippines-json-maps/contents/2023/geojson/provdists/lowres?ref=master';

// Legacy 9-digit aliases for regions 01–09 (source repo file naming).
for (const code of Object.keys(REGION_NAMES)) {
  if (code.startsWith('0')) REGION_NAMES[code.slice(1)] = REGION_NAMES[code];
}
// adm2_psgc -> UPPERCASE name matching the ETL parquet `prv_name` values.
const BARM_PROVINCE_NAMES = {
  '1900700000': 'BASILAN',
  '1903600000': 'LANAO DEL SUR',
  '1908700000': 'MAGUINDANAO DEL NORTE',
  '1908800000': 'MAGUINDANAO DEL SUR',
  '1909900000': 'SPECIAL GEOGRAPHIC AREA', // unnamed in source; SGA of BARMM
  '1907000000': 'TAWI-TAWI',
};

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  return res.json();
}

function roundCoords(value, dp = 3) {
  const f = 10 ** dp;
  if (typeof value === 'number') return Math.round(value * f) / f;
  if (Array.isArray(value)) return value.map((v) => roundCoords(v, dp));
  return value;
}

function minimalFeature(geometry, name) {
  return { type: 'Feature', properties: { name }, geometry };
}

async function main() {
  const outDir = path.resolve(process.cwd(), 'public', 'analytics', 'data');
  const tmp = path.join(tmpdir(), 'ppcrv-geo-prep');
  await mkdir(outDir, { recursive: true });
  await mkdir(tmp, { recursive: true });
  const isWin = process.platform === 'win32';

  const allFeatures = [];
  const barmmFeatures = [];
  const contextFeatures = [];

  for (const long of REGION_CODES) {
    const short = SHORT_CODES[long] ?? long;
    const url = `${RAW_BASE}/regions/lowres/provdists-region-${short}.0.001.json`;
    process.stdout.write(`downloading ${short} ... `);
    const data = await fetchJson(url);
    console.log(`${data.features.length} features`);

    for (const f of data.features) {
      const props = f.properties ?? {};
      const psgc1 = String(props.adm1_psgc ?? '');
      const adm2Name = String(props.adm2_en ?? '');

      // Context layer: every non-BARMM Mindanao province, muted around BARMM.
      // Captured BEFORE the Sulu skip below — Sulu belongs here (white
      // context shape), just not in the active BARMM dataset.
      const isSulu = psgc1 === BARM_PSGC;
      const ctxName = adm2Name.toUpperCase();
      if (
        (isSulu || MINDANAO_REGION_PSGCS.has(psgc1)) &&
        ctxName &&
        !ctxName.includes('NOT A PROVINCE')
      ) {
        contextFeatures.push(minimalFeature(roundCoords(f.geometry), ctxName));
      }

      // Sulu is absent from the ETL dataset (and left BARMM per the 2024 SC
      // ruling) — exclude it from both the province set and the dissolved
      // BARMM region outline.
      if (psgc1 === BARM_PSGC && String(props.adm2_psgc ?? '') === '1906600000') continue;

      allFeatures.push({
        type: 'Feature',
        properties: { adm1_psgc: psgc1 },
        geometry: f.geometry,
      });

      if (psgc1 === BARM_PSGC) {
        const key = String(props.adm2_psgc ?? '');
        const name = BARM_PROVINCE_NAMES[key];
        if (!name) continue; // skips Sulu (not in dataset)
        barmmFeatures.push(minimalFeature(roundCoords(f.geometry), name));
      }
    }
  }

  // --- Context provinces (white "not under BARMM" layer in zoomed view) ---
  const contextPath = path.join(outDir, 'barmm-context.json');
  await writeFile(
    contextPath,
    JSON.stringify({ type: 'FeatureCollection', features: contextFeatures }),
  );
  console.log(`wrote ${contextPath} (${contextFeatures.length} provinces)`);

  // --- Municipality/city context (finer white texture under the provinces) ---
  const listing = await fetchJson(PROVDIST_LIST_API);
  const muniUrls = listing
    .map((item) => String(item.name))
    .filter((name) => {
      const m = name.match(/^municities-provdist-(\d{2})\d*\.0\.001\.json$/);
      return m !== null && MUNI_REGION_PREFIXES.includes(m[1]);
    })
    .map((name) => `${RAW_BASE}/provdists/lowres/${name}`);
  console.log(`municipality district files: ${muniUrls.length}`);

  const muniFeatures = [];
  for (const url of muniUrls) {
    const data = await fetchJson(url);
    for (const f of data.features) {
      const name = String(f.properties?.adm3_en ?? '').toUpperCase();
      if (!name) continue;
      muniFeatures.push(minimalFeature(roundCoords(f.geometry), name));
    }
  }

  const muniIn = path.join(tmp, 'all-municities.geojson');
  const muniOut = path.join(tmp, 'municities-simplified.geojson');
  await writeFile(
    muniIn,
    JSON.stringify({ type: 'FeatureCollection', features: muniFeatures }),
  );
  execFileSync(
    isWin ? 'npx.cmd' : 'npx',
    ['-y', 'mapshaper', muniIn, '-clean', '-simplify', 'visvalingam', '20%', '-o', muniOut],
    { stdio: 'inherit', shell: isWin },
  );
  const simplified = JSON.parse(await readFile(muniOut, 'utf8'));
  const muniPath = path.join(outDir, 'barmm-context-muni.json');
  await writeFile(
    muniPath,
    JSON.stringify({
      type: 'FeatureCollection',
      features: simplified.features
        .filter((f) => f.geometry !== null)
        .map((f) => minimalFeature(roundCoords(f.geometry), String(f.properties?.name ?? ''))),
    }),
  );
  console.log(`wrote ${muniPath} (${simplified.features.length} municipalities)`);

  // --- BARMM provinces ---
  const barmmPath = path.join(outDir, 'barmm-provinces.json');
  await writeFile(
    barmmPath,
    JSON.stringify({ type: 'FeatureCollection', features: barmmFeatures }),
  );
  console.log(`wrote ${barmmPath} (${barmmFeatures.length} provinces)`);

  // --- Dissolve all provinces into region outlines via mapshaper ---
  const tmpIn = path.join(tmp, 'all-provinces.geojson');
  const tmpOut = path.join(tmp, 'regions-dissolved.geojson');
  await writeFile(
    tmpIn,
    JSON.stringify({ type: 'FeatureCollection', features: allFeatures }),
  );
  execFileSync(
    isWin ? 'npx.cmd' : 'npx',
    [
      '-y',
      'mapshaper',
      tmpIn,
      // Dissolve FIRST (clean shared borders), then simplify the merged
      // outlines — simplifying pre-dissolve corrupts topology at province
      // seams and nullifies most regions.
      '-clean',
      '-dissolve',
      'adm1_psgc',
      '-simplify',
      'visvalingam',
      '12%',
      '-o',
      tmpOut,
    ],
    { stdio: 'inherit', shell: isWin },
  );

  const dissolved = JSON.parse(await readFile(tmpOut, 'utf8'));
  const regionFeatures = dissolved.features.map((f) => {
    const psgc = String(f.properties?.adm1_psgc ?? '');
    const name = REGION_NAMES[psgc] ?? psgc;
    // Round to 3 decimals (~110m) here — mapshaper's -o precision=N is a
    // quantization grid (1/N degrees), not decimal places.
    return minimalFeature(roundCoords(f.geometry), name);
  });

  const regionsPath = path.join(outDir, 'ph-regions-simple.json');
  await writeFile(
    regionsPath,
    JSON.stringify({ type: 'FeatureCollection', features: regionFeatures }),
  );
  console.log(`wrote ${regionsPath} (${regionFeatures.length} regions)`);

  await rm(tmp, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
