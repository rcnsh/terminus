import { html, render } from '/assets/ui.js';
import { t } from '/account/dom.js';
import { Livery } from '/account/livery.js';

const code = (new URLSearchParams(location.search).get('code') || '')
  .replace(/[^A-Za-z0-9]/g, '')
  .toUpperCase()
  .slice(0, 6);
const Code = () =>
  html`<span class="flaps" role="img" aria-label=${`${code.slice(0, 3)} ${code.slice(3)}`}>${[...code].map((c, i) => html`<span class="flap" key=${i}>${c}</span>`)}</span>`;

if (code.length === 6) {
  document.getElementById('no-code').hidden = true;
  document.getElementById('with-code').hidden = false;
  document.getElementById('type-code').textContent = t('Type the code above');
  render(html`<${Code} />`, document.getElementById('code'));
}
render(html`<${Livery} />`, document.getElementById('livery'));
