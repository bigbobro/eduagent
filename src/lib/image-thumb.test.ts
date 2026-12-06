import { describe, expect, it } from 'vitest';
import {
  courseThumbSrcSet,
  courseThumbUrl,
  FULL_IMAGE_WIDTH,
  THUMB_WIDTH,
} from './image-thumb';

describe('image-thumb', () => {
  it('maps course PNG URLs to pre-built 256w WebP thumbnails', () => {
    expect(courseThumbUrl('/images/animals/cat.png')).toBe('/images-thumb/animals/cat.webp');
    expect(courseThumbUrl('/images/art-supplies/paint-brush.png')).toBe('/images-thumb/art-supplies/paint-brush.webp');
  });

  it('returns null for non-course or already-webp URLs', () => {
    expect(courseThumbUrl('/images/battle/maji-cast.webp')).toBeNull();
    expect(courseThumbUrl('https://example.com/images/animals/cat.png')).toBeNull();
    expect(courseThumbUrl('/other/cat.png')).toBeNull();
  });

  it('builds a DPR-aware srcSet pairing the thumbnail with full-resolution art', () => {
    expect(courseThumbSrcSet('/images/instruments/piano.png')).toBe(
      `/images-thumb/instruments/piano.webp ${THUMB_WIDTH}w, /images/instruments/piano.png ${FULL_IMAGE_WIDTH}w`,
    );
    expect(courseThumbSrcSet('/images/battle/maji-cast.webp')).toBeUndefined();
  });
});
