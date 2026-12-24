import type { LocationKind } from '../types';

export function BrandLogo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <polygon points="4,6 16.35,4.05 16,17 14.45,27.45 5,27" fill="var(--logo-slate)" />
      <polygon points="16.35,4.05 23,3 29,12 27.56,19.68 16,17" fill="#1D63DC" />
      <polygon points="16,17 27.56,19.68 26,28 14.45,27.45" fill="#FDBB30" />
      <line
        x1="22.2"
        y1="6.4"
        x2="25.5"
        y2="11.5"
        stroke="var(--logo-seams)"
        strokeWidth="1.35"
        strokeLinecap="round"
        opacity="0.65"
      />
      <path
        d="M16.35,4.05 L16,17 L14.45,27.45 M16,17 L27.56,19.68"
        fill="none"
        stroke="var(--logo-seams)"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="17" r="3.4" fill="var(--logo-seams)" />
      <circle cx="16" cy="17" r="1.8" fill="var(--logo-slate)" />
    </svg>
  );
}

export function BookmarkIcon({ filled, size = 14 }: { filled: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      aria-hidden="true"
      className={filled ? 'shrink-0 saved-mark' : 'shrink-0'}
    >
      <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z" />
    </svg>
  );
}

export function KindDot({ kind }: { kind: LocationKind }) {
  if (kind === 'exact_parcel') {
    return <span className="inline-block w-2 h-2 rounded-sm bg-[var(--accent-solid)] shrink-0" />;
  }
  if (kind === 'portion') {
    return <span className="inline-block w-2 h-2 rounded-sm bg-[#D97706] shrink-0" />;
  }
  if (kind === 'approximate') {
    return (
      <span className="inline-block w-2 h-2 rounded-full border border-dashed border-[var(--approx-dot-border)] bg-[var(--approx-dot-bg)] shrink-0" />
    );
  }
  return <span className="inline-block w-2 h-2 rounded-full bg-[var(--text-muted)] shrink-0" />;
}
