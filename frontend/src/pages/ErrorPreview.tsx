import { useMemo, useState } from 'react';
import { ErrorLandscape } from '../components/ErrorLandscape';
import { ErrorState, messages } from '../components/ErrorState';
import { Failure, type FailureKind } from '../failures';
import './error-preview.css';

const kinds = Object.keys(messages) as FailureKind[];

export default function ErrorPreview() {
  const initialScene = new URLSearchParams(window.location.search).get('scene');
  const [kind, setKind] = useState<FailureKind>(() => kinds.find(key => key === initialScene) ?? 'capacity');
  const [theme, setTheme] = useState('light');
  const [overview, setOverview] = useState(initialScene === 'all');
  const [phone, setPhone] = useState(false);
  const [variant, setVariant] = useState<'page' | 'panel' | 'notice'>('page');
  const [attempt, setAttempt] = useState(0);
  const failure = useMemo(() => {
    const tomorrow = new Date();
    return new Failure(kind, kind === 'capacity' ? tomorrow.setUTCHours(24, 0, 0, 0)
      : kind === 'rate' ? Date.now() + 10_000 : undefined);
  }, [kind, attempt]);
  return (
    <main className="error-preview">
      <div className="preview-tools">
        <strong>Error preview</strong>
        <button aria-pressed={overview} onClick={() => setOverview(!overview)}>All scenes</button>
        {!overview && <>
          <select aria-label="Scenario" value={kind} onChange={e => setKind(e.target.value as FailureKind)}>
            {kinds.map(key => <option key={key} value={key}>{messages[key][0]}</option>)}
          </select>
          <select aria-label="Presentation" value={variant} onChange={e => setVariant(e.target.value as typeof variant)}>
            <option value="page">Page</option><option value="panel">Panel</option><option value="notice">Notice</option>
          </select>
        </>}
        <button aria-pressed={theme === 'dark'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>Dark mode</button>
        <button aria-pressed={phone} onClick={() => setPhone(!phone)}>Mobile</button>
        {!overview && <button onClick={() => setAttempt(n => n + 1)}>Reset</button>}
      </div>
      <div className={`preview-stage ${phone ? 'phone' : ''}`} style={{ colorScheme: theme }} data-theme={theme}>
        {overview ? (
          <div className="preview-scenes">
            {kinds.map(key => (
              <button key={key} onClick={() => {
                setKind(key);
                setVariant('page');
                setOverview(false);
                setAttempt(n => n + 1);
                window.scrollTo(0, 0);
              }}>
                <ErrorLandscape kind={key} />
                {messages[key][0]}
              </button>
            ))}
          </div>
        ) : (
          <ErrorState key={attempt} failure={failure} variant={variant}
            retry={() => setAttempt(n => n + 1)} adjustFilters={() => setAttempt(n => n + 1)} />
        )}
      </div>
    </main>
  );
}
