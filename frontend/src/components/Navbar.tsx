import { Link, useLocation } from 'react-router-dom';
import { useSavedStore } from '../savedStore';
import { BookmarkIcon, BrandLogo } from './BrandLogo';

export function Navbar() {
  const { pathname } = useLocation();
  const { saved } = useSavedStore();

  const isExplore = pathname === '/explore';
  const isListings = pathname === '/listings';
  const isSaved = pathname === '/saved';

  const navCls = (active: boolean) =>
    `nav-link h-full inline-flex items-center text-sm cursor-pointer whitespace-nowrap ${
      active
        ? 'active text-[var(--text-accent)] font-semibold'
        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
    }`;

  return (
    <header className="sticky top-0 z-30 h-14 sm:h-16 px-3.5 sm:px-6 bg-[var(--bg-surface)] border-b border-[var(--border-default)] flex items-center justify-between gap-3 sm:gap-4">
      <Link
        to="/"
        className="flex items-center gap-2 sm:gap-2.5 text-[15px] sm:text-base font-bold tracking-tight text-[var(--text-primary)] shrink-0"
      >
        <BrandLogo size={26} />
        <span>Land GIS</span>
      </Link>

      <nav className="h-full flex items-center gap-5 sm:gap-7 whitespace-nowrap" aria-label="Main navigation">
        <Link to="/explore" className={navCls(isExplore)}>
          Explore
        </Link>
        <Link to="/listings" className={navCls(isListings)}>
          Listings
        </Link>
      </nav>

      <Link
        to="/saved"
        className={`inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium border px-2.5 sm:px-3 py-1.5 rounded-full whitespace-nowrap shrink-0 transition-colors ${
          isSaved
            ? 'border-[var(--accent-solid)] bg-[var(--bg-accent-soft)] text-[var(--text-accent)]'
            : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
        }`}
      >
        <BookmarkIcon filled={isSaved || saved.length > 0} size={14} />
        <span>Saved</span>
        {saved.length > 0 && (
          <span
            className={`px-1.5 py-0.5 rounded-full text-xs font-mono leading-none tabular ${
              isSaved
                ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-text)]'
                : 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)]'
            }`}
          >
            {saved.length}
          </span>
        )}
      </Link>
    </header>
  );
}
