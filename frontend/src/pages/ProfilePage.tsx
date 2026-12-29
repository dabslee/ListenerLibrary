// Settings: the user's picture, a way to the Appearance page, what the home
// page shows, what friends see,
// this device's name for playback handoff, and the user's storage usage.

import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { deleteAvatar, getProfile, putHomeSections, putPrivacy, uploadAvatar } from '../api/endpoints';
import type { HomeArrangement, ProfileInfo, User } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import Avatar from '../components/Avatar';
import CropModal from '../components/CropModal';
import { Meter } from '../components/PageParts';
import { useToast } from '../components/Toasts';
import { focusIfLost } from '../lib/focus';
import { formatBytes } from '../lib/format';
import { arrangeHome, toArrangement, type HomeSection } from '../lib/homeSections';
import { usePlayer } from '../player/context';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ProfileSection({ user }: { user: User }) {
  const { updateUser } = useAuth();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  /** The picture that was picked, while its part to use is. */
  const [picked, setPicked] = useState<File | null>(null);

  const change = async (request: Promise<{ user: User }>, done: string) => {
    setBusy(true);
    try {
      updateUser((await request).user);
      toast(done, 'success');
      return true;
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't reach the server. Your picture is unchanged.", 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // so the same file can be picked again
    if (file) setPicked(file);
  };

  return (
    <section className="panel profile-row">
      <Avatar name={user.username} url={user.avatar_url} color={user.avatar_color} size={72} />
      <div className="min-w-0">
        <h2 className="mb-2 text-truncate">{user.username}</h2>
        <div className="photo-row">
          <input ref={fileRef} id="id_avatar" type="file" accept="image/*" hidden onChange={onFile} />
          <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? 'Saving…' : user.avatar_url ? 'Change picture' : 'Add a picture'}
          </button>
          {user.avatar_url && (
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              disabled={busy}
              onClick={() => void change(deleteAvatar(), 'Profile picture removed.').then(() => focusIfLost('.photo-row .btn'))}
            >
              Remove
            </button>
          )}
        </div>
        <div className="form-text">Visible to your friends and to people you send a friend request.</div>
      </div>
      <CropModal
        file={picked}
        busy={busy}
        // After an error the dialog stays, to try again.
        onSave={(picture) => void change(uploadAvatar(picture), 'Profile picture saved.').then((saved) => saved && setPicked(null))}
        onHide={() => setPicked(null)}
        onUnreadable={() => {
          setPicked(null);
          toast("This picture can't be opened. Try another one.", 'error');
        }}
        onExited={() => focusIfLost('.photo-row .btn')}
      />
    </section>
  );
}

function AppearanceLink() {
  return (
    <Link to="/appearance/" className="panel panel-link">
      <i className="fas fa-palette fs-4 text-primary" aria-hidden="true"></i>
      <div className="flex-grow-1">
        <h2>Appearance</h2>
      </div>
      <i className="fas fa-chevron-right text-muted" aria-hidden="true"></i>
    </Link>
  );
}

const PRIVACY = [
  { name: 'share_listening', label: "Show friends what I'm listening to" },
  { name: 'share_progress', label: 'Show friends where I am in audiobooks we share' },
] as const;

function PrivacySection({ user }: { user: User }) {
  const { updateUser } = useAuth();
  const toast = useToast();
  /** What was just picked, until the server has it. */
  const [picked, setPicked] = useState<{ name: string; on: boolean } | null>(null);

  const change = async (name: (typeof PRIVACY)[number]['name'], on: boolean) => {
    if (picked) return;
    setPicked({ name, on });
    try {
      updateUser((await putPrivacy({ [name]: on })).user);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't reach the server. Nothing was changed.", 'error');
    } finally {
      setPicked(null);
    }
  };

  return (
    <section className="panel">
      <h2>Privacy</h2>
      {PRIVACY.map(({ name, label }) => (
        <div key={name} className="setting-row">
          <label htmlFor={name}>{label}</label>
          <div className="form-check form-switch">
            <input
              id={name}
              type="checkbox"
              role="switch"
              className="form-check-input"
              checked={picked?.name === name ? picked.on : (user[name] ?? true)}
              aria-describedby="privacy-help"
              onChange={(e) => void change(name, e.target.checked)}
            />
          </div>
        </div>
      ))}
      <div id="privacy-help" className="form-text">
        When one is off, friends see "Private" there.
      </div>
    </section>
  );
}

/** One section of the home page: dragged into place like a track of a playlist. */
function HomeRow({ section, onShow }: { section: HomeSection; onShow(shown: boolean): void }) {
  const { id, label, shown } = section;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    ...(isDragging ? { zIndex: 3, background: 'var(--ll-surface-3)', boxShadow: 'var(--ll-shadow)' } : {}),
  };

  return (
    <li ref={setNodeRef} className="track-row" style={style}>
      <span ref={setActivatorNodeRef} className="drag-handle" title="Drag to reorder" {...attributes} {...listeners} aria-label={`Reorder ${label}`}>
        <i className="fas fa-grip-vertical" aria-hidden="true"></i>
      </span>
      <label htmlFor={`home-${id}`} className="flex-grow-1">
        {label}
      </label>
      <div className="form-check form-switch mb-0">
        <input id={`home-${id}`} type="checkbox" role="switch" className="form-check-input" checked={shown} onChange={(e) => onShow(e.target.checked)} />
      </div>
    </li>
  );
}

