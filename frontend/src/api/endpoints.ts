// One function per API endpoint (see docs/react-port.md). Pages and the
// player call these rather than building URLs themselves.

import { api, qs, type RequestOptions } from './client';
import type {
  Bookmark,
  BookPlaces,
  Ebook,
  EbookAnnotation,
  EbookContent,
  EbookNotes,
  EbookReading,
  EbookSync,
  FriendsInfo,
  GroupedBookmarks,
  HomeFeed,
  HostedSession,
  JoinedSession,
  LibraryInfo,
  Paginated,
  PlaybackResponse,
  PlaybackState,
  PlaybackUpdate,
  PlaybackUpdateResponse,
  PlaylistDetail,
  PlaylistSummary,
  ProfileInfo,
  SessionInfo,
  SessionCommand,
  DeviceCommand,
  DeviceEntry,
  DeviceOrder,
  HomeArrangement,
  SessionInvitation,
  SessionQueue,
  SharedState,
  SharePerson,
  Track,
  TrackOption,
  TrackType,
  Transcript,
  TranscriptListItem,
  TranscriptSearchHit,
  TranscriptSegment,
  User,
} from './types';

// --- Session / auth ---
export const getSession = (opts: RequestOptions = {}) => api.get<SessionInfo>('/api/session/', { quiet401: true, ...opts });
export const login = (username: string, password: string) =>
  api.post<{ user: User }>('/api/auth/login/', { username, password }, { quiet401: true });
export const logout = (opts: RequestOptions = {}) => api.post<{ status: string }>('/api/auth/logout/', undefined, opts);
export const register = (username: string, password1: string, password2: string) =>
  api.post<{ user: User }>('/api/auth/register/', { username, password1, password2 }, { quiet401: true });
export const getProfile = () => api.get<ProfileInfo>('/api/profile/');
const pictureForm = (picture: Blob) => {
  const form = new FormData();
  form.append('picture', picture, picture instanceof File ? picture.name : 'picture.jpg');
  return form;
};
export const uploadAvatar = (picture: Blob) => api.post<{ user: User }>('/api/profile/avatar/', pictureForm(picture));
export const deleteAvatar = () => api.del<{ user: User }>('/api/profile/avatar/');
export const uploadBackground = (picture: Blob) => api.post<{ user: User }>('/api/profile/background/', pictureForm(picture));
export const deleteBackground = () => api.del<{ user: User }>('/api/profile/background/');
export const putAppearance = (appearance: object) => api.put<{ success: true }>('/api/profile/appearance/', { appearance });
export const putPrivacy = (privacy: { share_listening?: boolean; share_progress?: boolean }) => api.put<{ user: User }>('/api/profile/privacy/', privacy);
export const putHomeSections = (sections: HomeArrangement) => api.put<{ user: User }>('/api/profile/home/', sections);

// --- Tracks ---
export type TrackSort = 'name' | 'last_played' | 'last_modified';
export const TRACK_SORTS: readonly TrackSort[] = ['name', 'last_played', 'last_modified'];
export interface TrackQuery {
  search?: string;
  artist?: string;
  playlist?: number | string;
  type?: TrackType | '';
  sort?: TrackSort;
  page?: number;
  per_page?: number;
}
export const listTracks = (q: TrackQuery = {}, opts?: RequestOptions) =>
  api.get<Paginated<Track>>(`/api/tracks/${qs({ ...q })}`, opts);
