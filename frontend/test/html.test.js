import { describe, it, expect } from 'vitest';
import { html, raw, escapeHtml } from '../src/lib/html.js';
import { createReviewsUi } from '../src/lib/reviewsUi.js';
import { listCardHTML } from '../src/pages/lists.js';

const HOSTILE = '"><img src=x onerror="alert(1)">\'<script>alert(2)</script>';

function render(markup) {
  const el = document.createElement('div');
  el.innerHTML = markup;
  return el;
}

describe('html templates', () => {
  it('escapes interpolated text and quoted attribute values', () => {
    const el = render(html`<p title="${HOSTILE}">${HOSTILE}</p>`);
    expect(el.querySelector('img, script')).toBeNull();
    expect(el.querySelector('p').textContent).toBe(HOSTILE);
    expect(el.querySelector('p').getAttribute('title')).toBe(HOSTILE);
  });

  it('keeps nested templates and arrays of them as markup, and escapes plain strings in arrays', () => {
    const items = ['<b>a</b>', 'b'];
    const el = render(html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul><p>${items}</p>`);
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(el.querySelector('li').textContent).toBe('<b>a</b>');
    expect(el.querySelector('p b')).toBeNull();
  });

  it('passes raw() markup through and leaves out null, undefined and false, but not 0', () => {
    expect(String(html`${raw('<em>x</em>')}|${null}|${undefined}|${false}|${0}`)).toBe('<em>x</em>||||0');
  });

  it('works anywhere a string does', () => {
    const part = html`<i>${'&'}</i>`;
    expect(`${part}`).toBe('<i>&amp;</i>');
    expect([part, part].join('')).toBe('<i>&amp;</i><i>&amp;</i>');
    expect(escapeHtml(`<'&">`)).toBe('&lt;&#39;&amp;&quot;&gt;');
  });
});

describe('user-written text stays text', () => {
  it('in community reviews (username and body)', () => {
    const ui = createReviewsUi({ list: async () => ({}) });
    const el = render(ui.sectionHTML({
      reviews: [{ id: 3, rating: 7, username: HOSTILE, body: HOSTILE, updated_at: '2026-12-01T10:00:00Z' }],
      average: 7,
      count: 1,
      myReview: null,
    }));
    expect(el.querySelector('img, script')).toBeNull();
    expect(el.querySelector('.review-head strong').textContent).toBe(HOSTILE);
    expect(el.querySelector('.review-body').textContent).toBe(HOSTILE);
  });

  it('in custom list cards', () => {
    const el = render(listCardHTML({ id: 9, name: HOSTILE, count: 2, covers: [`x" onerror="alert(3)`] }));
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('img').getAttribute('onerror')).toBeNull();
    expect(el.querySelector('strong').textContent).toBe(HOSTILE);
  });
});