function HomeScreenSection({ user }: { user: User }) {
  const { updateUser } = useAuth();
  const toast = useToast();
  /** What was just changed, until the server has it. */
  const [picked, setPicked] = useState<HomeArrangement | null>(null);
  const sections = arrangeHome(picked ?? user.home_sections);

  const save = async (next: HomeSection[]) => {
    if (picked) return;
    const arrangement = toArrangement(next);
    setPicked(arrangement);
    try {
      updateUser((await putHomeSections(arrangement)).user);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't reach the server. Nothing was changed.", 'error');
    } finally {
      setPicked(null);
    }
  };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const indexOf = (id: UniqueIdentifier) => sections.findIndex((s) => s.id === id);
  const labelOf = (id: UniqueIdentifier) => sections[indexOf(id)]?.label;
  const placeOf = (id: UniqueIdentifier) => `position ${indexOf(id) + 1} of ${sections.length}`;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${labelOf(active.id)}, ${placeOf(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${labelOf(active.id)}, ${placeOf(over.id)}.` : undefined),
    onDragEnd: ({ active, over }) => `${labelOf(active.id)} dropped${over ? `, ${placeOf(over.id)}` : ''}.`,
    onDragCancel: ({ active }) => `${labelOf(active.id)} is back where it was.`,
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) void save(arrayMove(sections, indexOf(active.id), indexOf(over.id)));
  };

  return (
    <section className="panel">
      <h2>Home screen</h2>
      <DndContext sensors={sensors} collisionDetection={closestCenter} accessibility={{ announcements }} onDragEnd={onDragEnd}>
        <SortableContext items={sections.map((s) => s.id)} strategy={verticalListSortingStrategy}>
          <ul className="track-list mb-0">
            {sections.map((section) => (
              <HomeRow
                key={section.id}
                section={section}
                onShow={(shown) => void save(sections.map((s) => (s.id === section.id ? { ...s, shown } : s)))}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </section>
  );
}

function DeviceSection() {
  const { deviceName, setDeviceName } = usePlayer();
  const toast = useToast();
  // null until edited, so the field follows the player's name until then.
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? deviceName;
  const trimmed = value.trim();

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    setDeviceName(trimmed);
    setDraft(null);
    toast('Device name saved.', 'success');
  };

  return (
    <section className="panel">
      <h2>This device</h2>
      <form onSubmit={onSubmit}>
        <label htmlFor="device-name" className="form-label">
          Device name
        </label>
        <div className="d-flex gap-2" style={{ maxWidth: 400 }}>
          <input
            id="device-name"
            type="text"
            className="form-control"
            maxLength={100}
            value={value}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!trimmed || trimmed === deviceName}>
            Save
          </button>
        </div>
        <div className="form-text">Shown on your other devices.</div>
      </form>
    </section>
  );
}

function StorageSection() {
  const [profile, setProfile] = useState<ProfileInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getProfile()
      .then((p) => {
        if (!cancelled) setProfile(p);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Storage usage is unavailable offline.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  let body: ReactNode;
  if (error) {
    body = <p className="text-muted fst-italic">{error}</p>;
  } else if (!profile) {
    body = (
      <div className="spinner-border spinner-border-sm text-secondary" role="status">
        <span className="visually-hidden">Loading...</span>
      </div>
    );
  } else {
    const { usage, limit, percentage } = profile.storage;
    const high = percentage > 75; // same warning threshold as the track list
    body = (
      <>
        <p className={`mb-2 ${high ? 'text-danger' : 'text-muted'}`}>
          {formatBytes(usage)} of {formatBytes(limit)} used ({percentage.toFixed(1)}%)
        </p>
        <Meter className={`mb-3${high ? ' meter-high' : ''}`} fraction={percentage / 100} label="Storage used" />
        <p className="mb-0">
          <Link to="/tracks/">{plural(profile.track_count, 'track')}</Link>
          {' · '}
          <Link to="/playlists/">{plural(profile.playlist_count, 'playlist')}</Link>
        </p>
      </>
    );
  }

  return (
    <section className="panel">
      <h2>Storage</h2>
      {body}
    </section>
  );
}

export default function ProfilePage() {
  const { user } = useAuth();
  return (
    <div className="page-narrow">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      {user && <ProfileSection user={user} />}
      <AppearanceLink />
      {user && <HomeScreenSection user={user} />}
      {user && <PrivacySection user={user} />}
      <DeviceSection />
      <StorageSection />
    </div>
  );
}
