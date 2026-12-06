import { Check } from 'lucide-react';
import {
  courseThumbSrcSet,
  courseThumbUrl,
  HOME_GRID_IMAGE_SIZES,
  THUMB_WIDTH,
} from '@/lib/image-thumb';
import './home.css';

export interface HomeWordCardProps {
  english: string;
  chinese: string;
  imageUrl?: string;
  sizes?: string;
  stars: number;
  attempts: number;
}

export function HomeWordCard({
  english,
  chinese,
  imageUrl,
  sizes = HOME_GRID_IMAGE_SIZES,
  stars,
  attempts,
}: HomeWordCardProps) {
  const thumbUrl = imageUrl ? courseThumbUrl(imageUrl) : null;
  return (
    <article className={`home-word ${!attempts ? 'home-unpracticed' : ''}`}>
      {stars >= 2 && (
        <span className="home-check" aria-label="已掌握">
          <Check size={13} strokeWidth={3} aria-hidden="true" />
        </span>
      )}
      {imageUrl && (
        /* eslint-disable-next-line @next/next/no-img-element -- Next runtime image optimizer is disabled for signed desktop bundles; srcSet selects pre-built 256w thumbnails vs 512w art. */
        <img
          src={thumbUrl ?? imageUrl}
          srcSet={courseThumbSrcSet(imageUrl)}
          sizes={thumbUrl ? sizes : undefined}
          alt=""
          width={THUMB_WIDTH}
          height={THUMB_WIDTH}
          loading="lazy"
          decoding="async"
          draggable={false}
        />
      )}
      <div className="home-word-label">
        <b title={english}>{english}</b>
        <small>{chinese}</small>
      </div>
      <div className="home-mastery" aria-label={`${english}掌握 ${stars} 星`}>
        {[0, 1, 2].map(i => (
          <i key={i} className={i < stars ? 'on' : ''} />
        ))}
      </div>
    </article>
  );
}
