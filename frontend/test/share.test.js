import { describe, it, expect, afterEach } from 'vitest';
import { shareUrl } from '../src/lib/share.js';

describe('shareUrl', () => {
  afterEach(() => document.getElementById('title-pages')?.remove());

  it('shares a title that has a page built ahead of time as that page, the rest through the preview pages', () => {
    document.head.insertAdjacentHTML('beforeend', '<script type="application/json" id="title-pages">[16498,5114]</script>');
    expect(shareUrl('anime', 16498)).toBe(`${window.location.origin}/anime/16498`);
    expect(shareUrl('anime', '5114')).toBe(`${window.location.origin}/anime/5114`);
    expect(shareUrl('anime', 1)).toMatch(/\/api\/share\/anime\/1$/);
    expect(shareUrl('manga', 16498)).toMatch(/\/api\/share\/manga\/16498$/);
    expect(shareUrl('anime', 16498, { quote: 'x' })).toMatch(/\/api\/share\/anime\/16498\?quote=x$/);
  });

  it('uses the preview pages when the build made no title pages', () => {
    expect(shareUrl('anime', 16498)).toMatch(/\/api\/share\/anime\/16498$/);
  });
});
