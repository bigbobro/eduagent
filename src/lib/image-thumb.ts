export const THUMB_WIDTH = 256;
export const FULL_IMAGE_WIDTH = 512;

// Home wall: 232px sidebar + 64px detail padding + 80px grid gaps + 108px card padding/borders = 484px across 6 columns.
export const HOME_GRID_IMAGE_SIZES = 'calc((100vw - 484px) / 6)';
// Course words sheet: capped at 980px sheet width (>= 1028px viewport with 48px mask padding) -> 123px per card.
export const SHEET_GRID_IMAGE_SIZES = '(min-width: 1028px) 123px, calc((100vw - 292px) / 6)';

const COURSE_PNG_RE = /^\/images\/(.+)\.png$/;

export function courseThumbUrl(imageUrl: string): string | null {
  const match = COURSE_PNG_RE.exec(imageUrl);
  return match ? `/images-thumb/${match[1]}.webp` : null;
}

export function courseThumbSrcSet(imageUrl: string): string | undefined {
  const thumb = courseThumbUrl(imageUrl);
  return thumb ? `${thumb} ${THUMB_WIDTH}w, ${imageUrl} ${FULL_IMAGE_WIDTH}w` : undefined;
}
