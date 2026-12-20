import { useCallback, useEffect, useState } from 'react';
import type { SavedEntry } from './types';

export const SAVED_STORAGE_KEY = 'landgis.saved.v1';

function readSaved(): SavedEntry[] {
  try {
    const raw = window.localStorage.getItem(SAVED_STORAGE_KEY);
    if (raw === null) {
      window.localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify([]));
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<number>();
    return parsed
      .filter((item): item is SavedEntry => {
        if (!item || typeof item.id !== 'number' || !Number.isInteger(item.id) || item.id <= 0) {
          return false;
        }
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .map((item) => ({
        id: item.id,
        savedAt: typeof item.savedAt === 'string' && item.savedAt ? item.savedAt : new Date().toISOString(),
        note: typeof item.note === 'string' ? item.note : '',
      }));
  } catch {
    return [];
  }
}

function writeSaved(entries: SavedEntry[]): void {
  try {
    window.localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore storage quota errors
  }
}

type Listener = (entries: SavedEntry[]) => void;
const listeners = new Set<Listener>();
let memoryEntries: SavedEntry[] | null = null;

function getEntries(): SavedEntry[] {
  if (memoryEntries === null) {
    memoryEntries = readSaved();
  }
  return memoryEntries;
}

function emit(next: SavedEntry[]): void {
  memoryEntries = next;
  writeSaved(next);
  listeners.forEach((fn) => fn(next));
}

export function useSavedStore() {
  const [saved, setSaved] = useState<SavedEntry[]>(() => getEntries());

  useEffect(() => {
    const listener: Listener = (next) => setSaved(next);
    listeners.add(listener);
    const onStorage = (e: StorageEvent) => {
      if (e.key === SAVED_STORAGE_KEY) {
        const refreshed = readSaved();
        memoryEntries = refreshed;
        setSaved(refreshed);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const isSaved = useCallback((id: number) => saved.some((e) => e.id === id), [saved]);
  const getNote = useCallback((id: number) => saved.find((e) => e.id === id)?.note ?? '', [saved]);

  const toggleSave = useCallback((id: number) => {
    const cur = getEntries();
    if (cur.some((e) => e.id === id)) {
      emit(cur.filter((e) => e.id !== id));
    } else {
      emit([{ id, savedAt: new Date().toISOString(), note: '' }, ...cur]);
    }
  }, []);

  const removeSaved = useCallback((id: number) => {
    const cur = getEntries();
    if (cur.some((e) => e.id === id)) {
      emit(cur.filter((e) => e.id !== id));
    }
  }, []);

  const updateNote = useCallback((id: number, note: string) => {
    const cur = getEntries();
    const next = cur.map((e) => (e.id === id ? { ...e, note } : e));
    emit(next);
  }, []);

  const clearAll = useCallback(() => {
    emit([]);
  }, []);

  return { saved, isSaved, getNote, toggleSave, removeSaved, updateNote, clearAll };
}
