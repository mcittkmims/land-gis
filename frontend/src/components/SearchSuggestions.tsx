import { useEffect, useRef, useState } from 'react';
import { fetchSuggestions } from '../api';
import { asFailure, type Failure } from '../failures';
import type { SuggestionItem } from '../types';
import { ErrorState } from './ErrorState';

export function useSearchSuggestions(query: string, open: boolean) {
  const [items, setItems] = useState<SuggestionItem[]>([]);
  const [error, setError] = useState<Failure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setError(null);
    setItems([]);
    if (!open) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSuggestions(query, ctrl.signal)
        .then(results => { if (!ctrl.signal.aborted) setItems(results); })
        .catch(e => { if (!ctrl.signal.aborted && query.trim()) setError(asFailure(e)); });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, query, attempt]);

  const retry = () => {
    input.current?.focus();
    setAttempt(n => n + 1);
  };
  return { items, error, retry, input };
}

interface SearchSuggestionsProps {
  items: SuggestionItem[];
  error: Failure | null;
  retry: () => void;
  activeIndex: number;
  onPick: (suggestion: SuggestionItem) => void;
}

export function SearchSuggestions({ items, error, retry, activeIndex, onPick }: SearchSuggestionsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children[activeIndex] as HTMLElement | undefined;
    if (!list || !item || !list.clientHeight) return;
    const bottom = item.offsetTop + item.offsetHeight;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [activeIndex, items]);

  if (error) return (
    <div className="absolute inset-x-0 top-full z-50" onMouseDown={e => e.preventDefault()}>
      <ErrorState variant="notice" failure={error} retry={retry} context="Search suggestions are unavailable." />
    </div>
  );
  if (!items.length) return null;
  return (
    <div className="hero-popover absolute left-0 right-0 top-full mt-2.5 z-50 rounded-3xl overflow-hidden text-left">
      <div
        className="thin-scrollbar overflow-y-auto max-h-[min(32dvh,300px)] overscroll-contain p-1.5"
        ref={listRef}
        role="listbox"
        aria-label="Search suggestions"
      >
        {items.map((s, idx) => (
          <button
            key={`${s.query}-${s.listingId ?? 'q'}-${idx}`}
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            onMouseDown={e => e.preventDefault()}
            onClick={() => onPick(s)}
            className={`hero-option w-full px-3.5 py-2.5 rounded-2xl text-left flex items-center justify-between gap-3 cursor-pointer ${
              idx === activeIndex ? 'is-active' : ''
            }`}
          >
            <span className="text-sm font-medium truncate flex items-center gap-1.5 min-w-0">
              {s.bounds && (
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="shrink-0 text-[#fdbb30]"
                >
                  <path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z" />
                  <circle cx="12" cy="10" r="2.5" />
                </svg>
              )}
              <span className="truncate">{s.label}</span>
            </span>
            <span className="text-xs text-[var(--text-muted)] whitespace-nowrap shrink-0 tabular">
              {s.meta}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
