// Shared sessions for the whole app: finds the ones friends invite to, runs
// the user's own (reporter.ts), and while they are in a friend's (follower.ts)
// gives everything below it that player in place of their own.

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, ignoreGone } from '../api/client';
import { allowSessionControl, endSharedSession, getSharedSessions, inviteToSession, removeFromSession, startSharedSession } from '../api/endpoints';
import type { HostedSession, JoinedSession, Person, SessionCommand, SessionInvitation } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../components/Toasts';
import { useFriends } from '../friends/FriendsContext';
import { isSpoken } from '../lib/media';
import { setPlayingTitle } from '../lib/pageTitle';
import {
  OwnPlayerContext, PlayerActionsContext, PlayerContext, PlayerEngineContext, PlayerTimeContext, usePlayer, usePlayerActions, usePlayerTime,
  type PlayableTrack, type PlayerActions, type PlayerApi, type PlayerTime,
} from '../player/context';
import { lockAudioJumps } from '../player/jumpBack';
import type { PlayerEngine } from '../player/engine';
import { documentTitleFor } from '../player/logic';
import { setListenerHandlers, updateMediaMetadata } from '../player/mediaSession';
import { receiveCommands } from './commands';
import { GuestContext, SharedSessionsContext, type Guest, type SharedSessionsApi } from './context';
import { SessionFollower, type Ending, type FollowerSnapshot } from './follower';
import { listFor, useSessionQueue, type GuestList } from './queue';
import { SessionReporter, takeKeptSession } from './reporter';

export const INVITATIONS_POLL_MS = 3000;
/** Who has no friends (that this tab knows of yet) can only get one from somebody new. */
const FRIENDLESS_POLL_MS = 15_000;
const INVITATIONS_TIMEOUT_MS = 10_000;
const DISMISSED_KEY = 'll-dismissed-sessions';
const DISMISSED_KEPT = 20;

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

/** An invitation, until the friend invites them again. */
const nameOf = (i: SessionInvitation) => `${i.id}-${i.invited_at_ms}`;

