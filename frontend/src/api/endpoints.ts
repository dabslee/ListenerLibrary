// One function per API endpoint (see docs/react-port.md). Pages and the
// player call these rather than building URLs themselves.

import { api, qs, type RequestOptions } from './client';
import type {
  Bookmark,
  Ebook,
  EbookAnnotation,
  EbookContent,
  EbookNotes,
  EbookReading,
  EbookSync,
  GroupedBookmarks,
  HomeFeed,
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
  Track,
  TrackOption,
  Transcript,
  TranscriptListItem,
  TranscriptSearchHit,
  TranscriptSegment,
  TrackType,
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
/** Which of these tracks (at most 5000) the user may play, and which user that is. */
export const getTrackAccess = (trackIds: number[]) =>
  api.post<{ user_id: number; track_ids: number[] }>('/api/tracks/access/', { track_ids: trackIds }, { quiet401: true });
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
  sort?: PlaylistSort;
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
