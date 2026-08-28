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
  // KPI / stat-card semantic colors
  soft: '#979797', // secondary stat-card labels, "regions loaded"
  statBg: '#F9FAFB', // stat-card background
  overvote: '#DB7E17', // Under Votes value/trend
  efficiency: '#24A651', // Vote Efficiency value
  combined: '#9334EB', // Combined Rate value
  alert: '#DC2627', // Over Votes value, "Not Validated" status
  successBg: '#E8F7EB', // "(100%)" coverage pill background
  successText: '#22C55F', // "(100%)" coverage pill text
  statusActiveBg: '#DCFCE7', // Registered Users "Active" status pill background (Frame 10)
  statusActiveText: '#00991C', // Registered Users "Active" status pill text (Frame 10)
  // Chart support
  darkTitle: '#0F172A', // "Performance Overview" heading
  barTrack: '#F1F5F9', // horizontal bar track
  barFill: '#96C5F6', // horizontal bar fill
  axisTick: '#94A3B8', // chart axis tick labels
  gridline: '#E2E8F0', // chart gridlines
  legendPillBg: '#EFF6FF', // "Contribution Score" legend pill bg
  legendDot: '#6AABF0', // legend pill dot
  legendLabel: '#1E40AF', // legend pill label
} as const;

export const chartPalette = [
  '#62B2FD', // info
  '#9BDFC4', // success
  '#F99BAB', // danger
  '#FFB44F', // caution
  '#9F97F7', // primary-300
  '#00C8B3', // mint
] as const;

/** 13-color palette for pie charts (top 12 + Others). */
export const piePalette = [
  '#7BAFD4', // pastel blue
  '#6BC5A0', // pastel emerald
  '#E8889A', // pastel rose
  '#F0C060', // pastel amber
  '#B39DDB', // pastel violet
  '#5CC8D4', // pastel cyan
  '#E89ABF', // pastel pink
  '#6DC5B8', // pastel teal
  '#E89090', // pastel red
  '#A8D86C', // pastel lime
  '#9BA4D4', // pastel indigo
  '#F0A860', // pastel orange
  '#C4A0C8', // pastel mauve
] as const;

/** Color for the "Others" catch-all pie slice. */
export const PIE_OTHERS_COLOR = '#CBD5E1'; // slate-300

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
