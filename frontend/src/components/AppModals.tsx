// App-wide dialogs (sleep timer, bookmarks, queue, audio error), mounted once;
// anything (the account menu, player bar, full-screen player) can open them.
// Navigating closes the open one.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import AudioErrorModal from '../player/AudioErrorModal';
import DevicesModal from '../player/DevicesModal';
import BookmarksModal from '../player/BookmarksModal';
import QueuePanel from '../player/Queue';
import SleepTimerModal from '../player/SleepTimerModal';

interface AppModals {
  openSleepTimer(): void;
  openBookmarks(): void;
  openQueue(): void;
  openDevices(): void;
}

const AppModalsContext = createContext<AppModals>({ openSleepTimer() {}, openBookmarks() {}, openQueue() {}, openDevices() {} });

export function AppModalsProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<'sleep' | 'bookmarks' | 'queue' | 'devices' | null>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(null), [pathname]);
  const value = useMemo<AppModals>(
    () => ({
      openSleepTimer: () => setOpen('sleep'),
      openBookmarks: () => setOpen('bookmarks'),
      openQueue: () => setOpen('queue'),
      openDevices: () => setOpen('devices'),
    }),
    [],
  );
  return (
    <AppModalsContext.Provider value={value}>
      {children}
      <SleepTimerModal show={open === 'sleep'} onHide={() => setOpen(null)} />
      <BookmarksModal show={open === 'bookmarks'} onHide={() => setOpen(null)} />
      <QueuePanel show={open === 'queue'} onHide={() => setOpen(null)} />
      <DevicesModal show={open === 'devices'} onHide={() => setOpen(null)} />
      <AudioErrorModal />
    </AppModalsContext.Provider>
  );
}

export function useAppModals(): AppModals {
  return useContext(AppModalsContext);
}