function readDismissed(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((name) => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

export function SharedSessionsProvider({ children }: { children: ReactNode }) {
  const userId = useAuth().user?.id;
  const hasFriends = !!useFriends().info?.friends.length;
  const toast = useToast();
  const engine = useContext(PlayerEngineContext)!;
  const { volume, muted } = usePlayer();

  const [hosting, setHosting] = useState<HostedSession | null>(null);
  const [listed, setListed] = useState<{ hosting: HostedSession | null; invitations: SessionInvitation[] }>({ hosting: null, invitations: [] });
  const [dismissed, setDismissed] = useState(readDismissed);
  const [snap, setSnap] = useState<FollowerSnapshot | null>(null);
  const [time, setTime] = useState<PlayerTime>({ position: 0, duration: 0 });
  const reporter = useRef<SessionReporter | null>(null);

  const failed = useCallback(
    (err: unknown) => toast(err instanceof ApiError && err.status < 500 ? err.message : "Couldn't reach the server.", 'error'),
    [toast],
  );

  // --- What there is ---
  /** Goes up when the list changes here: an answer to an earlier question is then out of date. */
  const asked = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const question = ++asked.current;
    const answer = await getSharedSessions({ signal });
    // Mostly the same, which is nothing to render the app again for.
    if (question === asked.current) setListed((old) => (JSON.stringify(old) === JSON.stringify(answer) ? old : answer));
    return answer;
  }, []);

  useEffect(() => {
    if (userId === undefined) return;
    let asking: AbortController | null = null;
    // One question at a time: the next would have a slow answer dropped.
    const poll = () => {
      if (document.visibilityState !== 'visible' || asking) return;
      const controller = (asking = new AbortController());
      const timeout = setTimeout(() => controller.abort(), INVITATIONS_TIMEOUT_MS);
      refresh(controller.signal)
        .catch(() => {})
        .finally(() => {
          clearTimeout(timeout);
          if (asking === controller) asking = null;
        });
    };
    // The answer to one from before the device slept may never come.
    const pollNow = () => {
      if (document.visibilityState !== 'visible') return;
      asking?.abort();
      asking = null;
      poll();
    };
    poll();
    const timer = setInterval(poll, hasFriends ? INVITATIONS_POLL_MS : FRIENDLESS_POLL_MS);
    document.addEventListener('visibilitychange', pollNow);
    window.addEventListener('online', pollNow);
    return () => {
      asking?.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', pollNow);
      window.removeEventListener('online', pollNow);
    };
  }, [userId, hasFriends, refresh]);

  // --- The user's own session ---
  const members = useRef<HostedSession['members']>([]);
  const show = useCallback(
    (session: HostedSession) => {
      for (const m of session.members) {
        if (m.status === 'listening' && members.current.find((old) => old.id === m.id)?.status !== 'listening') toast(`${m.username} is listening along.`);
      }
      members.current = session.members;
      setHosting(session);
    },
    [toast],
  );
  const close = useCallback(() => {
    reporter.current?.stop();
    reporter.current = null;
    members.current = [];
    setHosting(null);
  }, []);
  const open = useCallback(
    (session: HostedSession) => {
      close();
      members.current = session.members;
      setHosting(session);
      reporter.current = new SessionReporter(session.id, session.client, () => engine.sharedState(), show, () => {
        close();
        refresh().catch(() => {});
        toast('Your shared session has ended.', 'warning');
      });
    },
    [engine, close, show, refresh, toast],
  );

  // --- What guests press ---
  const hostedId = hosting?.id;
  const client = hosting?.client;
  const isControlled = !!hosting?.members.some((m) => m.can_control && m.status === 'listening');
  useEffect(() => {
    if (hostedId === undefined || !isControlled) return;
    return receiveCommands(hostedId, client!, (command) => {
      const done = runCommand(engine, command);
      if (!done) return;
      reporter.current?.check();
      toast(`${command.username} ${done}.`);
    });
  }, [hostedId, client, isControlled, engine, toast]);

  // One goes on when the page was reloaded.
  const keptRef = useRef<ReturnType<typeof takeKeptSession>>(null);
  useEffect(() => {
    if (userId === undefined) return;
    let left = false;
    const kept = (keptRef.current ??= takeKeptSession());
    if (kept) {
      refresh()
        .then((answer) => {
          if (!left && answer.hosting?.id === kept.id && answer.hosting.client === kept.client) open(answer.hosting);
          if (!left) keptRef.current = null;
        })
        .catch(() => {});
    }
    return () => {
      left = true;
    };
  }, [userId, open, refresh]);

  // --- A friend's session ---
  const ended = useCallback(
    async (session: JoinedSession, why: Ending) => {
      const { username } = session.host;
      if (why === 'otherTab') {
        toast(`You left ${username}'s session: another tab is playing.`);
        return;
      }
      const answer = await refresh().catch(() => null);
      // Still invited: they left it on another device.
      toast(answer?.invitations.some((i) => i.id === session.id) ? `You left ${username}'s session.` : `${username}'s session has ended.`);
    },
    [toast, refresh],
  );
  const endedRef = useRef(ended);
  useEffect(() => {
    endedRef.current = ended;
  }, [ended]);
  const [follower] = useState(
    () => new SessionFollower(new Audio(), setSnap, setTime, (session, why) => void endedRef.current(session, why)),
  );
  useEffect(() => follower.setVolume(volume, muted), [follower, volume, muted]);

  const session = snap?.session ?? null;
  const sessionId = session?.id;
  const hostName = session?.host.username;
  useEffect(() => {
    if (sessionId === undefined) return;
    engine.suspend(() => {
      follower.leave();
      toast(`You left ${hostName}'s session: the sleep timer ran out.`);
    });
    lockAudioJumps(true);
    return () => {
      setPlayingTitle(null);
      setListenerHandlers(null);
      updateMediaMetadata(null, null);
      lockAudioJumps(false);
      engine.resume();
    };
  }, [engine, follower, sessionId, hostName, toast]);
  const canControl = !!session?.can_control;
  const control = useMemo<Control | null>(() => {
    if (!canControl) return null;
    const send = (...command: Parameters<SessionFollower['control']>) => void follower.control(...command).catch(failed);
    return {
      play: () => send('play'),
      pause: () => send('pause'),
      togglePlay: () => void follower.toggle().catch(failed),
      seek: (seconds) => send('seek', seconds),
      skip: (seconds) => send('skip', seconds),
      next: () => send('next'),
      prev: () => send('prev'),
      setPlaybackRate: (rate) => send('rate', rate),
    };
  }, [canControl, follower, failed]);
  // After suspend(), which takes them away.
  useEffect(() => {
    if (sessionId === undefined) return;
    engine.setGuestKeys(control);
    setListenerHandlers(follower.listen, control && {
      play: control.togglePlay, pause: control.pause, previous: control.prev, next: control.next, seekBy: control.skip, seekTo: control.seek,
    });
  }, [engine, follower, sessionId, control]);
  const track = session ? snap!.track : null;
  const isPlaying = !!session && snap!.isPlaying;
  const queue = useSessionQueue(session);
  // Not again for every poll, as this renders whatever uses the player.
  const heard = useStable(track);
  const list = useMemo(() => listFor(heard, queue), [heard, queue]);
  const { hasChapters } = list;
  useEffect(() => {
    if (sessionId === undefined) return;
    updateMediaMetadata(track, session!.playlist);
    // They are new objects with every poll.
  }, [sessionId, track?.id, session?.playlist?.id]);
  useEffect(() => {
    if (sessionId !== undefined) setPlayingTitle(isPlaying ? documentTitleFor(track) : null);
  }, [sessionId, track?.id, isPlaying]);

  // Logged out, or someone else logged in.
  useEffect(
    () => () => {
      asked.current++;
      close();
      follower.leave();
      setListed({ hosting: null, invitations: [] });
    },
    [userId, close, follower],
  );

  const dismiss = useCallback((invitation: SessionInvitation) => {
    setDismissed((names) => {
      const next = [...names.filter((n) => n !== nameOf(invitation)), nameOf(invitation)].slice(-DISMISSED_KEPT);
      try {
        localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
      } catch {
        /* until the next visit */
      }
      return next;
    });
  }, []);

  const hostingId = hosting?.id;
  const api = useMemo<SharedSessionsApi>(() => {
    const { invitations } = listed;
    const leave = () => {
      // Who leaves knows of it.
      const invitation = invitations.find((i) => i.id === sessionId);
      if (invitation) dismiss(invitation);
      follower.leave();
      refresh().catch(() => {});
    };
    const change = async (request: () => Promise<{ session: HostedSession }>) => {
      try {
        const { session: changed } = await request();
        if (reporter.current) show(changed);
      } catch (err) {
        failed(err);
      }
    };
    const end = async (id: number) => {
      try {
        await endSharedSession(id).catch(ignoreGone);
        close();
        asked.current++;
        setListed((l) => ({ ...l, hosting: null }));
      } catch (err) {
        failed(err);
      }
    };
    return {
      hosting,
      hostingElsewhere: hosting ? null : listed.hosting,
      invitations,
      news: invitations.filter((i) => i.id !== sessionId && !i.is_in && !dismissed.includes(nameOf(i))),
      async start() {
        if (sessionId !== undefined) leave();
        try {
          open((await startSharedSession(newId(), engine.sharedState())).session);
        } catch (err) {
          failed(err);
        }
      },
      async end() {
        const id = hostingId ?? listed.hosting?.id;
        if (id !== undefined) await end(id);
      },
      invite: (friend, canControl) => change(() => inviteToSession(hostingId!, friend.id, canControl)),
      allowControl: (person, canControl) => change(() => allowSessionControl(hostingId!, person.id, canControl)),
      remove: (person: Person) => change(() => removeFromSession(hostingId!, person.id)),
      async join(invitation) {
        if (hostingId !== undefined) {
          toast('End your own shared session first.', 'warning');
          return;
        }
        try {
          await follower.join(invitation.id, String(userId));
          dismiss(invitation);
        } catch (err) {
          failed(err);
        }
        refresh().catch(() => {});
      },
      leave,
      dismiss,
      async quit() {
        if (hostingId !== undefined) await endSharedSession(hostingId).catch(() => {});
        close();
        follower.leave();
      },
    };
  }, [listed, hosting, hostingId, sessionId, dismissed, userId, engine, follower, open, close, show, dismiss, refresh, failed, toast]);

  const guest = useMemo<Guest | null>(
    () =>
      session && {
        sessionId: session.id,
        host: session.host,
        canControl: session.can_control,
        listeners: session.listeners,
        book: session.book,
        hasChapters,
        blocked: snap!.blocked,
        failed: snap!.failed,
        isPlaying: session.is_playing,
        listen: follower.listen,
        leave: api.leave,
      },
    [session, snap, hasChapters, follower, api.leave],
  );

  return (
    <SharedSessionsContext.Provider value={api}>
      <GuestContext.Provider value={guest}>
        {hosting && <ReportChanges reporter={reporter} />}
        <SharedPlayer guest={guest} control={control} snap={snap} heard={heard} list={list} time={time}>
          {children}
        </SharedPlayer>
      </GuestContext.Provider>
    </SharedSessionsContext.Provider>
  );
}

