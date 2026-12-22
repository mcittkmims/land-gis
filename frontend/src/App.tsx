import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { FilterModal } from './components/FilterModal';
import { Navbar } from './components/Navbar';
import { FilterProvider } from './filterContext';
import { PrivacyPage } from './pages/PrivacyPage';
import { HomePage } from './pages/HomePage';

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
    <div className="min-h-[60vh] flex items-center justify-center text-sm text-[var(--text-muted)]">
      Loading…
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <FilterProvider>
        <div className="bg-[var(--bg-page)] text-[var(--text-primary)] min-h-screen flex flex-col">
          <Navbar />
          <main className="flex-1 min-w-0">
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/privacy" element={<PrivacyPage />} />
                <Route path="/explore" element={<ExplorePage />} />
                <Route path="/listings" element={<ListingsPage />} />
                <Route path="/plot/:id" element={<PlotDetailPage />} />
                <Route path="/saved" element={<SavedPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </main>
          <FilterModal />
        </div>
      </FilterProvider>
    </BrowserRouter>
  );
}
