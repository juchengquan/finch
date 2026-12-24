// The version of the API, so that a page and a server from different builds notice.
// A page can stay open for days (finch on an iPhone's home screen) while the server is
// updated under it.
//
// - Every request of the screens names the version they were built with (lib/api-client.ts).
// - Every answer names the server's: errors and downloads too
//   (backend/server/router.ts).
// - A write that names another version is refused before its body is read
//   (backend/api-guard.ts). The screens then offer to load the new page
//   (components/update-notice.tsx).
// - Reads go on, whatever they name.
// - A request that names none is taken as it is: a script, a link the browser opens by
//   itself (attachmentUrl), and a page from before there was a version.
//
// The header, the code and the status below never change: an older page has to understand
// the refusal of any later server.

/**
 * It goes up when a page from before the change could **save something wrong** through the
 * server after it: an action's argument that means something else now, a field that a save
 * has to send or it is lost, a request that was moved or taken away.
 *
 * It stays for what an older page only misses: a new route or action, one more field in an
 * answer, an argument that may be left out. Raising it asks everyone with finch open to
 * reload.
 */
export const API_VERSION = 1;

export const API_VERSION_HEADER = 'x-finch-api';

/** The refusal of a write from another version, always with this status. */
export const API_VERSION_ERROR = 'error.apiVersion';
export const API_VERSION_STATUS = 409;
