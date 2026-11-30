/**
 * Host half of the live-wallpaper bundle.
 *
 * The wallpaper is a purely page-local decoration: the media stays in the
 * browser's own storage (IndexedDB) and every preference lives in
 * `localStorage`, so this half carries no state and only exists so the bundle
 * patch can mount a plugin row.
 */

/** @returns {void} */
export function apply() {}
