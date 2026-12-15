// App-wide modals (sleep timer, bookmarks, audio error) mounted once in the
// layout; anything (navbar, player bar, focus page) can open them.

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import AudioErrorModal from '../player/AudioErrorModal';
import BookmarksModal from '../player/BookmarksModal';
import SleepTimerModal from '../player/SleepTimerModal';

interface AppModals {
  openSleepTimer(): void;
  openBookmarks(): void;
}

const AppModalsContext = createContext<AppModals>({ openSleepTimer() {}, openBookmarks() {} });

export function AppModalsProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<'sleep' | 'bookmarks' | null>(null);
  const value = useMemo<AppModals>(
    () => ({ openSleepTimer: () => setOpen('sleep'), openBookmarks: () => setOpen('bookmarks') }),
    [],
  );
  return (
    <AppModalsContext.Provider value={value}>
      {children}
      <SleepTimerModal show={open === 'sleep'} onHide={() => setOpen(null)} />
      <BookmarksModal show={open === 'bookmarks'} onHide={() => setOpen(null)} />
      <AudioErrorModal />
    </AppModalsContext.Provider>
  );
}

export function useAppModals(): AppModals {
  return useContext(AppModalsContext);
}
