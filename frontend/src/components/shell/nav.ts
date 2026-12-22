export interface NavItem {
  to: string;
  label: string;
  /** Font Awesome icon name. */
  icon: string;
  /** Only active on exactly this path. */
  end?: boolean;
}

export const HOME: NavItem = { to: '/', label: 'Home', icon: 'fa-house', end: true };
export const SEARCH: NavItem = { to: '/search/', label: 'Search', icon: 'fa-magnifying-glass' };
export const PLAYLISTS: NavItem = { to: '/playlists/', label: 'Playlists', icon: 'fa-layer-group' };
export const TRACKS: NavItem = { to: '/tracks/', label: 'Tracks', icon: 'fa-music' };
export const DOWNLOADS: NavItem = { to: '/downloads/', label: 'Downloads', icon: 'fa-circle-down' };
export const TRANSCRIPTS: NavItem = { to: '/transcripts/', label: 'Transcripts', icon: 'fa-align-left' };
