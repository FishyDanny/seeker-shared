/** @type {import('tailwindcss').Config} */
//
// The design tokens. DESIGN.md records the world they belong to: a plain-
// language public service, set in Public Sans, on one ink-tinted neutral ramp.
//
// ## Every grey is one ramp
//
// The components were written against Tailwind's `slate`, 1,500 times, plus
// `amber`, `red`, `emerald`, `violet`, `rose`, `sky` and `blue`. Rather than
// rename every className, those names are REDEFINED here: `slate` is the ink
// ramp, `brand` the eucalyptus action colour, and each state family a ramp tuned
// to sit beside them. So there is exactly one grey in the product, and a screen
// nobody has redesigned still speaks the same language as one somebody has.
//
// Kept as hex literals, never `rgb(var(--...))`: design-lint reads this file
// for the brand shades that exist, and a variable-driven ramp would read as
// none.
//
// Contrast on white, measured: slate-300 3.1:1 (input borders, WCAG 1.4.11),
// slate-400 4.2:1 (icons, large text), slate-500 5.8:1 (secondary text),
// brand-600 6.1:1 (links, primary buttons with white text).
//
// Type is a six-step scale (12/14/16/18/22/28) at a ratio near 1.2, as a
// product UI wants. Radius is small and square-shouldered: 4px for inputs and
// tags, 6px for buttons, 8px for panels. There is one shadow, for popovers and
// dialogs; panels use a 1px rule.

const ink = {
  50: "#F2F5F4",
  100: "#E6EBEA",
  200: "#D3DBD9",
  300: "#879593",
  400: "#6F7E7C",
  500: "#5A6967",
  600: "#465554",
  700: "#34413F",
  800: "#232F2E",
  900: "#162120",
  950: "#0C1716",
};

const eucalyptus = {
  50: "#ECF7F6",
  100: "#D3EDEB",
  200: "#A9DBD7",
  300: "#73C2BC",
  400: "#3FA39C",
  500: "#17867F",
  600: "#0B6E68",
  700: "#095A55",
  800: "#0A4844",
  900: "#0B3B38",
  950: "#052220",
};

const sent = {
  50: "#EDF7F0",
  100: "#D4EDDB",
  200: "#A8D9B6",
  300: "#74BF8B",
  400: "#45A162",
  500: "#268449",
  600: "#1B6C3A",
  700: "#175A31",
  800: "#144829",
  900: "#113C23",
  950: "#082113",
};

const closing = {
  50: "#FFF7E6",
  100: "#FEEBC2",
  200: "#FCD48A",
  300: "#F8B74D",
  400: "#EE9A22",
  500: "#D17E0A",
  600: "#9A5A05",
  700: "#8A4F08",
  800: "#713F0C",
  900: "#5E350E",
  950: "#361C03",
};

const stopped = {
  50: "#FDF1F0",
  100: "#FBDEDB",
  200: "#F6BCB6",
  300: "#EE918A",
  400: "#E2645C",
  500: "#CF3F37",
  600: "#B32A23",
  700: "#95211C",
  800: "#7B1F1B",
  900: "#661E1B",
  950: "#380B09",
};

const restricted = {
  50: "#F5F2FC",
  100: "#EAE3F9",
  200: "#D6C9F3",
  300: "#B9A3E9",
  400: "#9878DC",
  500: "#7A55CB",
  600: "#6540B0",
  700: "#543592",
  800: "#452D77",
  900: "#3A2862",
  950: "#231640",
};

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "media",
  theme: {
    extend: {
      colors: {
        // The ramps under the names the components already use.
        slate: ink,
        brand: eucalyptus,
        emerald: sent,
        amber: closing,
        red: stopped,
        rose: stopped,
        violet: restricted,
        sky: eucalyptus,
        blue: eucalyptus,
        indigo: eucalyptus,
        yellow: closing,
        // Focus, and "you are here" on the rail. Never a fill for content.
        wattle: "#FFCD3C",
        // Semantic roles, for new code. Same values as the ramps above.
        bg: ink[50],
        surface: {
          DEFAULT: "#FFFFFF",
          sunken: ink[50],
        },
        line: {
          DEFAULT: ink[200],
          strong: ink[300],
        },
        ink: {
          DEFAULT: ink[900],
          muted: ink[600],
          subtle: ink[500],
        },
        accent: {
          DEFAULT: eucalyptus[600],
          fg: "#FFFFFF",
        },
        success: sent[600],
        warning: closing[700],
        danger: stopped[600],
        info: eucalyptus[600],
      },
      fontFamily: {
        sans: ["Public Sans Variable", "Public Sans", "system-ui", "Segoe UI", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      fontSize: {
        xs: ["0.75rem", { lineHeight: "1rem" }],
        sm: ["0.875rem", { lineHeight: "1.25rem" }],
        base: ["1rem", { lineHeight: "1.5rem" }],
        lg: ["1.125rem", { lineHeight: "1.625rem" }],
        xl: ["1.375rem", { lineHeight: "1.75rem" }],
        "2xl": ["1.75rem", { lineHeight: "2.125rem" }],
      },
      borderRadius: {
        sm: "0.25rem",
        DEFAULT: "0.375rem",
        md: "0.375rem",
        lg: "0.5rem",
        xl: "0.5rem",
        "2xl": "0.75rem",
      },
      boxShadow: {
        DEFAULT: "none",
        sm: "none",
        pop: "0 12px 32px -12px rgb(12 23 22 / 0.35), 0 2px 6px -2px rgb(12 23 22 / 0.12)",
      },
    },
  },
  plugins: [],
};
