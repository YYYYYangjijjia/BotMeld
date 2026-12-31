// Keep hue separate from the rounded RGB preview, including at white and black.
export function toHSV(hex: string) {
  const r = parseInt(hex.slice(1, 3), 16) / 255,
    g = parseInt(hex.slice(3, 5), 16) / 255,
    b = parseInt(hex.slice(5), 16) / 255;
  const v = Math.max(r, g, b),
    range = v - Math.min(r, g, b);
  const sector = !range ? 0 : v === r ? (g - b) / range : v === g ? 2 + (b - r) / range : 4 + (r - g) / range;
  return { h: (sector * 60 + 360) % 360, s: v ? range / v : 0, v };
}

export function toHex({ h, s, v }: ReturnType<typeof toHSV>) {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))))
      .toString(16)
      .padStart(2, '0');
  };
  return ('#' + channel(5) + channel(3) + channel(1)).toUpperCase();
}