type Control = Pick<PlayerActions, 'play' | 'pause' | 'togglePlay' | 'seek' | 'skip' | 'next' | 'prev' | 'setPlaybackRate'>;

/** Do what a guest pressed. Returns what they did, for the user, or null when it was for another track. */
function runCommand(engine: PlayerEngine, { action, value, track_id }: SessionCommand): string | null {
  const now = engine.sharedState();
  if (action !== 'play' && action !== 'pause' && action !== 'rate' && track_id !== now.track_id) return null;
  switch (action) {
    case 'play':
      engine.play();
      return 'pressed play';
    case 'pause':
      engine.pause();
      return 'paused';
    case 'next':
      engine.next();
      return 'went to the next track';
    case 'prev':
      engine.prev();
      return 'went back';
    case 'skip':
      engine.skip(value!);
      return value! < 0 ? 'skipped back' : 'skipped ahead';
    case 'seek':
      engine.seek(value!);
      return value! < now.position ? 'skipped back' : 'skipped ahead';
    case 'rate':
      engine.setPlaybackRate(value!);
      return `set the speed to ${value}x`;
    default:
      return null;
  }
}

/** Has the reporter look whenever the player changes. (Its place says when it was moved.) */
function ReportChanges({ reporter }: { reporter: { current: SessionReporter | null } }) {
  const player = usePlayer();
  const time = usePlayerTime();
  useEffect(() => reporter.current?.check(), [reporter, player, time]);
  return null;
}

