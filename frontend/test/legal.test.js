import { describe, it, expect } from 'vitest';
import { renderPrivacy, renderTerms } from '../src/pages/legal.js';

const page = (render) => { const root = document.createElement('div'); render(root); return root; };
const hrefs = (root) => [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'));

describe('privacy policy and terms', () => {
  it('the privacy policy names the YouTube API use and links Google’s privacy policy', () => {
    const root = page(renderPrivacy);
    expect(document.title).toBe('Privacy Policy — AniNest');
    expect(root.textContent).toMatch(/uses YouTube API Services/);
    expect(hrefs(root)).toContain('https://policies.google.com/privacy');
    for (const cookie of ['aninest_sid', 'aninest_csrf', 'aninest_device']) expect(root.textContent).toContain(cookie);
  });

  it('the terms bind video watching to YouTube’s terms and link the privacy policy', () => {
    const root = page(renderTerms);
    expect(document.title).toBe('Terms of Use — AniNest');
    expect(hrefs(root)).toEqual(expect.arrayContaining(['https://www.youtube.com/t/terms', '#/privacy']));
  });

  it('every outside link opens safely in a new tab', () => {
    for (const root of [page(renderPrivacy), page(renderTerms)]) {
      for (const a of root.querySelectorAll('a[href^="http"]')) {
        expect(a.getAttribute('target')).toBe('_blank');
        expect(a.getAttribute('rel')).toBe('noopener');
      }
    }
  });
});
