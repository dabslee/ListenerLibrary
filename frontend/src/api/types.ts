// DTOs returned by the Django JSON API. Keep in sync with docs/react-port.md
// and player/serializers.py.

export type TrackType = 'song' | 'podcast' | 'audiobook';
/** The type all of a playlist's tracks share; null when it has none. */
export type PlaylistKind = TrackType | 'mixed' | null;
export type TranscriptStatus = 'none' | 'pending' | 'processing' | 'completed' | 'failed';

export interface Track {
  id: number;
  name: string;
  artist: string | null;
  type: TrackType;
  duration: number;
  file_size: number;
  icon_url: string | null;
  stream_url: string;
  download_url: string | null;
  position: number;
  /** When the server recorded `position` (epoch ms, server clock); 0 when there is no saved progress. */
  position_recorded_at_ms: number;
  last_played: string | null;
  /** Last upload or edit (ISO-8601); the tracks page's "Last Modified" sort. */
  updated_at: string;
  transcript_status: TranscriptStatus;
  is_owner: boolean;
  playlist_ids?: number[];
}

export interface Transcript {
  track_id: number;
  status: Exclude<TranscriptStatus, 'none'>;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  processing_started_at: string | null;
  export_url: string | null;
}

export interface PlaylistRef {
  id: number;
  name: string;
}

export interface PlaylistSummary extends PlaylistRef {
  image_url: string | null;
  is_owner: boolean;
  owner_username: string;
  owner_avatar_url?: string | null;
  owner_avatar_color?: string;
  track_count: number;
  total_duration: number;
  kind: PlaylistKind;
  /** The artist, author or show all its tracks share, if they do. */
  artist: string | null;
  updated_at: string;
  /** When the user last played any of its tracks; only on the paged list. */
  last_played?: string | null;
}

export interface PlaylistDetail extends PlaylistSummary {
  items: Track[];
  track_ids: number[];
  /** The book to read along in; null when it has none. Details only. */
  ebook_id?: number | null;
}

/**
 * ready: lined up with the book; unmatched: not in it; aligning: about to be
 * lined up; waiting: being transcribed; missing: no transcript.
 */
export type EbookTrackStatus = 'ready' | 'unmatched' | 'aligning' | 'waiting' | 'missing';

/** The book an audiobook playlist is a recording of. */
export interface Ebook {
  id: number;
  title: string;
  author: string;
  file_size: number;
  /** In the playlist's order. */
  tracks: Array<{ track_id: number; status: EbookTrackStatus }>;
}

/**
 * One page of the book, as harmless HTML (player/epub.py). Its sentences are in
 * <x-s data-s="number">, and pictures have a data-file number instead of a src.
 * A link to a place in the book is <a data-to="document index#id">, with a
 * data-note when it is the number of a footnote.
 */
export interface EbookDocument {
  html: string;
  /** The attributes of its <html> and <body>, which its styles may go by. */
  root: Record<string, string>;
  body: Record<string, string>;
  /** Indexes in EbookContent.styles. */
  styles: number[];
  /** The number of its first sentence, and how many it has. They are numbered through the whole book. */
  first: number;
  count: number;
}

export interface EbookFont {
  family: string;
  file: number;
  weight?: string;
  style?: string;
  stretch?: string;
  'unicode-range'?: string;
}

/** A line of the book's table of contents. `sentence` is the first one there. */
export interface EbookChapter {
  title: string;
  /** 0 for a chapter, 1 for a section in it, and so on. */
  level: number;
  /** Index in EbookContent.documents. */
  document: number;
  sentence: number;
}

export interface EbookContent {
  id: number;
  /** Missing in a book saved for offline by an older version of the app, as is `contents`. */
  title?: string;
  author?: string;
  contents?: EbookChapter[];
  documents: EbookDocument[];
  /** CSS, without anything that loads a file. */
  styles: string[];
  fonts: EbookFont[];
  /** How many pictures and fonts there are. */
  files: number;
}

/** When a track starts reading a sentence: [sentence number, seconds], in order. */
export type EbookCue = [sentence: number, start: number];

export interface EbookSync {
  /** The book's; null when the playlist has none. */
  id: number | null;
  /** The tracks that are lined up. */
  tracks: Array<{ track_id: number; cues: EbookCue[] }>;
  /** Ids of the tracks that aren't yet, but are going to be. */
  waiting: number[];
}

/** A place in the text: a sentence, and how many characters into it. */
export type EbookPoint = [sentence: number, offset: number];

export type HighlightColor = 'yellow' | 'blue' | 'pink' | 'orange';

/** Something the reader marked in a book. Only they see it. */
export interface EbookAnnotation {
  /** A UUID made by the app, so that saving it twice is harmless. */
  id: string;
  /** A bookmark is a point: `end` is its `start`. */
  kind: 'highlight' | 'bookmark';
  start: EbookPoint;
  /** After the last character. */
  end: EbookPoint;
  color: HighlightColor;
  /** '' when there is none. */
  note: string;
  /** What is highlighted, or how the page with the bookmark begins. */
  text: string;
  created_at_ms: number;
  updated_at_ms: number;
}

