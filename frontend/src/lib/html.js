// Auto-escaping HTML templates. html`<p>${name}</p>` escapes every value it
// interpolates, so text from users (or from third-party APIs) can't turn into
// markup by accident. Nested html`` results, and arrays of them, pass through
// as markup; raw() marks markup that other code built as trusted. Escaping
// covers element text and quoted attribute values; a value used as a link
// still needs its scheme checked before it goes into href.

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

class SafeHtml {
  constructor(markup) { this.markup = markup; }

  toString() { return this.markup; }
}

export const raw = (markup) => new SafeHtml(String(markup ?? ''));

function render(value) {
  if (value == null || value === false) return '';
  if (value instanceof SafeHtml) return value.markup;
  if (Array.isArray(value)) return value.map(render).join('');
  return escapeHtml(value);
}

export function html(strings, ...values) {
  return new SafeHtml(strings.reduce((out, part, i) => out + render(values[i - 1]) + part));
}
