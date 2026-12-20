import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { FilterModal } from './components/FilterModal';
import { Navbar } from './components/Navbar';
import { FilterProvider } from './filterContext';
import { ExplorePage } from './pages/ExplorePage';
import { HomePage } from './pages/HomePage';
import { ListingsPage } from './pages/ListingsPage';
import { PlotDetailPage } from './pages/PlotDetailPage';
import { SavedPage } from './pages/SavedPage';

export default function App() {
  return (
    <BrowserRouter>
      <FilterProvider>
        <div className="bg-[var(--bg-page)] text-[var(--text-primary)] min-h-screen flex flex-col">
          <Navbar />
          <main className="flex-1 min-w-0">
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/explore" element={<ExplorePage />} />
              <Route path="/listings" element={<ListingsPage />} />
              <Route path="/plot/:id" element={<PlotDetailPage />} />
              <Route path="/saved" element={<SavedPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
          <FilterModal />
        </div>
      </FilterProvider>
    </BrowserRouter>
  );
}