/** Where someone is in a book. */
export interface EbookReading {
  document: number;
  sentence: number;
  /** The book was following the audio, so the audio says where they are. */
  following: boolean;
  recorded_at_ms: number;
}

export interface EbookNotes {
  annotations: EbookAnnotation[];
  /** null when it was never opened. */
  reading: EbookReading | null;
}

export interface PlaybackState {
  track: Track | null;
  position: number;
  playlist: PlaylistRef | null;
  shuffle: boolean;
  is_playing: boolean;
  device_id: string;
  device_name: string;
  recorded_at_ms: number;
}

export interface DeviceEntry {
  device_id: string;
  name: string;
}

export type DeviceAction = 'play' | 'pause' | 'next' | 'prev' | 'seek' | 'skip' | 'rate' | 'shuffle' | 'repeat' | 'load' | 'enqueue';

/** What another of the user's devices says to do. */
export interface DeviceCommand {
  id: number;
  action: DeviceAction;
  value: number | null;
  /** With 'load' and 'enqueue'; a track the user can no longer reach is missing. */
  track?: Track;
  playlist?: PlaylistRef | null;
  shuffle?: boolean;
  play?: boolean;
  up_next?: Track[];
}

/** A command as sent. */
export interface DeviceOrder {
  action: DeviceAction;
  value?: number;
  track_id?: number;
  playlist_id?: number | null;
  shuffle?: boolean;
  play?: boolean;
  up_next_ids?: number[];
}

export interface Bookmark {
  id: number;
  name: string;
  track: { id: number; name: string } | null;
  position: number;
  playlist: PlaylistRef | null;
  shuffle: boolean;
}

/** A bookmark made in the e-reader (an EbookAnnotation), in GroupedBookmarks. */
export interface PageBookmark {
  id: string;
  start: EbookPoint;
  text: string;
  note: string;
  /** Where it is read; null while its chapter isn't lined up with the book. */
  track: { id: number; name: string } | null;
  position: number | null;
}

export interface BookBookmarks {
  ebook_id: number;
  playlist: PlaylistRef;
  /** In the order of the book. */
  bookmarks: Array<(Bookmark & { kind: 'audio' }) | (PageBookmark & { kind: 'book' })>;
}

export interface GroupedBookmarks {
  /** Those that are in no book. */
  bookmarks: Bookmark[];
  /** The books with bookmarks. */
  books: BookBookmarks[];
}

export interface Paginated<T> {
  results: T[];
  count: number;
  page: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
}

export interface StorageInfo {
  usage: number;
  limit: number;
  percentage: number;
}

export interface User {
  id: number;
  username: string;
  /** Profile picture; missing from a user cached before there were any. */
  avatar_url?: string | null;
  /** Behind their first letter while they have no picture; missing from a user cached before that. */
  avatar_color?: string;
  /** How the app looks for them (lib/look.ts); null until it was first saved. */
  appearance?: Record<string, unknown> | null;
  background_url?: string | null;
  /** Whether friends see what they listen to; missing from a user cached before friends. */
  share_listening?: boolean;
  /** Whether friends see where they are in the audiobooks both can open. */
  share_progress?: boolean;
  /** How they arranged the home page; null until they first do. */
  home_sections?: HomeArrangement | null;
}

export interface HomeArrangement {
  order: string[];
  hidden: string[];
}

/** What others see of a user. */
export interface Person {
  id: number;
  username: string;
  avatar_url: string | null;
  /** Behind their first letter while they have no picture. */
  avatar_color: string;
}

export interface Friend extends Person {
  /** private: they chose not to show it. */
  status: 'listening' | 'idle' | 'private';
  listening: {
    name: string;
    artist: string | null;
    type: TrackType;
    /** The audiobook a chapter is from. */
    book: string | null;
    image_url: string | null;
    /** The playlist it plays in, when the user can open that. */
    playlist_id: number | null;
  } | null;
}

export interface FriendRequest {
  id: number;
  /** The other one: who asked, or who was asked (then without a picture). */
  user: Person;
  created_at: string;
}

export interface FriendsInfo {
  friends: Friend[];
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
}

/** Where a friend is in an audiobook. */
export interface BookPlace extends Person {
  /** private: they chose not to show it. */
  status: 'started' | 'finished' | 'not_started' | 'private';
  /** From 1; only when started. */
  chapter: number | null;
  chapter_count: number;
  /** Where they go on; only when started. */
  track_id: number | null;
  position: number;
  /** Seconds into the whole book. */
  elapsed: number;
  duration: number;
}

export interface BookPlaces {
  /** Whether the user wants to see them; `people` is empty when not. */
  shown: boolean;
  people: BookPlace[];
}

/** A friend, or someone else the admin gave access, in a playlist's sharing. */
export interface SharePerson extends Person {
  is_friend: boolean;
  has_access: boolean;
}

