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
    `nav-link text-sm cursor-pointer whitespace-nowrap ${
      active ? 'active text-[#1D63DC] font-semibold' : 'text-[#475569] hover:text-[#0F172A] font-medium'
    }`;

  return (
    <header className="sticky top-0 z-30 h-16 px-4 sm:px-6 bg-[#FFFFFF] border-b border-[#E7EDF4] flex items-center justify-between gap-4">
      <Link
        to="/"
        className="flex items-center gap-2.5 text-base font-bold tracking-tight text-[#0F172A] shrink-0"
      >
        <BrandLogo size={28} />
        <span>Land GIS</span>
      </Link>

      <nav className="flex items-center gap-5 sm:gap-7 overflow-x-auto whitespace-nowrap" aria-label="Main navigation">
        <Link to="/explore" className={navCls(isExplore)}>
          Explore
        </Link>
        <Link to="/listings" className={navCls(isListings)}>
          Listings
        </Link>
      </nav>

      <Link
        to="/saved"
        className={`inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium border px-3 py-1.5 rounded-full whitespace-nowrap shrink-0 transition-colors ${
          isSaved
            ? 'border-[#1D63DC] bg-[#EFF6FF] text-[#1D63DC]'
            : 'border-[#DCE3EC] bg-[#FFFFFF] text-[#0F172A] hover:bg-[#F8FAFC]'
        }`}
      >
        <BookmarkIcon filled={isSaved || saved.length > 0} size={14} />
        <span>Saved</span>
        {saved.length > 0 && (
          <span
            className={`px-1.5 py-0.5 rounded-full text-xs font-mono leading-none tabular ${
              isSaved ? 'bg-[#1D63DC] text-[#FFFFFF]' : 'bg-[#0F172A] text-[#FFFFFF]'
            }`}
          >
            {saved.length}
          </span>
        )}
      </Link>
    </header>
  );
}
