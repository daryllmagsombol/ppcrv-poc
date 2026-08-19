import type { Config } from "tailwindcss";
import { colors, chartPalette, radii, shadows } from "./src/design-tokens";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        ...colors, // bg, surface, primary, title, body, border, ... → bg-surface, text-title, etc.
        // Legacy aliases (removed in Phase 1 sweep) — keep pre-migration
        // components rendering their original palette until they adopt tokens.
        ink: "#1B3A5C",
        ballot: "#F8F6F0",
        stamp: "#C41E3A",
        seal: "#B8860B",
        field: "#E8E5DE",
        precinct: "#2D5A3D",
        chart: {
          // chart-0..chart-5
          0: chartPalette[0],
          1: chartPalette[1],
          2: chartPalette[2],
          3: chartPalette[3],
          4: chartPalette[4],
          5: chartPalette[5],
        },
      },
      fontFamily: {
        sans: ["var(--font-open-sans)", "Open Sans", "sans-serif"],
        // keep body and mono aliases so existing font-body / font-mono classes keep working
        body: ["var(--font-open-sans)", "Open Sans", "sans-serif"],
        mono: ['"JetBrains Mono"', "monospace"],
        display: ['"Arial Black"', "Arial", "sans-serif"], // logo wordmark only
      },
      borderRadius: {
        card: `${radii.card}px`,
        input: `${radii.input}px`,
      },
      boxShadow: {
        header: shadows.header,
        card: shadows.card,
      },
    },
  },
  plugins: [],
};

export default config;
