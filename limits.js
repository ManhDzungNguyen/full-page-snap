// A canvas that is too large fails silently, so a very long page is split
// into several images that each stay within these limits.
export const MAX_TILE_SIDE = 32000;
export const MAX_TILE_AREA = 80_000_000;

// Height of each image when a width × totalHeight page is split.
export function tileHeightFor(width, totalHeight) {
  return Math.max(1, Math.min(MAX_TILE_SIDE, Math.floor(MAX_TILE_AREA / width), totalHeight));
}

// How many images a width × totalHeight page becomes.
export function imageCount(width, totalHeight) {
  return Math.max(1, Math.ceil(totalHeight / tileHeightFor(width, totalHeight)));
}
