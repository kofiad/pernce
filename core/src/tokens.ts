// SPDX-License-Identifier: AGPL-3.0-only
/** Pernce color tokens, ported from docs/design/pernce_design.md (and the
 * artboard's `:root` block). Keys are the
 * same token names the database stores (e.g. an account's `color` is
 * "accent-teal"), so `colors[token]` resolves them on platforms without
 * CSS custom properties. Keep in sync with the design doc and the artboard. */
export const colors = {
  "primary": "#0b7a62",
  "primary-bright": "#14a37f",
  "primary-deep": "#085c4a",
  "on-primary": "#ffffff",
  "ink": "#161b1a",
  "body": "#1d2422",
  "charcoal": "#363e3c",
  "mute": "#4e5957",
  "ash": "#5b6563",
  "stone": "#8b9694",
  "faint": "#c7cecc",
  "on-dark": "#ffffff",
  "on-dark-mute": "rgba(255, 255, 255, 0.72)",
  "canvas-light": "#ffffff",
  "canvas-dark": "#000000",
  "surface-soft": "#f2f5f4",
  "surface-card": "#ffffff",
  "surface-deep": "#0a0c0c",
  "surface-elevated": "#151a19",
  "surface-tint": "rgba(255, 255, 255, 0.08)",
  "hairline-light": "#dde3e1",
  "hairline-dark": "rgba(255, 255, 255, 0.12)",
  "hairline-strong": "#161b1a",
  "divider-soft": "rgba(255, 255, 255, 0.06)",
  "accent-teal": "#0e8f8a",
  "accent-blue-link": "#2a63c7",
  "accent-light-blue": "#2b7fd4",
  "accent-light-green": "#3f8c2c",
  "accent-green-text": "#22661b",
  "accent-yellow": "#a68700",
  "accent-warning": "#df7a06",
  "accent-pink": "#d6325f",
  "accent-danger": "#d63a3a",
  "accent-deep-red": "#8f1b22",
  "accent-brown": "#8c6656",
  "accent-violet": "#7046cc",
  "accent-magenta": "#b8378a",
  "accent-lime": "#739a10",
  "accent-slate": "#5e6a7e",
  "accent-cyan": "#0f7f9c",
  "accent-coral": "#c9562a",
  "accent-plum": "#96399f",
  "accent-steel": "#3f5f8f",
  "link": "#2a63c7",
} as const;

export type ColorToken = keyof typeof colors;

const HEX = /^#[0-9a-f]{6}$/;

/** A color a row may store: a token name ("accent-teal") or a custom
 * color as lowercase "#rrggbb" (the mobile app's color wheel). */
export function isColorValue(value: unknown): value is string {
  return typeof value === "string" && (value in colors || HEX.test(value));
}

/** Resolves a stored color (a token name or "#rrggbb") to a concrete
 * color, falling back to `stone` for a token this build doesn't know. */
export function resolveColor(token: string): string {
  if (HEX.test(token)) return token;
  return (colors as Record<string, string>)[token] ?? colors.stone;
}

function luminance([r, g, b]: number[]) {
  const f = (v: number) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG contrast ratio between two "#rrggbb" colors. */
export function contrastRatio(a: string, b: string): number {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [l1, l2] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** The background behind an avatar's white initials (pernce_design.md,
 * `avatar`). Initials are text, so they need 4.5:1: the accent is mixed with
 * black just enough to get there. Icons keep the plain accent (3:1). Takes a
 * token name or "#rrggbb"; anything else (rgb(), short hex) comes back
 * unchanged, since resolveColor would turn it into stone. */
export function initialsBackground(color: string): string {
  const lower = color.toLowerCase();
  if (!HEX.test(lower) && !Object.prototype.hasOwnProperty.call(colors, lower)) return color;
  const hex = resolveColor(lower);
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const at = (k: number) => rgb.map((v) => Math.round(v * k));
  let k = 1;
  while (k > 0 && 1.05 / (luminance(at(k)) + 0.05) < 4.5) k -= 0.02;
  return "#" + at(Math.max(k, 0)).map((v) => v.toString(16).padStart(2, "0")).join("");
}
