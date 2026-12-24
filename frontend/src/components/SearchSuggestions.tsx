import { useEffect, useRef } from 'react';
import type { SuggestionItem } from '../types';

interface SearchSuggestionsProps {
  items: SuggestionItem[];
  activeIndex: number;
  onPick: (suggestion: SuggestionItem) => void;
}

export function SearchSuggestions({ items, activeIndex, onPick }: SearchSuggestionsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children[activeIndex] as HTMLElement | undefined;
    if (!list || !item || !list.clientHeight) return;
    const bottom = item.offsetTop + item.offsetHeight;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [activeIndex, items]);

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
            <span className="text-sm font-medium truncate">{s.label}</span>
            <span className="text-xs text-[var(--text-muted)] whitespace-nowrap shrink-0 tabular">
              {s.meta}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
