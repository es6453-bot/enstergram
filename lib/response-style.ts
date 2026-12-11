export const BORDER_DEFAULT = { color: "#655675", style: "solid", width: 2, radius: 16, glow: false };
export const BORDER_PRESETS = [
  { name: "Classic", ...BORDER_DEFAULT },
  { name: "Neon", color: "#ed68bb", style: "solid", width: 3, radius: 20, glow: true },
  { name: "Gold", color: "#ffc75f", style: "double", width: 6, radius: 12, glow: false },
  { name: "Comic", color: "#8ae8ef", style: "dashed", width: 4, radius: 4, glow: false },
];
export type ResponseBorder = typeof BORDER_DEFAULT;
export function validateResponseBorder(value: unknown): ResponseBorder {
  if (value === undefined) return { ...BORDER_DEFAULT };
  if (!value || typeof value !== "object") throw new Error("Choose a valid response border.");
  const x = value as ResponseBorder;
  if (!/^#[0-9a-f]{6}$/i.test(x.color) || !["solid", "double", "dashed", "dotted"].includes(x.style) ||
      !Number.isInteger(x.width) || x.width < 1 || x.width > 8 ||
      !Number.isInteger(x.radius) || x.radius < 0 || x.radius > 32 || typeof x.glow !== "boolean")
    throw new Error("Choose a valid response border.");
  return { color: x.color, style: x.style, width: x.width, radius: x.radius, glow: x.glow };
}
export function safeResponseBorder(value: unknown) {
  try { return validateResponseBorder(value); } catch { return { ...BORDER_DEFAULT }; }
}
