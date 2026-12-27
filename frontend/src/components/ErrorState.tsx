import { useEffect, useState } from 'react';
import { Failure, type FailureKind } from '../failures';
import { PageLink } from '../navigation';
import { ErrorLandscape } from './ErrorLandscape';
import './errors.css';

export const messages = {
  verification: ["We couldn’t verify your browser", 'Check that JavaScript is enabled for this site and try again.'],
  session: ['Your session expired', 'Reconnect to continue browsing.'],
  rate: ['Too many requests', 'Wait before sending another request.'],
  capacity: ['We’ve reached today’s capacity', 'Some listings are temporarily unavailable.'],
  unavailable: ['We couldn’t reach Land GIS', 'Please try again in a few minutes.'],
  maintenance: ['Maintenance in progress', 'Land GIS is down for maintenance. Please check back later.'],
  offline: ['You’re offline', 'Check your internet connection and try again.'],
  timeout: ['Request timed out', 'The server took too long to respond.'],
  removed: ['Listing unavailable', 'This plot may have been removed or the link may be incorrect.'],
  missing: ['Page not found', 'Check the address or start a new search.'],
  unexpected: ['Something went wrong', 'We couldn’t finish loading this page. Please try again.'],
  search: ['Try a narrower search', 'Choose a smaller area or add a filter.'],
  map: ['Map unavailable', 'Check your connection or browse the listings instead.'],
} satisfies Record<FailureKind, [string, string]>;

type Props = {
  failure: Failure;
  retry?: () => void;
  adjustFilters?: () => void;
  variant?: 'page' | 'panel' | 'notice';
  context?: string;
};

export function ErrorState({ failure, retry, adjustFilters, variant = 'page', context }: Props) {
  const { kind, retryAt } = failure;
  const [title, description] = messages[kind];
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!retryAt) return;
    setNow(Date.now());
    const wait = retryAt - Date.now();
    if (wait <= 0) return;
    if (kind !== 'rate') {
      const timer = window.setTimeout(() => setNow(Date.now()), Math.min(wait, 2_147_483_647));
      return () => window.clearTimeout(timer);
    }
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= retryAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [kind, retryAt]);

  const remaining = retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;
  const countdown = remaining && kind === 'rate'
    ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}` : '';
  const recovery = retryAt && remaining && !countdown
    ? new Date(retryAt).toLocaleString(undefined, {
        weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      }) : '';
  const notice = variant === 'notice';
  const home = kind === 'missing' || (kind === 'capacity' && (!retryAt || remaining > 0));
  const Heading = variant === 'page' ? 'h1' : 'h2';
  const adjust = kind === 'search' && adjustFilters;
  const browse = kind === 'removed' || (kind === 'search' && !adjust && !retry);
  const label = countdown ? `Retry in ${countdown}` : kind === 'session' ? 'Reconnect'
    : adjust ? 'Adjust filters' : retry ? 'Try again' : 'Reload page';
  const info = countdown ? 'You can try again when the timer runs out.'
    : recovery ? `Try again after ${recovery}.` : description;
  return (
    <section className={`failure failure-${variant}`} aria-label={title}>
      {!notice && <ErrorLandscape kind={kind} />}
      <div role="status">
        <Heading>{title}</Heading>
        {(!notice || recovery) && <p>{info}</p>}
        {context && <p>{context}</p>}
      </div>
      {!(notice && home) && <div className="failure-actions">
        {browse || home ? (
          <PageLink className="action-gold" to={home ? '/' : '/listings'}>
            {home ? 'Back to home' : 'Browse listings'}
          </PageLink>
        ) : (
          <button type="button" className="action-gold" disabled={remaining > 0}
            onClick={adjust || retry || (() => window.location.reload())}>{label}</button>
        )}
        {!home && !notice && (kind === 'map' ?
          <PageLink to="/listings">Browse listings</PageLink> :
          variant === 'page' && <PageLink to="/">Back to home</PageLink>)}
      </div>}
    </section>
  );
}