export const getHome = (opts?: RequestOptions) => api.get<HomeFeed>('/api/home/', opts);
export const getLibrary = () => api.get<LibraryInfo>('/api/library/');
interface TrackAccess {
  user_id: number;
  track_ids: number[];
}
/** The most ids one request may ask about. */
const ACCESS_BATCH = 5000;
/** Which of these tracks the user may play, and which user that is. */
export async function getTrackAccess(trackIds: number[]): Promise<TrackAccess> {
  const answer = await api.post<TrackAccess>('/api/tracks/access/', { track_ids: trackIds.slice(0, ACCESS_BATCH) }, { quiet401: true });
  if (trackIds.length > ACCESS_BATCH) {
    const rest = await getTrackAccess(trackIds.slice(ACCESS_BATCH));
    if (rest.user_id !== answer.user_id) throw new Error('Someone else signed in');
    answer.track_ids.push(...rest.track_ids);
  }
  return answer;
}
export const getTrackOptions = () => api.get<TrackOption[]>('/api/tracks/options/');
/**
 * fields: name, artist, type, file, icon?, source_file?, request_transcript?,
 * playlists? (repeated ids of owned playlists; the track is appended to each)
 */
export const createTrack = (form: FormData) => api.post<{ track: Track }>('/api/tracks/', form);
export const getTrack = (id: number) => api.get<{ track: Track; transcript: Transcript | null }>(`/api/tracks/${id}/`);
/** fields (all optional): name, artist, type, file, icon */
export const updateTrack = (id: number, form: FormData) => api.post<{ track: Track }>(`/api/tracks/${id}/`, form);
export const deleteTrack = (id: number) => api.del<{ status: string; message: string }>(`/api/tracks/${id}/`);

// --- Transcripts ---
export const requestTranscript = (trackId: number) => {
  const form = new FormData();
  form.set('action', 'request');
  return api.post<{ transcript: Transcript }>(`/api/tracks/${trackId}/transcript/`, form);
};
export const uploadTranscript = (trackId: number, file: File) => {
  const form = new FormData();
  form.set('action', 'upload');
  form.set('source_file', file);
  return api.post<{ transcript: Transcript }>(`/api/tracks/${trackId}/transcript/`, form);
};
export const cancelTranscript = (trackId: number) =>
  api.post<{ transcript: Transcript }>(`/api/tracks/${trackId}/transcript/cancel/`);
export const getTranscriptSegments = (trackId: number, opts?: RequestOptions) =>
  api.get<{ status: 'success'; transcript: TranscriptSegment[] } | { status: 'unavailable' }>(
    `/api/tracks/${trackId}/transcript/segments/`,
    opts,
  );
export const listTranscripts = (page = 1) =>
  api.get<Paginated<TranscriptListItem>>(`/api/transcripts/${qs({ page })}`);
/** playlistId limits to one playlist; inPlaylists limits to tracks in any
 *  playlist the user can open, one hit per playlist (each carries `playlist`). */
export const searchTranscripts = (
  q: string,
  scope: { playlistId?: number; inPlaylists?: boolean } = {},
  opts?: RequestOptions,
) =>
  api.get<TranscriptSearchHit[]>(
    `/api/transcripts/search/${qs({ q, playlist_id: scope.playlistId, in_playlists: scope.inPlaylists ? 1 : undefined })}`,
    opts,
  );

// --- Playlists ---
export const listPlaylists = () => api.get<PlaylistSummary[]>('/api/playlists/');
export type PlaylistSort = 'last_played' | 'name' | 'last_modified';
export const PLAYLIST_SORTS: readonly PlaylistSort[] = ['last_played', 'name', 'last_modified'];
export type PlaylistOwnerFilter = '' | 'mine' | 'shared';
export interface PlaylistQuery {
  search?: string;
  owner?: PlaylistOwnerFilter;
  artist?: string;
  kind?: TrackType | '';
  /** last_shared: shared with the user most recently first. */
  sort?: PlaylistSort | 'last_shared';
  page?: number;
  per_page?: number;
}
/** The playlists page: one filtered, sorted page (summaries carry last_played). */
export const listPlaylistsPage = (q: PlaylistQuery = {}, opts?: RequestOptions) =>
  api.get<Paginated<PlaylistSummary>>(`/api/playlists/${qs({ paged: 1, ...q })}`, opts);
