// Shared sessions (SharedSessionsProvider.tsx): the user's own, and the one of
// a friend they are in.

import { createContext, useContext } from 'react';
import type { HostedSession, Person, SessionInvitation } from '../api/types';

export interface SharedSessionsApi {
  /** The session that is open in this tab. */
  hosting: HostedSession | null;
  /** Or in another one, or on another device. */
  hostingElsewhere: HostedSession | null;
  invitations: SessionInvitation[];
  /** Those to tell the user about. */
  news: SessionInvitation[];
  /** They all say what went wrong themselves. */
  start(): Promise<void>;
  end(): Promise<void>;
  invite(friend: Person): Promise<void>;
  remove(person: Person): Promise<void>;
  /** Straight from a click (follower.ts). */
  join(invitation: SessionInvitation): Promise<void>;
  leave(): void;
  dismiss(invitation: SessionInvitation): void;
  /** Before logging out: end the session, or leave the one the user is in. */
  quit(): Promise<void>;
}

/** The session the user listens to: the player shows that, and is the host's to control. */
export interface Guest {
  sessionId: number;
  host: Person;
  /** The others. */
  listeners: Person[];
  /** The book a chapter is from. */
  book: string | null;
  /** The player's `queue` is all of that book. */
  hasChapters: boolean;
  /** It takes a tap (listen) to hear it. */
  blocked: boolean;
  /** What plays can't be loaded here. */
  failed: boolean;
  /** The host plays. */
  isPlaying: boolean;
  listen(): void;
  leave(): void;
}

/** Where on the Friends page they are (SessionSection.tsx). */
export const SESSION_HASH = '#listen-together';
export const SESSION_LINK = `/friends/${SESSION_HASH}`;

const nothing = async () => {};
export const SharedSessionsContext = createContext<SharedSessionsApi>({
  hosting: null, hostingElsewhere: null, invitations: [], news: [],
  start: nothing, end: nothing, invite: nothing, remove: nothing, join: nothing, leave() {}, dismiss() {}, quit: nothing,
});
export const GuestContext = createContext<Guest | null>(null);

export const useSharedSessions = (): SharedSessionsApi => useContext(SharedSessionsContext);
export const useGuest = (): Guest | null => useContext(GuestContext);
/** Whether the user hosts a session here or is in one. */
export const useInSession = (): boolean => {
  const { hosting } = useSharedSessions();
  return !!useGuest() || !!hosting;
};
