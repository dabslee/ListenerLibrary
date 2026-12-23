// Where to go after logging in (?next=). Django's @login_required views send
// anonymous users to /login/?next=<path>, so `next` can be an SPA route or a
// URL only Django serves (a file download, a transcript export, the auth
// pages, the admin). The latter needs a real page load: a client-side
// navigation would end on the SPA's 404 page.

/**
 * Paths Django answers itself rather than with the SPA's index.html: the
 * same exclusions as the SPA catch-all in listener_library/urls.py (API,
 * admin, static/media, accounts pages, file endpoints, file-like paths).
 */
const SERVER_PATH_RE =
  /^\/(api|admin|static|media|accounts)(\/|$)|^\/track\/\d+\/(stream|download|transcript\/export)\/?$|^\/ebook\/\d+\/download\/?$|\.[A-Za-z0-9]+\/?$/;

export type NextTarget =
  /** An SPA route: navigate client-side to `path` (path + search + hash). */
  | { kind: 'spa'; path: string }
  /** A Django-served URL: load it with a full page navigation (same-origin absolute `href`). */
  | { kind: 'server'; href: string };

const HOME: NextTarget = { kind: 'spa', path: '/' };

/**
 * Resolve ?next= to a same-origin target, or home. Only plain same-site paths
 * are followed: never absolute or protocol-relative URLs, and never anything
 * the URL parser would read differently from how it looks ("/\\host" and
 * "/\t/host" both resolve to another origin), so a crafted login link can't
 * redirect off-site or make history.replaceState throw.
 */
export function resolveNext(next: string | null | undefined, origin: string): NextTarget {
  if (!next || !next.startsWith('/') || next.startsWith('//')) return HOME;
  // Backslashes and control characters (tab, newline, ...) are what let a
  // path-looking value escape the origin; a real path never contains them.
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return HOME;
  let url: URL;
  try {
    url = new URL(next, origin);
  } catch {
    return HOME;
  }
  if (url.origin !== new URL(origin).origin) return HOME;
  // "/.//host" normalizes to the pathname "//host"; keep it on this site.
  if (url.pathname.startsWith('//')) return HOME;
  if (SERVER_PATH_RE.test(url.pathname)) return { kind: 'server', href: url.href };
  return { kind: 'spa', path: url.pathname + url.search + url.hash };
}