export interface SessionInfo {
  authenticated: boolean;
  user: User | null;
}

export interface LibraryInfo {
  artists: string[];
  playlists: PlaylistRef[];
  storage: StorageInfo;
}

export interface ProfileInfo {
  user: User;
  storage: StorageInfo;
  track_count: number;
  playlist_count: number;
}

export interface TrackOption {
  id: number;
  name: string;
  artist: string | null;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptSearchHit {
  track: Track;
  start_time: number;
  start_time_formatted: string;
  text: string;
  /** Only with in_playlists: the playlist this hit plays (one hit per playlist). */
  playlist?: PlaylistRef;
}

/** Something the user is part-way through, on the home page. */
export interface ContinueItem {
  track: Track;
  /** The playlist to play it in (for an audiobook, the book). */
  playlist: PlaylistRef | null;
  image_url: string | null;
  /** Audiobooks: where `track` is in the book. */
  book: { chapter: number; chapter_count: number; elapsed: number; duration: number } | null;
}

export interface HomeFeed {
  continue_listening: ContinueItem[];
  recent_playlists: PlaylistSummary[];
  new_playlists: PlaylistSummary[];
  audiobooks: PlaylistSummary[];
  new_episodes: Track[];
  recent_songs: Track[];
}

export interface TranscriptListItem {
  track: Track;
  transcript: Transcript;
}

export interface PlaybackResponse {
  state: PlaybackState | null;
  server_time_ms: number;
}

export interface PlaybackUpdate {
  track_id: number;
  position: number;
  playlist_id?: number | null;
  shuffle?: boolean;
  is_playing?: boolean;
  device_id?: string;
  device_name?: string;
  recorded_at?: number;
  /** Only the track's own progress (podcasts and audiobooks), not the shared playback state. */
  podcast_only?: boolean;
  /** With podcast_only: "mark as played/unplayed", which doesn't count as listening to it. */
  mark_only?: boolean;
  /**
   * Heartbeats only: the recorded_at_ms of the stored state the heartbeat
   * read just before reporting (0 when there was none). The server rejects
   * the report (applied_state: false) if another device has written the
   * state since. User-initiated reports leave it out and always take over.
   */
  seen_recorded_at_ms?: number;
}

// --- Shared sessions ---

/** What a host's player reports. */
export interface SharedState {
  track_id: number | null;
  /** What follows by itself. */
  next_track_id: number | null;
  playlist_id: number | null;
  /** The next of the tracks queued by hand, and of the rest of the playlist. */
  up_next_ids: number[];
  rest_ids: number[];
  position: number;
  is_playing: boolean;
  playback_rate: number;
  /** When it was at `position` (epoch ms, server clock). */
  recorded_at: number;
}

export interface SessionMember extends Person {
  status: 'invited' | 'listening' | 'left';
  can_control: boolean;
}

/** What a guest who can control pressed. */
export type SessionAction = 'play' | 'pause' | 'next' | 'prev' | 'seek' | 'skip' | 'rate';
export interface SessionCommand {
  id: number;
  username: string;
  action: SessionAction;
  /** Where to seek, how far to skip (seconds), or the speed. */
  value: number | null;
  /** What played for them. */
  track_id: number | null;
}

/** The user's own open session. */
export interface HostedSession {
  id: number;
  /** The browser tab it runs in. */
  client: string;
  members: SessionMember[];
}

/** A friend's session the user may join, or is in. */
export interface SessionInvitation {
  id: number;
  host: Person;
  is_in: boolean;
  has_joined: boolean;
  invited_at_ms: number;
}

/** What plays in the session the user is in. */
export interface JoinedSession {
  id: number;
  host: Person;
  /** The user may use the host's player. */
  can_control: boolean;
  /** The other guests. */
  listeners: Person[];
  /** `can_open`: they could play it on their own, too. */
  track: (Track & { can_open: boolean }) | null;
  next_track: (Track & { can_open: boolean }) | null;
  /** null unless the user can open it. */
  playlist: PlaylistRef | null;
  /** The book a chapter is from. */
  book: string | null;
  /** Another one when what plays next has changed (SessionQueue). */
  queue_key: string;
  /** Another one with every report of the host's. */
  version?: string;
  position: number;
  is_playing: boolean;
  playback_rate: number;
  recorded_at_ms: number;
  server_time_ms: number;
}

/** What the host's player lists, to look at. */
export type QueuedTrack = Pick<Track, 'id' | 'name' | 'artist' | 'type' | 'duration' | 'icon_url'>;
export interface SessionQueue {
  /** What played then. */
  track_id: number | null;
  up_next: QueuedTrack[];
  rest: QueuedTrack[];
  /** All of the book that plays. */
  chapters: QueuedTrack[] | null;
}

export interface PlaybackUpdateResponse extends PlaybackResponse {
  status: 'success';
  applied_state: boolean;
  applied_podcast: boolean;
}
