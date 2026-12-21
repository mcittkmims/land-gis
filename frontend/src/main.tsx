import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'maplibre-gl/dist/maplibre-gl.css';
import './index.css';
import App from './App';
import { ensureSession, IS_TURNSTILE_ENABLED } from './turnstile';

// Kick off Turnstile verification immediately at boot (in parallel with React mount)
if (IS_TURNSTILE_ENABLED) {
  ensureSession().catch(() => {
    // Individual API calls will retry if needed
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
