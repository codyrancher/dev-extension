/** Strata's label palette, each color with the name a swatch of it is read by. */
export const COLOR_NAMES: Record<string, string> = {
  '#f87171': 'Red',
  '#fb923c': 'Orange',
  '#fbbf24': 'Amber',
  '#a3e635': 'Lime',
  '#4ade80': 'Green',
  '#34d399': 'Emerald',
  '#2dd4bf': 'Teal',
  '#22d3ee': 'Cyan',
  '#60a5fa': 'Blue',
  '#818cf8': 'Indigo',
  '#a78bfa': 'Violet',
  '#c084fc': 'Purple',
  '#e879f9': 'Fuchsia',
  '#f472b6': 'Pink',
  '#fb7185': 'Rose',
};
export const LABEL_COLORS = Object.keys(COLOR_NAMES);

/** How long a press is held before it counts as a long press. */
export const LONG_PRESS_MS = 250;

/** A color for a new label: one no label has yet, while there are any. */
export function randomLabelColor(used: string[]): string {
  const taken = new Set(used);
  const free = LABEL_COLORS.filter((c) => !taken.has(c));
  const pool = free.length ? free : LABEL_COLORS;

  return pool[Math.floor(Math.random() * pool.length)];
}
