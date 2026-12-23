// Vite plugin: what the build writes ahead of time, from one AniList request
// (anilist-build.mjs). index.html gets the home page's saved copy and the
// paths of the pages built ahead of time (read by src/lib/pageAddress.js);
// those pages, each a folder's index.html, and sitemap.xml join the output.
// If AniList can't be reached, the build goes on without the copy and the
// title pages.

import { fetchBuildData } from './anilist-build.mjs';
import { buildCopy } from './home-snapshot.mjs';
import { FEATURE_PAGES, featurePage, siteOrigin, titlePages, titlesOf } from './prebuilt-pages.mjs';
import { sitemap } from './sitemap.mjs';
import { prebuiltAddress } from '../src/lib/pageAddress.js';

// A JSON data block: never run, so the CSP allows it, and its text can't end the tag.
export const jsonScript = (id, value) => `<script type="application/json" id="${id}">${JSON.stringify(value).replace(/</g, '\\u003c')}</script>`;

export function prebuild() {
  let data = null;
  let titles = [];
  return {
    name: 'aninest-prebuild',
    apply: 'build',
    // After Vite's own HTML plugin, so the finished index.html is in the bundle.
    enforce: 'post',
    async buildStart() {
      try {
        data = await fetchBuildData();
        titles = titlesOf(data);
      } catch (err) {
        console.warn(`AniList unavailable (${err.message}): building without the home copy and title pages`);
      }
    },
    // In index.html before the PWA plugin fingerprints it, so installed apps pick up each new copy.
    transformIndexHtml(html) {
      const paths = [...FEATURE_PAGES.map((p) => p.path), ...titles.map((t) => t.path)];
      const blocks = [...(data ? [jsonScript('home-snapshot', buildCopy(data))] : []), jsonScript('prebuilt-pages', paths)];
      return html.replace('</head>', () => `  ${blocks.join('\n  ')}\n</head>`);
    },
    generateBundle(_options, bundle) {
      const shell = String(bundle['index.html']?.source ?? '');
      const pages = [...FEATURE_PAGES.map((p) => featurePage(shell, p)), ...titlePages(shell, titles)];
      // Where the host looks for a page's address: /anime/1/ -> anime/1/index.html.
      for (const { path, html } of pages) this.emitFile({ type: 'asset', fileName: `${prebuiltAddress(path).slice(1)}index.html`, source: html });
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemap(siteOrigin(shell), pages.map((p) => p.path)) });
      console.log(`prebuilt: home copy ${data ? 'saved' : 'skipped'}, ${titles.length} title pages, ${FEATURE_PAGES.length} feature pages`);
    },
  };
}