/** The user's own player, or what a guest hears, which only the host controls, and who may. */
function SharedPlayer({ guest, control, snap, heard, list, time, children }: {
  guest: Guest | null;
  control: Control | null;
  snap: FollowerSnapshot | null;
  heard: PlayableTrack | null;
  list: GuestList;
  time: PlayerTime;
  children: ReactNode;
}) {
  const own = usePlayer();
  const ownActions = usePlayerActions();
  const ownTime = usePlayerTime();
  const toast = useToast();
  const hostName = guest?.host.username;
  const said = useRef(0);

  /** Instead of everything that would change what plays. */
  const refuse = useCallback(() => {
    // Some call two of them at once.
    if (Date.now() - said.current < 1000) return;
    said.current = Date.now();
    toast(`${hostName} decides what plays. Leave the shared session to play something yourself.`);
  }, [toast, hostName]);

  const trackId = heard?.id;
  const blocked = !!guest?.blocked;
  const listen = guest?.listen;
  const actions = useMemo<PlayerActions>(() => {
    if (!hostName) return ownActions;
    const play = () => (blocked ? listen!() : refuse());
    return {
      ...ownActions,
      playTrack: refuse,
      playPlaylist: refuse,
      loadPlaybackState: refuse,
      toggleIfCurrent: (id) => {
        if (id !== trackId) return false;
        (control?.togglePlay ?? play)();
        return true;
      },
      play,
      pause: refuse,
      togglePlay: play,
      seek: refuse,
      skip: refuse,
      next: refuse,
      prev: refuse,
      toggleShuffle: refuse,
      cycleRepeat: refuse,
      setPlaybackRate: refuse,
      jumpTo: refuse,
      enqueue: refuse,
      ...control,
    };
  }, [ownActions, hostName, control, trackId, blocked, listen, refuse]);

  const session = guest ? snap!.session : null;
  const playlistId = session?.playlist?.id;
  const playlistName = session?.playlist?.name;
  const isPlaying = !!guest && snap!.isPlaying;
  const rate = session?.playback_rate ?? 1;
  const hasNext = !!control && !!session?.next_track;
  // A song at least starts over. Without the book, there is no telling whether a chapter is the first.
  const hasPrev = !!control && !!heard && (!isSpoken(heard.type) || !list.hasChapters || list.queueIndex > 0);
  const player = useMemo<PlayerApi>(() => {
    if (!hostName) return own;
    return {
      ...own,
      ...actions,
      currentTrack: heard,
      playlist: playlistId === undefined ? null : { id: playlistId, name: playlistName! },
      queue: list.queue,
      queueIndex: list.queueIndex,
      upNext: list.upNext,
      isPlaying,
      shuffle: false,
      repeat: 'off',
      playbackRate: rate,
      hasPrev,
      hasNext,
      canShuffle: false,
      playingQueued: false,
      ended: false,
      remoteDevice: null,
      audioError: null,
    };
  }, [own, hostName, actions, heard, list, playlistId, playlistName, isPlaying, rate, hasPrev, hasNext]);

  const isGuest = !!guest;
  const kept = useMemo(() => (isGuest ? { player: own, time: ownTime } : null), [isGuest, own, ownTime]);

  return (
    <PlayerActionsContext.Provider value={actions}>
      <PlayerContext.Provider value={player}>
        <PlayerTimeContext.Provider value={guest ? time : ownTime}>
          <OwnPlayerContext.Provider value={kept}>{children}</OwnPlayerContext.Provider>
        </PlayerTimeContext.Provider>
      </PlayerContext.Provider>
    </PlayerActionsContext.Provider>
  );
}

/** The same object for as long as it says the same. */
function useStable<T>(value: T): T {
  const [kept, setKept] = useState(value);
  if (kept === value || JSON.stringify(kept) === JSON.stringify(value)) return kept;
  setKept(value);
  return value;
}