/** fields: name, image?, tracks (repeated ids) */
export const createPlaylist = (form: FormData) => api.post<{ playlist: PlaylistSummary }>('/api/playlists/', form);
/** fields: name, image?, default_track_type, default_track_icon?, tracks (repeated files) */
export const uploadPlaylist = (form: FormData) =>
  api.post<{ playlist: PlaylistSummary }>('/api/playlists/upload/', form);
export const getPlaylist = (id: number, search?: string, opts?: RequestOptions) =>
  api.get<PlaylistDetail>(`/api/playlists/${id}/${qs({ search })}`, opts);
/**
 * fields (all optional): name, image, tracks (repeated ids; replaces the
 * set), track_type (sets the type of every track in the playlist)
 */
export const updatePlaylist = (id: number, form: FormData) =>
  api.post<{ playlist: PlaylistSummary }>(`/api/playlists/${id}/`, form);
export const deletePlaylist = (id: number) => api.del<{ status: string }>(`/api/playlists/${id}/`);
export const reorderPlaylist = (id: number, trackIds: number[]) =>
  api.post<{ status: string }>(`/api/playlists/${id}/reorder/`, { track_ids: trackIds });
export const togglePlaylistTrack = (playlistId: number, trackId: number, action: 'add' | 'remove') =>
  api.post<{ status: string; action: 'added' | 'removed'; message: string }>(`/api/playlists/${playlistId}/tracks/`, {
    track_id: trackId,
    action,
  });
export const removePlaylistTrack = (playlistId: number, trackId: number) =>
  api.del<{ status: string; message: string }>(`/api/playlists/${playlistId}/tracks/${trackId}/`);

/** The owner's friends, and whoever else can open the playlist. */
export const getPlaylistShares = (id: number, opts?: RequestOptions) =>
  api.get<{ people: SharePerson[] }>(`/api/playlists/${id}/shares/`, opts);
export const sharePlaylist = (id: number, userId: number) =>
  api.put<{ status: string }>(`/api/playlists/${id}/shares/${userId}/`, undefined);
/** By the owner, or by the user it is shared with. */
export const unsharePlaylist = (id: number, userId: number) => api.del<{ status: string }>(`/api/playlists/${id}/shares/${userId}/`);

/** Where friends are in an audiobook they can open, too. In the background, as getFriends. */
export const getPlaylistFriends = (id: number, opts?: RequestOptions) =>
  api.get<BookPlaces>(`/api/playlists/${id}/friends/`, { quiet401: true, ...opts });
/** Whether the user sees them. */
export const showPlaylistFriends = (id: number, shown: boolean) => api.put<BookPlaces>(`/api/playlists/${id}/friends/`, { shown });

// --- Friends ---
/** Asked for in the background, so a 401 doesn't log the app out (see getPlayback). */
export const getFriends = (opts?: RequestOptions) => api.get<FriendsInfo>('/api/friends/', { quiet401: true, ...opts });
/** accepted: they had asked the user already. */
export const askFriend = (username: string) =>
  api.post<{ status: 'requested' | 'accepted'; username: string }>('/api/friends/requests/', { username });
export const acceptFriendRequest = (id: number) => api.post<{ status: string }>(`/api/friends/requests/${id}/`);
/** Decline one, or withdraw the user's own. */
export const dropFriendRequest = (id: number) => api.del<{ status: string }>(`/api/friends/requests/${id}/`);
export const endFriendship = (userId: number) => api.del<{ status: string }>(`/api/friends/${userId}/`);

// --- Shared sessions ---
// Mostly asked for in the background (see getPlayback for quiet401).
const sessionUrl = (id: number) => `/api/shared-sessions/${id}/`;
export const getSharedSessions = (opts?: RequestOptions) =>
  api.get<{ hosting: HostedSession | null; invitations: SessionInvitation[] }>('/api/shared-sessions/', { quiet401: true, ...opts });
/** Replaces the one the user has open. */
export const startSharedSession = (client: string, state: SharedState) =>
  api.post<{ session: HostedSession }>('/api/shared-sessions/', { client, ...state });
