import { html, render, useEffect, useRef, useState } from '/assets/ui.js';
import { nameNobody, onOtherAccount, showAccountOf, t } from '/account/dom.js';
import { PairWithCode, codeIn, isWhole, whoIsHere } from '/account/join.js';
import { Livery } from '/account/livery.js';

const given = codeIn(new URLSearchParams(location.search).get('code'));
const code = isWhole(given) ? given : '';

let here;
let asking = null;
async function findOut() {
  const who = await whoIsHere();
  if (who) showAccountOf(who);
  else nameNobody();
  return (here = who);
}
const identify = async () => (here === undefined ? (asking ??= findOut().finally(() => (asking = null))) : here);
identify().catch(() => {});
onOtherAccount.run = () => location.reload();

const pairer = (onBack, typed) =>
  html`<${PairWithCode} code=${typed} identify=${identify} hasTimetable=${() => Boolean(here) && here.onboarding !== 'full'} onBack=${onBack} />`;

const Code = () =>
  html`<p class="flaps" role="img" aria-label=${`${code.slice(0, 3)} ${code.slice(3)}`}>${[...code].map((c, i) => html`<span class="flap" key=${i}>${c}</span>`)}</p>`;

function PairCard() {
  const [isHere, setHere] = useState(false);
  const button = useRef(null);
  const wasHere = useRef(false);
  useEffect(() => {
    document.getElementById('type-code').textContent =
      code && !isHere ? t('Type the code above') : t('Type the code from your other device');
    if (wasHere.current && !isHere) button.current?.focus();
    wasHere.current = isHere;
  }, [isHere]);
  if (!code) return pairer(null, '');
  if (isHere) return pairer(() => setHere(false), code);
  return html`
    <h1>${t('Add this device')}</h1>
    <p class="sub">${t('Type this code in the terminus app, or use this browser instead.')}</p>
    <${Code} />
    <p class="expires">${t('This code works once, for 10 minutes.')}</p>
    <button type="button" class="btn accent wide" ref=${button} onClick=${() => setHere(true)}>${t('Pair this browser')}</button>
    <p class="careful">${t('Only use a code you made yourself. Someone else’s would put this device on their timetable.')}</p>
  `;
}

render(html`<${Livery} />`, document.getElementById('livery'));
render(html`<${PairCard} />`, document.getElementById('pair'));
