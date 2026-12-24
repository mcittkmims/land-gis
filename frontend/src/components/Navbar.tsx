import { createContext, useEffect, useState, type Ref } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { PageLink, canTransition } from '../navigation';
import { useSavedStore } from '../savedStore';
import { BookmarkIcon, BrandLogo } from './BrandLogo';

export const ToolbarHost = createContext<HTMLDivElement | null>(null);
const wideLayout = '(min-width: 72rem)';

export function Navbar({ toolbarRef }: { toolbarRef: Ref<HTMLDivElement> }) {
  const pathname = useLocation().pathname.replace(/\/+$/, '') || '/';
  const { saved } = useSavedStore();

  const onScene = pathname === '/';
  const isSaved = pathname === '/saved';
  const withSearch = pathname === '/explore' || pathname === '/listings';
  const [wide, setWide] = useState(() => matchMedia(wideLayout).matches);
  useEffect(() => {
    const media = matchMedia(wideLayout);
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return (
    <header className={`site-header ${onScene ? 'over-sky' : 'browse-header'}`}>
      <PageLink to="/" aria-label="Land GIS" className="site-brand">
        <BrandLogo size={32} />
        <span>Land GIS</span>
      </PageLink>

      <nav className="flex h-full gap-4 sm:gap-9" aria-label="Main navigation">
        <NavLink viewTransition={canTransition()} to="/explore" className="nav-link">Explore</NavLink>
        <NavLink viewTransition={canTransition()} to="/listings" className="nav-link">Listings</NavLink>
      </nav>

      {withSearch && wide && <div className="header-tools" ref={toolbarRef} />}

      <NavLink viewTransition={canTransition()} to="/saved" className="nav-link justify-self-end gap-1 sm:gap-2" aria-label={`Saved (${saved.length})`}>
        <BookmarkIcon filled={isSaved || saved.length > 0} size={17} />
        <span className={saved.length ? 'hidden min-[390px]:inline' : undefined}>Saved</span>
        {saved.length > 0 && <span className="saved-count tabular">{saved.length}</span>}
      </NavLink>
    </header>
  );
}
