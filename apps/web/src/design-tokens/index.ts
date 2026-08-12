/**
 * PPCRV design tokens — single source of truth for all UI in apps/web.
 *
 * Extracted 1:1 from the Figma design (PPCRV Project, page "PPCRV Design").
 * See docs/DESIGN-SYSTEM.md for the documented tokens and usage rules.
 *
 * Tailwind config imports from here; components and charts should too.
 * Never hardcode a hex value in components — import from this module.
 */
export const colors = {
  bg: '#F6F7F9', // page background
  surface: '#FFFFFF', // cards, header, inputs, inactive chips
  primary: '#0284C7', // CTA, active chips, table header band, page titles
  logo: '#00A1E4', // PPCRV logo wordmark
  title: '#1E293B', // headings, nav items
  body: '#64748B', // muted body text, field labels
  border: '#B0B0B0', // card/input borders
  fieldValue: '#2A2E33', // selected dropdown value text
  legend: '#8C97A7', // legend candidate names
  zebra: '#F7F7F7', // alternate table rows
  divider: '#DADADA', // table row dividers
  scrim: 'rgb(0 0 0 / 25%)', // mobile overlay backdrop
} as const;

export const chartPalette = [
  '#62B2FD', // info
  '#9BDFC4', // success
  '#F99BAB', // danger
  '#FFB44F', // caution
  '#9F97F7', // primary-300
  '#00C8B3', // mint
] as const;

export const radii = {
  card: 8,
  input: 6,
  swatch: 'full',
} as const;

export const shadows = {
  header: '0 4px 12px rgb(0 0 0 / 12%)',
  card: '0 4px 12px rgb(0 0 0 / 10%)',
} as const;

export const typography = {
  pageTitle:   { family: 'Open Sans', weight: 800, size: 40, lineHeight: 54 },
  sectionTitle:{ family: 'Open Sans', weight: 700, size: 32, lineHeight: 44 },
  cardTitle:   { family: 'Open Sans', weight: 700, size: 24, lineHeight: 33 },
  subtitle:    { family: 'Open Sans', weight: 400, size: 18, lineHeight: 25 },
  nav:         { family: 'Open Sans', weight: 600, size: 16, lineHeight: 22 },
  tableHeader: { family: 'Open Sans', weight: 500, size: 16, lineHeight: 22 },
  labelBold:   { family: 'Open Sans', weight: 700, size: 14, lineHeight: 19 },
  label:       { family: 'Open Sans', weight: 500, size: 14, lineHeight: 19 },
  body:        { family: 'Open Sans', weight: 400, size: 14, lineHeight: 19 },
  caption:     { family: 'Open Sans', weight: 600, size: 12, lineHeight: 16 },
  legendTitle: { family: 'Open Sans', weight: 600, size: 10, lineHeight: 12 },
  legendName:  { family: 'Open Sans', weight: 400, size: 10, lineHeight: 12 },
  logo:        { family: 'Arial Black', weight: 400, size: 28, lineHeight: 39 },
} as const;

// Spacing scale (Figma gaps), keyed by value in px
export const spacing = {
  page: 128,  // desktop horizontal margin
  xl: 32,     // logo↔nav
  lg: 24,     // nav gaps, card internal
  md: 16,     // donut↔legend, card padding
  sm: 12,     // selection sections, legend items
  xs: 8,      // label↔field, chip gaps
  xxs: 4,     // logo+wordmark, icon↔text
} as const;
