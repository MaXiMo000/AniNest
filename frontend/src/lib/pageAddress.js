// Pages the build writes ahead of time (scripts/prebuild.mjs lists their
// paths in index.html). The host serves such a page only at its path with a
// trailing slash: without one, its rewrite to the app answers first. So that
// is the address used for it everywhere: canonical link, sitemap, share links
// and the address bar.

export const prebuiltAddress = (path) => `${path}/`;

export function isPrebuilt(path) {
  const list = document.getElementById('prebuilt-pages');
  return Boolean(list) && JSON.parse(list.textContent).includes(path);
}

// A page's own address: /anime/1/ if the build wrote it ahead of time, else /anime/1.
export const addressOf = (path) => (isPrebuilt(path) ? prebuiltAddress(path) : path);