/** What the host plays, or that their page is closing. A 404 when the session is over, or runs elsewhere. */
export const reportSharedSession = (id: number, client: string, state: SharedState | { leaving: true }, opts?: RequestOptions) =>
  api.post<{ session: HostedSession; server_time_ms: number }>(sessionUrl(id), { client, ...state }, { quiet401: true, ...opts });
export const endSharedSession = (id: number) => api.del<{ status: string }>(sessionUrl(id));
export const inviteToSession = (id: number, userId: number, can_control: boolean) =>
  api.put<{ session: HostedSession }>(`${sessionUrl(id)}members/${userId}/`, { can_control });
export const allowSessionControl = (id: number, userId: number, can_control: boolean) =>
  api.patch<{ session: HostedSession }>(`${sessionUrl(id)}members/${userId}/`, { can_control });
export const removeFromSession = (id: number, userId: number) => api.del<{ session: HostedSession }>(`${sessionUrl(id)}members/${userId}/`);
export const joinSharedSession = (id: number) => api.post<{ session: JoinedSession }>(`${sessionUrl(id)}join/`);
export const leaveSharedSession = (id: number, opts?: RequestOptions) =>
  api.del<{ status: string }>(`${sessionUrl(id)}join/`, { quiet401: true, ...opts });
/** A 404 when it is over, or the user isn't in it any more. With `known`, the answer waits for up to 8 seconds
 *  (`waited_ms`) for another version than that. */
export const getSharedSession = (id: number, known?: string, opts?: RequestOptions) =>
  api.get<{ session: JoinedSession; waited_ms?: number }>(`${sessionUrl(id)}${qs({ known })}`, { quiet401: true, ...opts });

/** For the host's player: what guests pressed since the command `after`. The answer waits for that for up to 8 seconds. */
export const getSessionCommands = (id: number, client: string, after: number, opts?: RequestOptions) =>
  api.get<{ commands: SessionCommand[] }>(`${sessionUrl(id)}commands/${qs({ client, after })}`, { quiet401: true, ...opts });
/** A 403 when the user may not control the host's player. */
export const sendSessionCommand = (id: number, command: Omit<SessionCommand, 'id' | 'username'>) =>
  api.post<{ status: string }>(`${sessionUrl(id)}commands/`, command);

/** What plays next in it. */
export const getSessionQueue = (id: number, opts?: RequestOptions) =>
  api.get<SessionQueue>(`${sessionUrl(id)}queue/`, { quiet401: true, ...opts });

// --- Books to read along in ---
export const ebookUrl = (playlistId: number) => `/api/playlists/${playlistId}/ebook/`;
/** Lines up tracks whose transcript is new, so it can take a few seconds. */
export const getEbook = (playlistId: number, opts?: RequestOptions) => api.get<{ ebook: Ebook | null }>(ebookUrl(playlistId), opts);
export const deleteEbook = (playlistId: number) => api.del<{ status: string }>(ebookUrl(playlistId));
/** Queue the tracks without a transcript. */
export const transcribeForEbook = (playlistId: number) => api.post<{ ebook: Ebook }>(`${ebookUrl(playlistId)}transcribe/`);
export const ebookContentUrl = (ebookId: number) => `/api/ebooks/${ebookId}/content/`;
export const getEbookContent = (ebookId: number, opts?: RequestOptions) => api.get<EbookContent>(ebookContentUrl(ebookId), opts);
export const ebookSyncUrl = (playlistId: number) => `${ebookUrl(playlistId)}sync/`;
export const getEbookSync = (playlistId: number, opts?: RequestOptions) => api.get<EbookSync>(ebookSyncUrl(playlistId), opts);
/** For a track that isn't played in a playlist: from the book of one it is in. */
export const getTrackEbookSync = (trackId: number, opts?: RequestOptions) =>
  api.get<EbookSync>(`/api/tracks/${trackId}/ebook/sync/`, opts);
