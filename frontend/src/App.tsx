import './ui.css';
import { lazy, Suspense, useEffect, useState } from 'react';
import { createBrowserRouter, createRoutesFromElements, Navigate, Outlet, Route, RouterProvider, useLocation, useMatch } from 'react-router-dom';
import { FilterModal } from './components/FilterModal';
import { Navbar, ToolbarHost } from './components/Navbar';
import { FilterProvider } from './filterContext';
import { PrivacyPage } from './pages/PrivacyPage';
import { HomePage } from './pages/HomePage';

const Horizon = lazy(() => import('./terrain/Horizon'));

// Keep just the expensive scene between routes. A direct visit to another
// page doesn't load Three.js, and the search UI still follows the route.
function HorizonLayer() {
  const visible = !!useMatch('/');
  const [visited, setVisited] = useState(visible);
  useEffect(() => {
    if (visible) setVisited(true);
  }, [visible]);
  if (!visited && !visible) return null;
  return (
    <Suspense fallback={null}>
      <Horizon visible={visible} />
    </Suspense>
  );
}

const ExplorePage = lazy(() =>
  import('./pages/ExplorePage').then((m) => ({ default: m.ExplorePage }))
);
const ListingsPage = lazy(() =>
  import('./pages/ListingsPage').then((m) => ({ default: m.ListingsPage }))
);
const PlotDetailPage = lazy(() =>
  import('./pages/PlotDetailPage').then((m) => ({ default: m.PlotDetailPage }))
);
const SavedPage = lazy(() =>
  import('./pages/SavedPage').then((m) => ({ default: m.SavedPage }))
);

function RouteFallback() {
  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      <span className="spinner spinner-lg" role="status" aria-label="Loading page" />
    </div>
  );
}

function Layout() {
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname === '/') window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <FilterProvider>
      <div className="bg-[var(--bg-page)] text-[var(--text-primary)] min-h-dvh flex flex-col">
        <Navbar toolbarRef={setToolbarHost} />
        <main className="flex-1 min-w-0">
          <HorizonLayer />
          <ToolbarHost.Provider value={toolbarHost}>
            <Suspense fallback={<RouteFallback />}>
              <Outlet />
            </Suspense>
          </ToolbarHost.Provider>
        </main>
        <FilterModal />
      </div>
    </FilterProvider>
  );
}

const router = createBrowserRouter(createRoutesFromElements(
  <Route element={<Layout />}>
    <Route path="/" element={<HomePage />} />
    <Route path="/privacy" element={<PrivacyPage />} />
    <Route path="/explore" element={<ExplorePage />} />
    <Route path="/listings" element={<ListingsPage />} />
    <Route path="/plot/:id" element={<PlotDetailPage />} />
    <Route path="/saved" element={<SavedPage />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Route>
));

export default function App() {
  return <RouterProvider router={router} />;
}
