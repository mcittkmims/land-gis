import { useState } from 'react';

interface ListingThumbProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
  fallbackLabel?: string;
}

export function ListingThumb({
  src,
  alt,
  className = 'w-full aspect-[4/3]',
  fallbackLabel = 'No photo',
}: ListingThumbProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`listing-placeholder flex flex-col items-center justify-center bg-[var(--bg-thumb)] text-[var(--text-muted)] text-xs px-2 text-center ${className}`}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeDasharray="3,2.5"
          className="mb-1.5 opacity-60"
          aria-hidden="true"
        >
          <polygon points="4,8 14,4 20,12 16,20 6,18" />
        </svg>
        <span>{fallbackLabel}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`object-cover block bg-[var(--bg-thumb)] ${className}`}
    />
  );
}