/** The EPUB itself, for the owner; a page of Django's, to link to. */
export const ebookDownloadUrl = (ebookId: number) => `/ebook/${ebookId}/download/`;
/** A picture or font in a book. */
export const ebookFileUrl = (ebookId: number, file: number) => `/api/ebooks/${ebookId}/files/${file}/`;
/** The highlights, notes and bookmarks of whoever asks, and where they are in the book. */
export const getEbookNotes = (ebookId: number, opts?: RequestOptions) =>
  api.get<EbookNotes>(`/api/ebooks/${ebookId}/annotations/`, { quiet401: true, ...opts });
/** Add or change one. Of two changes the newest counts, so the answer can be another. */
export const putEbookAnnotation = (ebookId: number, { id, ...rest }: EbookAnnotation, opts?: RequestOptions) =>
  api.put<{ annotation: EbookAnnotation }>(`/api/ebooks/${ebookId}/annotations/${id}/`, rest, { quiet401: true, ...opts });
export const deleteEbookAnnotation = (ebookId: number, id: string, opts?: RequestOptions) =>
  api.del<{ status: string }>(`/api/ebooks/${ebookId}/annotations/${id}/`, { quiet401: true, ...opts });
/** The newest counts, so the answer can be another device's. */
export const putEbookReading = (ebookId: number, reading: EbookReading, opts?: RequestOptions) =>
  api.put<{ reading: EbookReading }>(`/api/ebooks/${ebookId}/reading/`, reading, { quiet401: true, ...opts });

// --- Playback sync ---
// Background requests (heartbeat, polls, offline replay): a 401 here must not
// log the app out, because logging out resets the player and would cut off
// the audio mid-listen. The engine treats a 401 like any other sync failure;
// the next request the user makes (navigation, an action) reports the
// expired session as usual.
export const getPlayback = (opts?: RequestOptions) =>
  api.get<PlaybackResponse>('/api/playback/', { quiet401: true, ...opts });
export const postPlayback = (update: PlaybackUpdate, opts?: RequestOptions) =>
  api.post<PlaybackUpdateResponse>('/api/playback/', update, { quiet401: true, ...opts });

/** Says that this player is there, and asks what it was told to do. The answer waits for that for up to 8 seconds. */
export const getDeviceCommands = (
  ask: { device_id: string; client: string; name: string; playing: number; after: number; hold: number; known?: string },
  opts?: RequestOptions,
) =>
  api.get<{ commands: DeviceCommand[]; devices: DeviceEntry[] }>(`/api/devices/commands/${qs(ask)}`, { quiet401: true, ...opts });
/** As the page closes, so that the other devices know at once. */
export const leaveDevice = (deviceId: string, client: string) =>
  api.post<{ status: string }>(`/api/devices/${encodeURIComponent(deviceId)}/leave/`, { client }, { quiet401: true, keepalive: true });
/** A 404 when that device is gone. */
export const sendDeviceCommand = (deviceId: string, order: DeviceOrder) =>
  api.post<{ status: string }>(`/api/devices/${encodeURIComponent(deviceId)}/commands/`, order, { quiet401: true });

// --- Bookmarks ---
export const listBookmarks = (opts?: RequestOptions) => api.get<Bookmark[]>('/api/bookmarks/', opts);
/** With the ones made in the e-reader, by book. */
export const listGroupedBookmarks = () => api.get<GroupedBookmarks>('/api/bookmarks/grouped/');
export const createBookmark = (body: {
  name: string;
  track_id?: number;
  position?: number;
  playlist_id?: number | null;
  shuffle?: boolean;
}) => api.post<{ bookmark: Bookmark }>('/api/bookmarks/', body);
export const deleteBookmark = (id: number) => api.del<{ status: string; message: string }>(`/api/bookmarks/${id}/`);
export const playBookmark = (id: number, device: { device_id: string; device_name: string }) =>
  api.post<{ state: PlaybackState }>(`/api/bookmarks/${id}/play/`, device);
