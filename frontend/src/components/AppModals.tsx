// App-wide dialogs (sleep timer, bookmarks, queue, shared session, audio error), mounted once;
// anything (the account menu, player bar, full-screen player) can open them.
// Navigating closes the open one.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import AudioErrorModal from '../player/AudioErrorModal';
import BookmarksModal from '../player/BookmarksModal';
import QueuePanel from '../player/Queue';
import SleepTimerModal from '../player/SleepTimerModal';
import SessionModal from '../sessions/SessionModal';

interface AppModals {
  openSleepTimer(): void;
  openBookmarks(): void;
  openQueue(): void;
  openSession(): void;
}

const AppModalsContext = createContext<AppModals>({ openSleepTimer() {}, openBookmarks() {}, openQueue() {}, openSession() {} });

export function AppModalsProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<'sleep' | 'bookmarks' | 'queue' | 'session' | null>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(null), [pathname]);
  const value = useMemo<AppModals>(
    () => ({
      openSleepTimer: () => setOpen('sleep'),
      openBookmarks: () => setOpen('bookmarks'),
      openQueue: () => setOpen('queue'),
      openSession: () => setOpen('session'),
    }),
    [],
  );
  return (
    <AppModalsContext.Provider value={value}>
      {children}
      <SleepTimerModal show={open === 'sleep'} onHide={() => setOpen(null)} />
      <BookmarksModal show={open === 'bookmarks'} onHide={() => setOpen(null)} />
      <QueuePanel show={open === 'queue'} onHide={() => setOpen(null)} />
      <SessionModal show={open === 'session'} onHide={() => setOpen(null)} />
      <AudioErrorModal />
    </AppModalsContext.Provider>
  );
}

export function useAppModals(): AppModals {
  return useContext(AppModalsContext);
}
