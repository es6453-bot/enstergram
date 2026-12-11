export const BORDER_DEFAULT = { color: "#655675", style: "solid", width: 2, radius: 16, glow: false };
export const BORDER_PRESETS = [
  { name: "Classic", ...BORDER_DEFAULT },
  { name: "Neon", color: "#ed68bb", style: "solid", width: 3, radius: 20, glow: true },
  { name: "Gold", color: "#ffc75f", style: "double", width: 6, radius: 12, glow: false },
  { name: "Comic", color: "#8ae8ef", style: "dashed", width: 4, radius: 4, glow: false },
];
export const ART_FRAMES = [
  { id: "blossom", name: "Enchanted Blossom", description: "A sleepy fox, flowering vines, and a glowing lantern.", color: "#c8a5b6" },
  { id: "arcade", name: "Neon Arcade", description: "A pixel ghost, bright cabinet trim, and a tiny joystick.", color: "#bb8df8" },
  { id: "abyss", name: "Deep Sea", description: "Pearlescent shells, a jellyfish, and an axolotl friend.", color: "#a5d8e2" },
  { id: "cosmic", name: "Cosmic Cat", description: "A moonlit cat, golden stars, and violet crystals.", color: "#c9b4ec" },
] as const;
export type ArtFrameId = typeof ART_FRAMES[number]["id"];
export type ResponseBorder = typeof BORDER_DEFAULT & { frame?: ArtFrameId };
export function validateResponseBorder(value: unknown): ResponseBorder {
  if (value === undefined) return { ...BORDER_DEFAULT };
  if (!value || typeof value !== "object") throw new Error("Choose a valid response border.");
  const x = value as ResponseBorder;
  if (!/^#[0-9a-f]{6}$/i.test(x.color) || !["solid", "double", "dashed", "dotted"].includes(x.style) ||
      !Number.isInteger(x.width) || x.width < 1 || x.width > 8 ||
      !Number.isInteger(x.radius) || x.radius < 0 || x.radius > 32 || typeof x.glow !== "boolean" ||
      (x.frame !== undefined && !ART_FRAMES.some((frame) => frame.id === x.frame)))
    throw new Error("Choose a valid response border.");
  return { color: x.color, style: x.style, width: x.width, radius: x.radius, glow: x.glow,
    ...(x.frame !== undefined ? { frame: x.frame } : {}),
  };
}
export function safeResponseBorder(value: unknown) {
  try { return validateResponseBorder(value); } catch { return { ...BORDER_DEFAULT }; }
}
