// The browser tab's title: what is playing, or else the page's name.

const APP = 'ListenerLibrary';
let page = '';
let playing: string | null = null;

function show(): void {
  document.title = playing ?? (page && page !== APP ? `${page} · ${APP}` : APP);
}

export function setPageTitle(name: string): void {
  page = name;
  show();
}

/** `title` while something plays, null when it stops. */
export function setPlayingTitle(title: string | null): void {
  if (title === playing) return;
  playing = title;
  show();
}
