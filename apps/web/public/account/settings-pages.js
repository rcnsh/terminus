import {
  Icon,
  Rich,
  focusSoon,
  html,
  noteRow,
  reducedMotion,
  store,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useStore,
} from '../assets/ui.js';
import { accountNow, isAccountNow } from './active-account.js';
import { api, clockIn, endHere, forgetAccountHere, holdAccount, isComposing, locale, locationError, serverNow, t, unpair } from './dom.js';
import { CONTACT_MAX, contactIn } from './preview.js';
import {
  campus,
  edit,
  homeWithStop,
  importTimetable,
  lastImport,
  pendingText,
  pendingVenues,
  lists,
  notSavedText,
  profile,
  ResidenceOptions,
  residenceFor,
  limit,
  placeMax,
  residencesByName,
  saveNow,
  stopName,
  stopsByName,
  stopsNear,
  restorePlace,
  toast,
  withPlace,
  withoutPlace,
} from './profile.js';
import { SearchBox } from './search-box.js';
import { Band } from './sky.js';
import { pickedStop, plain, rank, stopIndex } from './search.js';

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => t(d));
const FULL_DAYS = [t('Sunday'), t('Monday'), t('Tuesday'), t('Wednesday'), t('Thursday'), t('Friday'), t('Saturday')];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

export const deviceCount = store(null);
export const importOffer = store(null);

export const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const clockMin = (min) => clockIn(new Date(Date.UTC(2000, 0, 1, Math.floor(min / 60), min % 60)), 'UTC');
export function clockSpan(from, to) {
  const a = clockMin(from);
  const b = clockMin(to);
  const suffix = (x) => x.match(/\s?[^\d\s:]+$/)?.[0] ?? '';
  return suffix(a) && suffix(a) === suffix(b) ? `${a.slice(0, -suffix(a).length)}–${b}` : `${a}–${b}`;
}
export const toMin = (v) => (v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null);
const LAST_MIN = 1439;
export const suggestedEnd = (start) => (start === null || start >= LAST_MIN ? null : Math.min(start + 60, LAST_MIN));
const shortDate = (ms) => new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });

export function Page({ id, title, children, nodes, onBack, shown, leaving, sky = false }) {
  const head = html`
    <header class="page-head">
      <button type="button" class="page-back" aria-label=${t('Back')} onClick=${onBack}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
      </button>
      <h2 id=${`page-${id}`} tabindex="-1">${title}</h2>
    </header>
  `;
  return html`
    <section
      class=${leaving ? `settings-page leaving${leaving.forward ? '' : ' back'}` : 'settings-page'}
      style=${leaving ? { top: `${leaving.shift}px` } : undefined}
      data-page=${id}
      aria-labelledby=${`page-${id}`}
      hidden=${!shown && !leaving}
      ref=${(n) => (nodes[id] = n)}
    >
      ${sky ? html`<${Band}>${head}<//>` : head}
      ${children}
    </section>
  `;
}

export function StopSelect({ value, onChange, blank, ...props }) {
  const c = useStore(campus);
  const stops = useMemo(() => stopsByName(c), [c]);
  const place = value && !stops.some((s) => s.code === value) ? c?.destinations?.find((d) => d.code === value) : null;
  return html`
    <select ...${props} value=${value ?? ''} onChange=${(e) => onChange(e.currentTarget.value, e)}>
      ${blank != null && html`<option value="">${blank}</option>`}
      ${place && html`<option value=${place.code}>${place.label}</option>`}
      ${stops.map((s) => html`<option value=${s.code} key=${s.code}>${s.name}</option>`)}
    </select>
  `;
}

export function placeNamed(dests, name) {
  const typed = name.trim().toLowerCase();
  const having = (names) => dests.filter((d) => names(d)?.some((n) => n.toLowerCase() === typed));
  const [first, ...others] = having((d) => d.aliases);
  return having((d) => [d.code, d.label])[0] ?? having((d) => d.codes)[0] ?? (others.length ? undefined : first);
}

function resolveWhere(picked, text) {
  if (picked) return picked;
  const c = campus.get();
  const hit = placeNamed(c?.destinations ?? [], text);
  if (hit) return pickedStop(hit);
  const code = text.trim().toUpperCase();
  return c?.stops.some((s) => s.code === code) ? code : null;
}

function refuse(input, message) {
  input.setCustomValidity(message);
  input.reportValidity();
}

function showAboveBar(first, last) {
  const bar = document.querySelector('.peek, .tabbar')?.getBoundingClientRect().top;
  const edge = bar > 0 ? bar : window.innerHeight;
  const { top } = first.getBoundingClientRect();
  const { bottom } = last.getBoundingClientRect();
  if (top <= -1 || bottom >= edge + 1) window.scrollBy(0, Math.max((top + bottom - edge) / 2, bottom - edge));
}

function Field({ id, label, sub, children }) {
  return html`
    <div class="field">
      <label for=${id}>${label}${sub && html`<span class="field-sub">${sub}</span>`}</label>
      <div class="field-control">${children}</div>
    </div>
  `;
}

function Switch({ id, label, sub, checked, onChange }) {
  return html`
    <${Field} id=${id} label=${label} sub=${sub}>
      <input id=${id} class="switch" type="checkbox" role="switch" checked=${checked} onChange=${(e) => onChange(e.currentTarget.checked)} />
    <//>
  `;
}

const hasSpareBracket = (link) => link.endsWith(')') && link.split(')').length > link.split('(').length;

export function nusmodsLink(text) {
  let link = /https?:\/\/(?:www\.)?nusmods\.com\/[^\s<>"'`\]]+/i.exec(text)?.[0] ?? null;
  while (link && (/[.,;:!?*_]$/.test(link) || hasSpareBracket(link))) link = link.slice(0, -1);
  return link;
}

const canPaste = () => Boolean(navigator.clipboard?.readText);

export function LinkField({ id, value, box, canImport, isImporting, onText, onLink, onImport, onSay, inSetup = false }) {
  const paste = async () => {
    try {
      const link = nusmodsLink(await navigator.clipboard.readText());
      if (link) {
        box.current?.parentNode.focus();
        return onLink(link);
      }
      onSay(t('Copy the link in NUSMods first.'));
    } catch {
      onSay(t("Couldn't paste. Press and hold the box to paste the link."));
    }
    box.current?.focus();
  };
  return html`
    <div class="link-field" role="group" aria-label=${t('NUSMods share link')} tabindex="-1">
      <label for=${id}>${t('NUSMods share link')}</label>
      <input
        id=${id}
        ref=${box}
        type="url"
        autocomplete="off"
        placeholder="https://nusmods.com/timetable/…"
        value=${value}
        readonly=${isImporting}
        onInput=${(e) => onText(e.currentTarget.value)}
        onKeyDown=${(e) => e.key === 'Enter' && !isComposing(e) && canImport && !isImporting && onImport()}
        onPaste=${(e) => {
          const link = nusmodsLink(e.clipboardData?.getData('text') ?? '');
          if (!link || isImporting) return;
          e.preventDefault();
          onLink(link);
        }}
      />
      ${
        canImport || isImporting
          ? !inSetup &&
            html`<button type="button" class="btn small" key="import" aria-disabled=${isImporting ? 'true' : undefined} onClick=${(e) => e.detail < 2 && onImport()}>${isImporting ? t('Importing…') : t('Import')}</button>`
          : canPaste() && html`<button type="button" class="btn small" key="paste" onClick=${paste}>${t('Paste')}</button>`
      }
    </div>
  `;
}

export const HowToCopy = () => html`
  <p class="hint how-to-copy">${t('In NUSMods: Timetable, then Share/Sync, then Copy link.')}</p>
  <div class="open-nusmods"><a class="btn small ghost" href="https://nusmods.com/timetable" target="_blank" rel="noopener">${t('Open NUSMods')}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9" /></svg></a></div>
`;

function Group({ title, hint, id, children }) {
  return html`
    <section class="trips-group">
      <h3 class="eyebrow" id=${id} tabindex="-1">${title}</h3>
      <div class="card settings-list">${children}</div>
      ${hint && html`<p class="hint group-hint">${hint}</p>`}
    </section>
  `;
}

export function Pills({ name, value, options, onChange, labelledBy }) {
  return html`
    <div class="segmented full" role="radiogroup" aria-labelledby=${labelledBy}>
      ${options.map(
        ([v, label, lang, spoken]) => html`<label key=${v}>
          <input type="radio" name=${name} value=${v} checked=${value === v} aria-label=${spoken} onChange=${() => onChange(v)} />
          <span lang=${lang}>${label}</span>
        </label>`,
      )}
    </div>
  `;
}

function Stepper({ label, value, text, min, max, step, less, more, onChange }) {
  return html`
    <span class="stepper" role="group" aria-label=${label}>
      <button type="button" aria-label=${less} disabled=${value <= min} onClick=${() => onChange(value - step)}>−</button>
      <output aria-live="polite">${text}</output>
      <button type="button" aria-label=${more} disabled=${value >= max} onClick=${() => onChange(value + step)}>+</button>
    </span>
  `;
}

const PACES = () => [
  { value: 'slow', label: t('Slow'), hint: t('400 m in about 6 min') },
  { value: 'normal', label: t('Normal'), hint: t('400 m in about 5 min') },
  { value: 'fast', label: t('Fast'), hint: t('400 m in about 4 min') },
];

let lookups = 0;
export const dropLookup = () => void lookups++;
profile.subscribe((p) => p || dropLookup());

const MAX_ERROR_M = 200;

export function locateStop(say, pick) {
  const setMsg = (text, isStuck = false) => say({ text, isStuck });
  if (!navigator.geolocation) return setMsg(t('This browser cannot share its location.'), true);
  const lookup = ++lookups;
  setMsg(t('Finding the nearest stop…'));
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      if (lookup !== lookups) return;
      if (!(coords.accuracy <= MAX_ERROR_M)) return setMsg(t('Your location is too rough to tell which stop is nearest.'), true);
      const near = stopsNear(coords.latitude, coords.longitude)[0];
      if (!near) return setMsg('');
      pick(near.s.code);
      setMsg(t('Picked {0}. Change it if you use a different stop.', stopName(near.s.code)));
    },
    (err) => lookup === lookups && setMsg(locationError(err), true),
    { enableHighAccuracy: true, timeout: 10_000 },
  );
}

export const QUIET = { text: '', isStuck: false };

export const NearestStop = ({ said, locate, openSearch }) => html`
  <button type="button" class="link-btn locate" onClick=${locate}>${t('Pick the stop nearest me')}</button>
  <span class="hint" role="status">${said.text}</span>
  ${said.isStuck && html`<button type="button" class="link-btn" onClick=${() => openSearch.current()}>${t('Search for your stop')}</button>`}
`;

export function Trips() {
  const p = useStore(profile);
  const c = useStore(campus);
  const now = p.home?.stops ?? [];
  const residences = useMemo(() => residencesByName(c), [c]);
  const residence = residenceFor(p.home);
  const [offCampus, setOffCampus] = useState(false);
  useEffect(() => setOffCampus(false), [now.join()]);
  const [said, setSaid] = useState(QUIET);
  const openSearch = useRef(null);
  const picking = offCampus || !residence;

  const pickStop = (code) => edit((x) => (x.home = homeWithStop(x.home, code)));
  const endLookup = () => {
    dropLookup();
    setSaid(QUIET);
  };
  const pickByHand = (code) => {
    endLookup();
    pickStop(code);
  };

  const locate = () => locateStop(setSaid, pickStop);

  const dayTime = (field) => (e) => {
    const v = toMin(e.currentTarget.value);
    if (v == null) return;
    const next = { ...p, [field]: v };
    if (next.dayStartMin >= next.dayEndMin) {
      toast(t('The start time must be before the end time'), { error: true });
      e.currentTarget.value = hhmm(p[field]);
      return;
    }
    edit((x) => (x[field] = v), { run: true });
  };

  const pace = PACES().find((x) => x.value === (p.walkPace ?? 'normal')) ?? PACES()[1];
  const walk = p.homeWalkMin ?? 5;

  return html`
    <div class="trips">
      <${Group} title=${t('Where you live')}>
        <${Field} id="residence" label=${t('Residence')} sub=${picking ? '' : t('Your stops: {0}.', now.map(stopName).join(', '))}>
          <span class="residence-pick"><span aria-hidden="true">${picking ? t('Off campus') : residence.name}</span><select
            id="residence"
            value=${picking ? '' : residence.code}
            onChange=${(e) => {
              endLookup();
              const r = residences.find((x) => x.code === e.currentTarget.value);
              setOffCampus(!r);
              if (!r) return;
              edit((x) => {
                x.home = { stops: [...r.stops], residence: r.code };
                x.homeWalkMin = r.walkMin;
              });
            }}
          >
            <option value="">${t('Off campus')}</option>
            <${ResidenceOptions} residences=${residences} />
          </select></span>
        <//>
        ${
          picking
            ? html`
              <${Field} id="home-1" label=${t('Your stop')}>
                <${HomeStopField} id="home-1" label=${t('Your stop')} value=${now[0]} onPick=${pickByHand} opener=${openSearch} />
              <//>
              <div class="field field-note">
                <${NearestStop} said=${said} locate=${locate} openSearch=${openSearch} />
              </div>
            `
            : null
        }
        <div class="field">
          <span class="field-label">${t('Walk to your stop')}</span>
          <${Stepper}
            label=${t('Walk to your stop')}
            value=${walk}
            text=${t('{0} min', walk)}
            min=${0}
            max=${30}
            step=${1}
            less=${t('One minute less')}
            more=${t('One minute more')}
            onChange=${(v) => edit((x) => (x.homeWalkMin = v), { run: true })}
          />
        </div>
      <//>

      <${Group} title=${t('Your day')} hint=${t("Outside these hours, you see your next class, or the way home if you're still on campus.")}>
        <${Field} id="day-start" label=${t('Show buses between')}>
          <span class="unit">
            <input id="day-start" type="time" value=${hhmm(p.dayStartMin ?? 360)} onChange=${dayTime('dayStartMin')} />
            <label class="unit-and" for="day-end">${t('and')}<span class="sr-only"> (${t('Day ends')})</span></label>
            <input id="day-end" type="time" value=${hhmm(p.dayEndMin ?? 1080)} onChange=${dayTime('dayEndMin')} />
          </span>
        <//>
      <//>

      <${Group} title=${t('Walking')}>
        <div class="field stack">
          <span class="field-label" id="pace-label">${t('Walking pace')}<span class="field-sub">${pace.hint}</span></span>
          <${Pills} name="pace" value=${pace.value} options=${PACES().map((x) => [x.value, x.label])} onChange=${(v) => edit((y) => (y.walkPace = v))} labelledBy="pace-label" />
        </div>
        <${Switch} id="prefer-bus" label=${t('Prefer the bus')} sub=${t('Wait a few minutes more for a bus rather than walk.')} checked=${p.preferBus !== false} onChange=${(on) => edit((x) => (x.preferBus = on))} />
        <${Switch} id="public-buses" label=${t('Public buses')} sub=${t('Fares apply. Suggested only when clearly faster.')} checked=${p.publicBuses === true} onChange=${(on) => edit((x) => (x.publicBuses = on))} />
      <//>
    </div>
  `;
}

const isSlot = (a, b) => a.day === b.day && a.arriveByMin === b.arriveByMin && a.label === b.label;
const isSameBut = (a, b, but = null) =>
  Object.keys({ ...a, ...b }).every(
    (key) => key === but || (but === 'to' && key === 'chosenStop') || JSON.stringify(a[key]) === JSON.stringify(b[key]),
  );
const same = (a, b) => isSameBut(a, b);
const isMovedFrom = (a, b) => isSameBut(a, b, 'to');

export function useTerm(me) {
  const done = useStore(lastImport);
  useLayoutEffect(() => {
    if (done && !done.me) lastImport.set((x) => (x === done ? { ...x, me } : x));
  }, [done, me]);
  const { term, needsReimport } = done && (done.me ?? me) === me ? done : me;
  return { term, needsReimport: Boolean(needsReimport) };
}

export function importedText({ profile: { trips }, term }) {
  if (!trips.length) return t('Timetable saved.');
  return trips.length === 1 ? t('Imported 1 class for {0}.', term) : t('Imported {0} classes for {1}.', trips.length, term);
}

export function importNotes({ dropped, missing = [], online, outsideNetwork = 0 }) {
  const notes = [];
  if (dropped) notes.push(t('Some classes did not fit in your timetable.'));
  if (missing.length)
    notes.push(
      missing.length === 1
        ? t('{0} has no classes that semester.', missing[0])
        : t('{0} have no classes that semester.', missing.join(', ')),
    );
  if (online) notes.push(online === 1 ? t('1 online lesson skipped.') : t('{0} online lessons skipped.', online));
  if (outsideNetwork > 0) notes.push(t('Outside the shuttle network: {0}.', outsideNetwork));
  return notes;
}

export function Timetable({ me, onImported = () => {} }) {
  const p = useStore(profile);
  const offer = useStore(importOffer);
  const { term, needsReimport } = useTerm(me);
  const [share, setShare] = useState(p.share ?? '');
  const [msg, setMsg] = useState(null);
  const [isNew, setIsNew] = useState(false);
  const [isChanging, setIsChanging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const importing = useRef(false);
  const shown = useRef(share);
  shown.current = share;
  const shareBox = useRef(null);
  const status = useRef(null);
  const pending = pendingVenues(p);
  const isSaved = Boolean(p.share || p.trips.length || p.unresolved?.length);

  useEffect(() => {
    if (!offer) return;
    fill(offer);
    setIsChanging(true);
    setMsg({ text: t('Press Import to replace your timetable with this one.') });
    importOffer.set(null);
    requestAnimationFrame(() => shareBox.current?.scrollIntoView({ block: 'center' }));
  }, [offer]);

  const fill = (text) => {
    setShare(text);
    setIsNew(true);
    setMsg(null);
  };
  const toggleChange = () => {
    setShare(p.share ?? '');
    setIsNew(false);
    setMsg(null);
    setIsChanging(!isChanging);
  };
  const take = (link) => {
    fill(link);
    if (!isSaved) return runImport(link);
    setMsg({ text: t('Press Import to replace your timetable with this one.') });
  };
  const runImport = async (link) => {
    if (importing.current || !link) return;
    importing.current = true;
    setIsImporting(true);
    setMsg(null);
    try {
      const r = await importTimetable(link);
      const hadFocus = shareBox.current?.parentNode.contains(document.activeElement);
      setMsg({ text: [importedText(r), ...importNotes(r)].join(' '), isDone: true });
      setIsChanging(false);
      if (shown.current.trim() === link) setIsNew(false);
      if (hadFocus) status.current?.focus();
      onImported();
    } catch (err) {
      setMsg({
        text: err.status === 500 ? t('Something went wrong on our side. Your timetable was not changed.') : err.message,
        isError: true,
      });
    } finally {
      importing.current = false;
      setIsImporting(false);
    }
  };

  const seenKeys = new Map();
  const nth = (list, c, i) => list.slice(0, i).filter((y) => same(y, c)).length;
  const all = [
    ...p.trips.map((c, i) => ({ c, list: 'trips', nth: nth(p.trips, c, i) })),
    ...p.manual.map((c, i) => ({ c, list: 'manual', nth: nth(p.manual, c, i) })),
  ].map((r) => {
    const base = `${r.list}-${r.c.day}-${r.c.arriveByMin}-${r.c.label}`;
    const n = seenKeys.get(base) ?? 0;
    seenKeys.set(base, n + 1);
    return { ...r, key: `${base}-${n}` };
  });
  const usual = (p.usual ?? [])
    .filter((u) => p.places.some((x) => x.key === u.place))
    .map((u) => ({ u, key: `usual-${u.place}-${u.day}-${u.atMin}` }));

  const count = all.length === 0 ? t('No classes yet') : all.length === 1 ? t('1 class') : t('{0} classes', all.length);
  const rows = [...all, ...usual].sort((a, b) => {
    const [x, y] = [a.c ?? a.u, b.c ?? b.u];
    return DAY_ORDER.indexOf(x.day) - DAY_ORDER.indexOf(y.day) || (x.arriveByMin ?? x.atMin) - (y.arriveByMin ?? y.atMin);
  });
  const isOpen = !isSaved || needsReimport || isChanging || isImporting;

  return html`
    <div class="trips">
      ${
        needsReimport &&
        html`<div class="banner">
        <strong>${t('Re-import your timetable.')}</strong>${' '}
        <span>${t("This link is for {0}, which has ended. Copy this semester's link from NUSMods and import it below.", term)}</span>
      </div>`
      }
      <section class="trips-group from-nusmods">
        ${
          isSaved
            ? html`<div class="tt-head"><h3>${term || t('From NUSMods')}</h3>${!needsReimport && !isImporting && html`<button type="button" class="link-btn" onClick=${toggleChange}>${isChanging ? t('Cancel') : t('Change NUSMods link')}</button>`}</div>`
            : html`<h3 class="eyebrow">${t('From NUSMods')}</h3>`
        }
        ${
          isOpen &&
          html`<${LinkField}
          id="share"
          value=${share}
          box=${shareBox}
          canImport=${share.trim() !== '' && (isNew || !canPaste())}
          isImporting=${isImporting}
          onText=${fill}
          onLink=${take}
          onImport=${() => runImport(share.trim())}
          onSay=${(text) => setMsg({ text })}
        />`
        }
        <p class=${msg?.isError ? 'form-error' : msg?.isDone ? 'import-done' : 'hint'} role="status" tabindex="-1" ref=${status}>${msg?.text ?? ''}</p>
        ${isOpen && !msg?.isDone && html`<${HowToCopy} />`}
      </section>
      ${!isImporting && html`<${Unplaced} list=${pending} />`}
      <${Group} id="tt-classes" title=${pending.length ? t('Scheduled') : count}>
        ${
          rows.length > 0 &&
          html`<div class="classes group-body">
          ${rows.map((r) => (r.u ? html`<${UsualRow} key=${r.key} u=${r.u} />` : html`<${ClassRow} key=${r.key} c=${r.c} list=${r.list} nth=${r.nth} />`))}
        </div>`
        }
        <${AddClass} />
      <//>
      ${!isImporting && html`<${Skipped} list=${skippedVenues(p)} />`}
    </div>
  `;
}

export function weeksText(weeks) {
  if (!Array.isArray(weeks) || !weeks.length || weeks.length >= 13) return '';
  const runs = [];
  for (const w of [...weeks].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && w <= last[1] + 1) last[1] = Math.max(last[1], w);
    else runs.push([w, w]);
  }
  const zh = window.i18n?.lang === 'zh';
  return t('wk {0}', runs.map(([a, b]) => (a === b ? String(a) : `${a}–${b}`)).join(zh ? '，' : ', '));
}

export const sayClassChanged = () => toast(t('A class was changed on another device. Check it and try again.'), { error: true });

function changedRows(c, others, now) {
  const left = [...now];
  const rivals = others.filter((o) => {
    const at = left.findIndex((y) => same(y, o));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
  const mine = left.filter((y) => isMovedFrom(y, c));
  const isOnlyMine = mine.length === 1 && !rivals.some((o) => isMovedFrom(mine[0], o));
  const isOnlyOne = left.length === 1 && rivals.length === 0;
  return { left, moved: isOnlyMine ? mine[0] : isOnlyOne ? left[0] : undefined };
}

function editClass({ c, list, nth }, change) {
  const inSlot = (doc) => (doc[list] ?? []).filter((y) => isSlot(y, c));
  const before = inSlot(profile.get());
  const place = before.indexOf(before.filter((y) => same(y, c))[nth]);
  const others = before.filter((_, i) => i !== place);
  let isMissed = false;
  edit(
    (x) => {
      const now = inSlot(x);
      const { left, moved } = changedRows(c, others, now);
      const alike = now.filter((y) => same(y, c));
      isMissed = change(x, alike[nth] ?? (left.length ? alike.at(-1) : undefined), { left, moved });
    },
    { saved: () => isMissed && sayClassChanged() },
  );
}

const setStop = (row, to) =>
  editClass(row, (_, at, { moved }) => {
    const found = at ?? moved;
    if (found) {
      found.to = to;
      if (row.list === 'trips') found.chosenStop = true;
    }
    return !found;
  });

const removeClass = (row) =>
  editClass(row, (x, at, { left }) => {
    if (at) x[row.list] = x[row.list].filter((y) => y !== at);
    return !at && left.length > 0;
  });

function ClassRow({ c, list, nth }) {
  const time = c.endMin ? clockSpan(c.arriveByMin, c.endMin) : clockMin(c.arriveByMin);
  const weeks = weeksText(c.weeks) && ` · ${weeksText(c.weeks)}`;
  return html`
    <details class="cls">
      <summary>
        <span class="what">
          <span class="name" title=${c.label}>${c.label + weeks}</span>
          <span class="where">${`${FULL_DAYS[c.day]} ${time} · ${stopName(c.to)}`}</span>
        </span>
      </summary>
      <div class="cls-edit">
        <${StopSelect}
          value=${c.to}
          aria-label=${t('Stop for {0}', c.label)}
          onChange=${(v) => setStop({ c, list, nth }, v)}
        />
        <button
          type="button"
          class="remove"
          aria-label=${t('Remove {0}', c.label)}
          onClick=${(e) => {
            noteRow(e.currentTarget)(e.currentTarget.closest('.trips-group')?.querySelector('h3'));
            removeClass({ c, list, nth });
          }}
        >${t('Remove')}</button>
      </div>
    </details>
  `;
}

function UsualRow({ u }) {
  const place = profile.get().places.find((x) => x.key === u.place);
  return html`
    <details class="cls">
      <summary>
        <span class="what">
          <span class="name">${place.label}</span>
          <span class="where">${`${FULL_DAYS[u.day]} ${clockMin(u.atMin)} · ${stopName(place.to)}`}</span>
        </span>
      </summary>
      <div class="cls-edit">
        <button
          type="button"
          class="remove"
          aria-label=${t('Remove {0}', `${place.label} ${DAYS[u.day]} ${clockMin(u.atMin)}`)}
          onClick=${(e) => {
            noteRow(e.currentTarget)(e.currentTarget.closest('.trips-group')?.querySelector('h3'));
            edit((x) => (x.usual = (x.usual ?? []).filter((y) => !(y.place === u.place && y.day === u.day && y.atMin === u.atMin))));
          }}
        >${t('Remove')}</button>
      </div>
    </details>
  `;
}

const skippedVenues = (doc) => (doc.unresolved ?? []).filter((u) => u.skipped);
const lessonKey = (u) => JSON.stringify([u.module, u.venue, u.day, u.arriveByMin, u.endMin]);

function editVenue(e, u, listed, change) {
  let missed = false;
  noteRow(e.currentTarget)(() => document.getElementById('tt-classes'));
  edit(
    (doc) => {
      const row = listed(doc).find((v) => lessonKey(u) === lessonKey(v));
      missed = !row;
      if (row) change(row, doc);
    },
    { saved: () => missed && sayClassChanged() },
  );
}

const skipVenue = (e, u) => editVenue(e, u, pendingVenues, (row) => (row.skipped = true));
const restoreVenue = (e, u) => editVenue(e, u, skippedVenues, (row) => delete row.skipped);

const placeIn = (u, to) => (row, doc) => {
  doc.unresolved = doc.unresolved.filter((x) => x !== row);
  doc.trips.push({
    day: u.day,
    arriveByMin: u.arriveByMin,
    ...(u.endMin ? { endMin: u.endMin } : {}),
    ...(row.weeks ? { weeks: row.weeks } : {}),
    to,
    label: `${u.module} @ ${/^E-Hybrid/i.test(u.venue) ? u.venue : u.venue.split('-')[0] || u.venue}`,
    venue: u.venue,
  });
};
const placeVenue = (e, u, to) => editVenue(e, u, pendingVenues, placeIn(u, to));

const findPending = (doc, u) => pendingVenues(doc).find((v) => lessonKey(u) === lessonKey(v));
export const isPending = (u) => Boolean(findPending(profile.get(), u));
const placing = new Set();
const placingKey = (u) => `${accountNow()}:${lessonKey(u)}`;
export const isPlacing = (u) => placing.has(placingKey(u));

export function ChooseStopDialog({ account, lesson, onClose }) {
  const dialog = useRef(null);
  const [to, setTo] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const close = () => dialog.current?.close();
  useLayoutEffect(() => {
    dialog.current.showModal();
    addEventListener('hashchange', close);
    return () => removeEventListener('hashchange', close);
  }, []);
  useLayoutEffect(() => {
    if (error && !dialog.current.contains(document.activeElement)) dialog.current.querySelector('[type="submit"]').focus();
  }, [error]);
  const save = async (e) => {
    e.preventDefault();
    if (!to || isSaving || !isAccountNow(account)) return;
    setIsSaving(true);
    setError('');
    const key = placingKey(lesson);
    placing.add(key);
    let isMissed = false;
    try {
      await saveNow((doc) => {
        const row = findPending(doc, lesson);
        isMissed = !row;
        if (row) placeIn(row, to)(row, doc);
      });
      if (isMissed) sayClassChanged();
      close();
    } catch (err) {
      if (err.isMoved) return;
      if (dialog.current?.open) {
        setError(notSavedText(err));
        setIsSaving(false);
      } else toast(notSavedText(err), { error: true });
    } finally {
      placing.delete(key);
    }
  };
  return html`
    <dialog class="confirm-dialog" ref=${dialog} aria-labelledby="choose-title" aria-describedby="choose-when" onClose=${() => onClose(isSaving)} onClick=${(e) => e.target === e.currentTarget && close()}>
      <form class="confirm-inner" onSubmit=${save}>
        <h2 id="choose-title">${`${lesson.module} @ ${lesson.venue}`}</h2>
        <p id="choose-when">${`${FULL_DAYS[lesson.day]} ${lesson.endMin ? clockSpan(lesson.arriveByMin, lesson.endMin) : clockMin(lesson.arriveByMin)}`}</p>
        <${StopSelect} value=${to} blank=${t('Choose a stop')} aria-label=${t('Stop for {0}', lesson.module)} disabled=${isSaving} onChange=${setTo} />
        ${error && html`<p id="choose-error" class="form-error" role="alert">${error}</p>`}
        <div class="confirm-actions">
          <button type="button" class="btn ghost" onClick=${close}>${isSaving ? t('Close') : t('Cancel')}</button>
          <button type="submit" class="btn accent" aria-describedby=${error ? 'choose-error' : undefined} disabled=${!to || isSaving}>${isSaving ? t('Saving…') : t('Done')}</button>
        </div>
      </form>
    </dialog>
  `;
}

function VenueName({ u }) {
  return html`<span class="what"><strong>${`${u.module} @ ${u.venue}`}</strong><span>${`${DAYS[u.day]} ${clockMin(u.arriveByMin)}${u.offCampus ? t(' (off campus)') : ''}`}</span></span>`;
}

function Unplaced({ list }) {
  if (!list.length) return null;
  return html`
    <details class="venues unplaced">
      <summary>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5-8 12-8 12s-8-7-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>
        <h3>${pendingText(list.length)}</h3>
      </summary>
      <ul>
        ${list.map(
          (u) => html`<li key=${lessonKey(u)}>
            <${VenueName} u=${u} />
            <button type="button" class="link-btn" aria-label=${t('Skip {0}', u.module)} onClick=${(e) => skipVenue(e, u)}>${t('Skip')}</button>
            <${StopSelect}
              value=""
              blank=${t('Choose a stop')}
              aria-label=${t('Stop for {0}', u.module)}
              onChange=${(v, e) => v && placeVenue(e, u, v)}
            />
          </li>`,
        )}
      </ul>
    </details>
  `;
}

function Skipped({ list }) {
  if (!list.length) return null;
  return html`
    <details class="venues skipped">
      <summary><h3>${t('Skipped classes')}</h3></summary>
      <ul>
        ${list.map(
          (u) => html`<li key=${lessonKey(u)}>
            <${VenueName} u=${u} />
            <button type="button" class="link-btn" aria-label=${t('Restore {0}', u.module)} onClick=${(e) => restoreVenue(e, u)}>${t('Restore')}</button>
          </li>`,
        )}
      </ul>
    </details>
  `;
}

function servedBy(code) {
  const c = campus.get();
  if (c?.stops.some((s) => s.code === code)) return {};
  const { stops, detail } = c?.destinations?.find((d) => d.kind === 'landmark' && d.code === code) ?? {};
  return stops ? { stops, detail } : {};
}

function mySuggestions() {
  const p = profile.get();
  const places = (p?.places ?? []).map((x) => ({ code: x.to, label: x.label, stopCode: x.to, kind: 'place', ...servedBy(x.to) }));
  const seen = new Set();
  const classes = [...(p?.trips ?? []), ...(p?.manual ?? [])]
    .filter((c) => !seen.has(c.to) && seen.add(c.to))
    .slice(0, 4)
    .map((c) => ({ code: c.to, label: c.label, stopCode: c.to, kind: 'class', ...servedBy(c.to) }));
  return [...places.slice(0, 4), ...classes];
}

const destinations = () => campus.get()?.destinations ?? [];

function AddClass() {
  const [open, setOpen] = useState(false);
  const where = useRef(null);
  const picked = useRef(null);
  const [day, setDay] = useState('1');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState(null);
  const [label, setLabel] = useState('');
  const nextEnd = suggestedEnd(toMin(start));
  const isTooSoon = Boolean(start && end) && toMin(end) <= toMin(start);
  const isTooLate = end === null && Boolean(start) && nextEnd === null;
  const endBox = useRef(null);
  const note = useRef(null);
  const nameBox = useRef(null);
  const form = useRef(null);
  useEffect(() => {
    if (open) form.current?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [open]);
  const submit = (e) => {
    e.preventDefault();
    const to = resolveWhere(picked.current, where.current.input.value);
    if (!to) return refuse(where.current.input, t('Pick a stop, building or room from the list'));
    const a = toMin(start);
    const b = toMin(end);
    if (isTooSoon) {
      endBox.current.focus({ preventScroll: true });
      return showAboveBar(endBox.current.parentElement, note.current);
    }
    if (!label.trim()) return refuse(nameBox.current, t('Enter a name'));
    edit((x) => x.manual.push({ day: Number(day), arriveByMin: a, ...(b ? { endMin: b } : {}), to, label: label.trim(), venue: '' }));
    setStart('');
    setEnd(null);
    setLabel('');
    setDay('1');
    picked.current = null;
    where.current.clear();
  };
  return html`
    <button type="button" class="add-row" aria-expanded=${open} onClick=${() => setOpen(!open)}>${t('Add class')}</button>
    ${
      open &&
      html`<div class="group-body add-form" ref=${form}>
      <form class="add-grid" onSubmit=${submit}>
        <div class="wide days">
          <span class="sr-only" id="class-day">${t('Day')}</span>
          <${Pills} name="day" labelledBy="class-day" value=${day} options=${DAY_ORDER.map((d) => [String(d), DAYS[d], null, FULL_DAYS[d]])} onChange=${setDay} />
        </div>
        <label class="boxed">${t('Starts')} <input name="start" type="time" required value=${start} onInput=${(e) => setStart(e.currentTarget.value)} /></label>
        <div class="boxed">
          <label class="ends">${t('Ends')} <input class="switch" type="checkbox" role="switch" checked=${end !== null} disabled=${end === null && nextEnd === null} onChange=${(
            e,
          ) => setEnd(e.currentTarget.checked ? hhmm(nextEnd) : null)} /></label>
          ${
            end !== null &&
            html`<input name="end" type="time" required aria-label=${t('Ends')} aria-invalid=${isTooSoon ? 'true' : undefined} aria-describedby=${isTooSoon ? 'class-end-error' : undefined} ref=${endBox} value=${end} onInput=${(
              e,
            ) => setEnd(e.currentTarget.value)} />`
          }
        </div>
        <p class=${isTooSoon ? 'wide form-error' : isTooLate ? 'wide hint' : 'sr-only'} id="class-end-error" role="status" ref=${note}>${
          isTooSoon ? t('It has to end after it starts.') : isTooLate ? t("There's no later time that day.") : ''
        }</p>
        <label class="wide boxed">${t('Name')} <input name="label" maxlength=${limit('label', 60)} required placeholder=${t('e.g. Gym')} ref=${nameBox} value=${label} onInput=${(
          e,
        ) => {
          e.currentTarget.setCustomValidity('');
          setLabel(e.currentTarget.value);
        }} /></label>
        <label class="wide boxed">${t('Where')}
          <${SearchBox}
            name="where"
            required
            placeholder=${t('Stop, building or room')}
            ctl=${where}
            source=${destinations}
            suggestions=${mySuggestions}
            stopName=${stopName}
            onPick=${(d) => (picked.current = pickedStop(d))}
            onText=${() => (picked.current = null)}
          />
        </label>
        <button type="submit" class="btn accent wide">${t('Add')}</button>
      </form>
    </div>`
    }
  `;
}

function timetableStops() {
  const p = profile.get();
  const byStop = new Map();
  for (const c of [...(p?.trips ?? []), ...(p?.manual ?? [])]) {
    const names = byStop.get(c.to) ?? [];
    const name = c.label.split(' @ ')[0];
    if (!names.includes(name)) names.push(name);
    byStop.set(c.to, names);
  }
  const fav = new Set((p?.places ?? []).map((x) => x.to));
  return [...byStop]
    .filter(([to]) => !fav.has(to))
    .map(([to, names]) => ({ code: to, label: stopName(to), stopCode: to, kind: 'timetable', detail: names.join(', ') }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function addFavourite(to, label) {
  const { places } = profile.get();
  const already = places.find((x) => x.to === to);
  if (already) return toast(t('Already a favourite: {0}', already.label));
  const keep = {};
  edit((x) => void withPlace(x, to, label, keep), {
    saved: () => keep.isFull && toast(t('You can have up to {0} favourites.', placeMax()), { error: true }),
  });
}

export function Favourites() {
  const p = useStore(profile);
  const search = useRef(null);
  const drawn = useRef(null);
  useEffect(() => {
    drawn.current = new Set(p.places.map((x) => x.key));
  });
  const isFull = p.places.length >= placeMax();
  const page = useRef(null);
  const form = useRef(null);
  const isLeft = isFull && Boolean(form.current?.contains(document.activeElement));
  useLayoutEffect(() => {
    if (isLeft) focusSoon(() => page.current?.querySelector('h3'));
  }, [isFull]);
  return html`
    <div class="trips" ref=${page}>
      <${Group} title=${t('Your favourites')} hint=${isFull && t("That's the most favourites you can have. Remove one to add another.")}>
        ${p.places.length > 0 && html`<ul class="list group-body">${p.places.map((place) => html`<${Place} key=${place.key} place=${place} arriving=${drawn.current !== null && !drawn.current.has(place.key)} />`)}</ul>`}
        ${
          !isFull &&
          html`<form
          id="place-form"
          ref=${form}
          class="field"
          onSubmit=${(e) => {
            e.preventDefault();
            const to = resolveWhere(null, search.current.input.value);
            if (!to) return refuse(search.current.input, t('Pick a stop, building or room from the list'));
            addFavourite(to, stopName(to));
            search.current.clear();
          }}
        >
          <${SearchBox}
            name="where"
            required
            placeholder=${t('Add a stop, building or room')}
            aria-label=${t('Add a favourite')}
            ctl=${search}
            source=${destinations}
            pinned=${timetableStops}
            suggestions=${timetableStops}
            stopName=${stopName}
            onPick=${(d) => {
              addFavourite(pickedStop(d), d.kind === 'building' || d.kind === 'room' ? d.code : d.label);
              search.current.clear();
            }}
          />
        </form>`
        }
      <//>
    </div>
  `;
}

const FOLD_MS = 220;

function Place({ place, arriving }) {
  const row = useRef(null);
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => {
    if (!arriving || reducedMotion()) return;
    const el = row.current;
    const h = el.offsetHeight;
    const wash = getComputedStyle(el).getPropertyValue('--accent-soft').trim();
    el.animate(
      [
        { height: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 },
        { height: `${h}px`, paddingTop: '', paddingBottom: '', opacity: 1 },
      ],
      { duration: 260, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    );
    const edges = (c) => `-16px 0 ${c}, 16px 0 ${c}`;
    el.animate(
      [
        { backgroundColor: wash, boxShadow: edges(wash) },
        { backgroundColor: wash, boxShadow: edges(wash), offset: 0.4 },
        { backgroundColor: 'transparent', boxShadow: edges('transparent') },
      ],
      { duration: 1500, easing: 'ease-out' },
    );
  }, []);
  const remove = (e) => {
    if (leaving) return;
    setLeaving(true);
    const refocus = noteRow(e.currentTarget);
    const go = () => {
      let removed = null;
      edit((x) => {
        removed = withoutPlace(x, place.key) ?? removed;
      });
      refocus(document.querySelector('#place-form input'));
      if (removed)
        toast(t('{0} removed from favourites', place.label), {
          action: { label: t('Undo'), run: () => edit((x) => restorePlace(x, removed)) },
        });
    };
    if (reducedMotion()) return go();
    const el = row.current;
    el.animate(
      [
        { height: `${el.offsetHeight}px`, opacity: 1 },
        { opacity: 0, offset: 0.7 },
        { height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', opacity: 0 },
      ],
      { duration: FOLD_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
    ).finished.then(go, go);
  };
  return html`
    <li class="place" ref=${row}>
      <div class="place-row">
        <span>
          <strong>${place.label}</strong>
          ${place.label === stopName(place.to) ? '' : html`<span class="meta">${` → ${stopName(place.to)}`}</span>`}
        </span>
        <button type="button" class="remove" aria-label=${t('Remove {0}', place.label)} onClick=${remove}>${t('Remove')}</button>
      </div>
    </li>
  `;
}

function loadQr() {
  if (window.qrcode) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
    s.integrity = 'sha384-mZT2gIty7ZDdOGkxfP6joZcYdMW1Jvj9dRlfpTmaJAKKXTqzygtB22k7FLe+KZC1';
    s.crossOrigin = 'anonymous';
    s.onload = resolve;
    s.onerror = reject;
    document.head.append(s);
  });
}

const DEVICE_ICONS = {
  phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  mac: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M3 19h18"/>',
  web: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 9h18M6 6.8h.01M8.5 6.8h.01"/>',
  watch: '<rect x="6.5" y="6.5" width="11" height="11" rx="3"/><path d="M9 6.5 9.5 3h5l.5 3.5M9 17.5l.5 3.5h5l.5-3.5"/>',
};
const APPS = [
  ['Android', '/download/android', DEVICE_ICONS.phone],
  ['Mac', '/download/mac', DEVICE_ICONS.mac],
];
const DOWNLOAD = '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>';
export const deviceIcon = (d) => DEVICE_ICONS[d.watch ? 'watch' : d.platform] ?? DEVICE_ICONS.phone;

const MOST_DEVICES = 5;

async function loadDevices() {
  const { devices } = await api('/api/me/devices');
  deviceCount.set(devices.filter((d) => !d.watch && !d.installing).length);
  return devices;
}

export const withWatches = (devices) =>
  devices.filter((d) => !d.watch).flatMap((d) => [d, ...devices.filter((w) => w.watch && w.phone === d.id)]);

export function Devices({ me }) {
  const version = useStore(lists);
  const [devices, setDevices] = useState(null);
  const [pairing, setPairing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const pairCard = useRef(null);
  const isPairing = pairing !== null;
  useEffect(() => {
    if (!isPairing) return;
    pairCard.current?.scrollIntoView({ block: 'nearest' });
    pairCard.current?.querySelector('h3').focus();
  }, [pairing]);
  useEffect(() => {
    deviceCount.set(null);
    setDevices(null);
    setPairing(null);
    setRemoving(null);
  }, [me.accountTag]);
  const newCode = () => setPairing((n) => (n ?? 0) + 1);
  const load = async () => {
    const isStillHere = holdAccount();
    const list = await loadDevices();
    if (isStillHere()) setDevices(list);
    return list;
  };
  useEffect(() => {
    load().catch(() => {});
  }, [version, me.accountTag]);
  const remove = async ({ id, refocus }) => {
    try {
      await api(`/api/me/devices/${id}`, { method: 'DELETE' });
    } catch (err) {
      if (err.status !== 404) return toast(err.message, { error: true });
    }
    await load().catch(() => {});
    refocus(() => document.querySelector('.add-device, .pair-head h3'));
  };
  const list = withWatches(devices ?? []);
  const isFull = list.filter((d) => !d.watch).length >= MOST_DEVICES;
  return html`
    <div class="trips">
      ${
        isPairing &&
        html`<section class="trips-group pair-group" ref=${pairCard}>
        <div class="pair-head">
          <h3 class="eyebrow" tabindex="-1">${t('Add a device')}</h3>
          <button
            type="button"
            class="link-btn"
            onClick=${() => {
              setPairing(null);
              focusSoon(() => document.querySelector('.add-device'));
            }}
          >${t('Done')}</button>
        </div>
        <div class="card"><${Pairing} key=${pairing} had=${devices ?? []} reload=${load} onAgain=${newCode} /></div>
      </section>`
      }
      ${
        list.length > 0 &&
        html`<${Group} title=${t('Your devices')}>
        <ul class="list group-body">
          ${list.map(
            (d) => html`<li key=${d.id} class=${d.watch ? 'device of-phone' : 'device'}>
              <${Icon} class="dev-ico" paths=${deviceIcon(d)} />
              <span><strong>${d.name}</strong><div class="meta">${t('Added {0} · used {1}', shortDate(d.created), shortDate(d.lastSeen))}</div></span>
              ${
                d.current
                  ? html`<span class="this-device">${t('This browser')}</span>`
                  : html`<button
                type="button"
                class="remove"
                aria-haspopup="dialog"
                aria-label=${t('Remove {0}', d.name)}
                onClick=${(e) => setRemoving({ id: d.id, name: d.name, refocus: noteRow(e.currentTarget) })}
              >${t('Remove')}</button>`
              }
            </li>`,
          )}
        </ul>
      <//>`
      }
      ${!isPairing && !isFull && html`<button type="button" class="btn accent wide add-device" onClick=${newCode}>${t('Add a device')}</button>`}
      ${!isPairing && isFull && html`<p class="hint group-hint">${t('{0} devices is the most there can be. Remove one to add another.', MOST_DEVICES)}</p>`}
      <${Group} title=${t('Use another timetable here')}>
        <a class="settings-row" href="/pair/"><span class="row-text"><span class="row-title">${t('Pair with a code')}</span></span><${Icon} class="chev" paths='<path d="m9 6 6 6-6 6"/>' /></a>
      <//>
      <${Group} title=${t('Get the app')}>
        ${APPS.map(
          ([name, href, icon]) => html`<a class="settings-row get-app" key=${name} href=${href}>
            <span class="set-ico"><${Icon} paths=${icon} /></span>
            <span class="row-text"><span class="row-title">${name}</span></span>
            <${Icon} class="get-ico" paths=${DOWNLOAD} />
          </a>`,
        )}
      <//>
      ${
        removing &&
        html`<${ConfirmDialog}
          title=${t('Remove {0}?', removing.name)}
          text=${t('It will need a new code to pair again.')}
          action=${t('Remove')}
          onConfirm=${() => remove(removing)}
          onClose=${() => setRemoving(null)}
        />`
      }
    </div>
  `;
}

function Pairing({ had, reload, onAgain }) {
  const [state, setState] = useState({ text: '', hint: '' });
  const [hasQr, setHasQr] = useState(true);
  const qr = useRef(null);
  useEffect(() => {
    let timer = null;
    let gone = false;
    let cleanup = () => {};
    (async () => {
      let made;
      try {
        made = await api('/api/me/pair-code', { method: 'POST' });
      } catch (err) {
        if (!gone) setState({ text: '', hint: err.message, isOver: true });
        return;
      }
      if (gone) return;
      const link = `${location.origin}/pair?code=${made.code}`;
      await loadQr().catch(() => {});
      if (gone) return;
      if (window.qrcode && qr.current) {
        const q = window.qrcode(0, 'M');
        q.addData(link);
        q.make();
        qr.current.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
      } else setHasQr(false);
      const before = new Set((await reload().catch(() => had)).map((d) => d.id));
      let done = false;
      const end = (text, hint, isOver = false) => {
        done = true;
        clearInterval(timer);
        document.removeEventListener('visibilitychange', paired);
        if (qr.current) qr.current.replaceChildren();
        setState({ text, hint, isOver, isPaired: !isOver });
      };
      const paired = async () => {
        if (done || gone || document.hidden) return;
        const joined = (await reload().catch(() => [])).find((d) => !d.installing && d.created >= made.issuedAt && !before.has(d.id));
        if (joined && !done && !gone) {
          end(t('Paired'), t('{0} now has your timetable.', joined.name));
          lists.set((n) => n + 1);
        }
      };
      document.addEventListener('visibilitychange', paired);
      cleanup = () => document.removeEventListener('visibilitychange', paired);
      const tick = () => {
        const left = Math.max(0, Math.round((made.expires - serverNow()) / 1000));
        if (!left) return end(t('Expired'), t('Get a new code to pair.'), true);
        if (done) return;
        setState({
          code: made.code,
          text: `${made.code.slice(0, 3)} ${made.code.slice(3)}`,
          hint: t('Expires in {0}', `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`),
        });
        if (left % 4 === 0) paired();
      };
      tick();
      timer = setInterval(tick, 1000);
    })();
    return () => {
      gone = true;
      clearInterval(timer);
      cleanup();
    };
  }, []);
  return html`
    <div class="pairing">
      ${
        !state.isOver &&
        !state.isPaired &&
        hasQr &&
        html`<p class="pair-how">${t("Scan with the other device's camera")}</p>
      <div class="qr" ref=${qr} role="img" aria-label=${t('QR code to add a device')}></div>`
      }
      ${
        state.code
          ? html`<p class="pair-or">${hasQr ? t('or type this code in the app, or at {0}', `${location.host}/pair`) : t('Type this code in the app, or at {0}', `${location.host}/pair`)}</p>
      <p class="flaps" role="img" aria-label=${state.text}>${[...state.code].map((c, i) => html`<span class="flap" key=${i}>${c}</span>`)}</p>`
          : state.text && html`<p class="pair-end">${state.text}</p>`
      }
      ${state.hint && html`<p class="hint">${state.hint}</p>`}
      ${state.isOver && html`<button type="button" class="btn accent" onClick=${onAgain}>${t('New code')}</button>`}
    </div>
  `;
}

const CLOCKS = () => [
  { value: '12', label: t('12-hour') },
  { value: '24', label: t('24-hour') },
];

export function Language() {
  const p = useStore(profile);
  const [langTry, setLangTry] = useState(0);
  return html`
    <div class="trips">
      <${Group} title=${t('Language')} id="lang-label">
        <div class="field">
          <${Pills}
            key=${langTry}
            name="lang"
            value=${window.i18n?.pref() ?? 'auto'}
            options=${[
              ['auto', t('Auto')],
              ['en', 'English', 'en'],
              ['zh', '中文', 'zh-Hans'],
            ]}
            labelledBy="lang-label"
            onChange=${async (v) => {
              try {
                await saveNow((x) => (x.lang = v));
              } catch (err) {
                if (err.isMoved) return;
                toast(err.status ? t('Not saved. {0}', err.message) : t('Not saved. Check your connection.'), { error: true });
                setLangTry((n) => n + 1);
                return;
              }
              window.i18n?.noteAccount(v);
              window.i18n?.setLang(v);
            }}
          />
        </div>
      <//>
      <${Group} title=${t('Time format')} id="clock-label">
        <div class="field">
          <${Pills}
            name="clock"
            value=${p?.clock ?? 'auto'}
            options=${[['auto', t('Auto')], ...CLOCKS().map((c) => [c.value, c.label])]}
            labelledBy="clock-label"
            onChange=${(v) => edit((x) => (x.clock = v))}
          />
        </div>
      <//>
    </div>
  `;
}

export const theme = store(window.theme?.pref() ?? 'auto');

export function Appearance() {
  const now = useStore(theme);
  return html`
    <div class="trips">
      <${Group} title=${t('Theme')} id="theme-label">
        <div class="field">
          <${Pills}
            name="theme"
            value=${now}
            options=${[
              ['auto', t('Auto')],
              ['light', t('Light')],
              ['dark', t('Dark')],
            ]}
            labelledBy="theme-label"
            onChange=${(v) => {
              window.theme?.set(v);
              theme.set(v);
            }}
          />
        </div>
      <//>
    </div>
  `;
}

function ConfirmDialog({ title, text, action, onConfirm, onClose }) {
  const dialog = useRef(null);
  const close = () => dialog.current?.close();
  useLayoutEffect(() => {
    dialog.current.showModal();
    addEventListener('hashchange', close);
    return () => removeEventListener('hashchange', close);
  }, []);
  return html`
    <dialog
      class="confirm-dialog"
      role="alertdialog"
      ref=${dialog}
      aria-labelledby="confirm-title"
      aria-describedby="confirm-text"
      onClose=${onClose}
      onClick=${(e) => e.target === e.currentTarget && close()}
    >
      <div class="confirm-inner">
        <h2 id="confirm-title">${title}</h2>
        <p id="confirm-text">${text}</p>
        <div class="confirm-actions">
          <button type="button" class="btn ghost" onClick=${close}>${t('Cancel')}</button>
          <button type="button" class="btn danger" onClick=${() => {
            close();
            onConfirm();
          }}>${action}</button>
        </div>
      </div>
    </dialog>
  `;
}

export function Account({ me, devices }) {
  const [msg, setMsg] = useState('');
  const [asking, setAsking] = useState(null);
  const isLeaving = useRef(false);
  const isShared = devices > 1;
  useEffect(() => {
    setAsking(null);
    setMsg('');
    isLeaving.current = false;
  }, [me.accountTag]);
  const ask = (what) => {
    setMsg('');
    setAsking(what);
    loadDevices().catch(() => {});
  };
  const during = async (doing, work) => {
    if (isLeaving.current) return;
    isLeaving.current = true;
    setMsg(doing);
    const isStillHere = holdAccount();
    try {
      const refusal = await work(isStillHere);
      if (!refusal || !isStillHere()) return;
      setMsg(refusal);
    } catch (err) {
      if (!isStillHere()) return;
      setMsg(err.message);
    }
    isLeaving.current = false;
  };
  const leave = () =>
    during(t('Unpairing…'), async (isStillHere) => {
      const others = (await loadDevices()).filter((d) => !d.watch && !d.current && !d.installing);
      if (!others.length) return t('This is your only device. Pair another device first.');
      if (isStillHere()) await unpair(isStillHere);
    });
  const remove = () =>
    during(t('Deleting…'), async (isStillHere) => {
      await endHere('/api/me', 'DELETE', isStillHere);
      await forgetAccountHere(true, isStillHere);
      if (isStillHere()) location.href = '/';
    });
  const chev = html`<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>`;
  return html`
    <div class="trips">
      <section class="trips-group">
        <div class="card settings-list">
          <a class="settings-row" href=${`/api/me/export?account=${me.accountTag ?? ''}`} download><span class="row-text"><span class="row-title">${t('Download my data')}</span></span>${chev}</a>
          <${ErrorReports} />
        </div>
      </section>
      <${Keys} key=${me.accountTag} />
      <section class="trips-group">
        <div class="card settings-list">
          ${isShared && html`<button type="button" class="settings-row" aria-haspopup="dialog" onClick=${() => ask('unpair')}><span class="row-text"><span class="row-title">${t('Unpair this browser')}</span></span>${chev}</button>`}
          <button type="button" class="settings-row danger-row" aria-haspopup="dialog" onClick=${() => ask('delete')}><span class="row-text"><span class="row-title">${t('Delete my data')}</span></span>${chev}</button>
        </div>
        <p class="hint group-hint" role="status">${msg}</p>
      </section>
      ${
        asking === 'unpair' &&
        html`<${ConfirmDialog}
          title=${t('Unpair this browser?')}
          text=${t('Your timetable stays on your other devices. Pair again with a code from one of them.')}
          action=${t('Unpair')}
          onConfirm=${leave}
          onClose=${() => setAsking(null)}
        />`
      }
      ${
        asking === 'delete' &&
        html`<${ConfirmDialog}
          title=${t('Delete my data?')}
          text=${
            isShared
              ? t(
                  'This deletes your timetable, favourites and settings on all your devices. Any API keys will stop working. This cannot be undone.',
                )
              : t('This deletes your timetable, favourites and settings. Any API keys will stop working. This cannot be undone.')
          }
          action=${t('Delete')}
          onConfirm=${remove}
          onClose=${() => setAsking(null)}
        />`
      }
    </div>
  `;
}

function Keys() {
  const [keys, setKeys] = useState([]);
  const [made, setMade] = useState(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');
  const latest = useRef(0);
  const load = async () => {
    const request = ++latest.current;
    try {
      const { keys } = await api('/api/me/keys');
      if (request !== latest.current) return;
      setKeys(keys);
    } catch {
      setMsg(t("Couldn't load your API keys. Check your connection."));
    }
  };
  useEffect(() => {
    load();
    return () => void latest.current++;
  }, []);
  return html`
    <section class="trips-group">
      <h3 class="eyebrow">${t('API keys')}</h3>
      <div class="card settings-list">
        ${
          keys.length > 0 &&
          html`<ul class="list group-body">
          ${keys.map(
            (k) => html`<li key=${k.id}>
              <span><strong>${k.name}</strong><div class="meta">${`…${k.hint} · ${t('made {0}', shortDate(k.created))} · ${k.lastUsed ? t('used {0}', shortDate(k.lastUsed)) : t('never used')}`}</div></span>
              <button
                type="button"
                class="remove"
                aria-label=${t('Revoke {0}', k.name)}
                onClick=${async (e) => {
                  const refocus = noteRow(e.currentTarget);
                  if (!confirm(t('Revoke "{0}"? Anything using it stops working within a minute.', k.name))) return;
                  setMsg('');
                  try {
                    await api(`/api/me/keys/${k.id}`, { method: 'DELETE' });
                  } catch (err) {
                    return setMsg(err.message);
                  }
                  setMade(null);
                  await load();
                  refocus(() => document.querySelector('.keys-name'));
                }}
              >${t('Revoke')}</button>
            </li>`,
          )}
        </ul>`
        }
        <form
          class="field row"
          onSubmit=${async (e) => {
            e.preventDefault();
            setMsg('');
            try {
              const r = await api('/api/me/keys', { method: 'POST', body: { name: name.trim() } });
              setName('');
              setMade(r.key);
              load();
            } catch (err) {
              setMsg(err.message);
            }
          }}
        >
          <input name="name" class="keys-name" maxlength="40" required placeholder=${t("What it's for, e.g. My script")} aria-label=${t('Key name')} value=${name} onInput=${(e) => setName(e.currentTarget.value)} />
          <button type="submit" class="btn small ghost">${t('Create')}</button>
        </form>
        ${
          made &&
          html`<div class="new-key group-body">
          <p class="warn-text">${t("Copy this key now. It won't be shown again.")}</p>
          <div class="row">
            <code>${made}</code>
            <button
              type="button"
              class="btn small ghost"
              onClick=${async () => {
                try {
                  await navigator.clipboard.writeText(made);
                  toast(t('Copied'));
                } catch {
                  toast(t('Select the key and copy it'), { error: true });
                }
              }}
            >${t('Copy')}</button>
          </div>
          <p class="hint">${t('Try it:')} <code>${`curl -H "x-api-key: ${made}" "${location.origin}/api/arrivals?stop=COM3"`}</code></p>
        </div>`
        }
      </div>
      <p class="hint group-hint" role="status">${msg}</p>
      <${Rich} as="p" class="hint group-hint" text=${t('For your own scripts and projects. See the <a href="/docs">API docs</a>; send the key in the <code>x-api-key</code> header.')} />
    </section>
  `;
}

const ABOUT_LINKS = () => [
  { title: t('Get the apps'), href: '/' },
  { title: t('Status'), href: '/status' },
  { title: t('Privacy'), href: '/privacy' },
  { title: t('Source code'), href: 'https://github.com/rcnsh/terminus' },
  { title: t('Contact'), what: 'support@terminus.run', href: 'mailto:support@terminus.run' },
];

const SOURCES = () => [
  { title: t('NUS shuttle feed'), what: t('Shuttle bus times') },
  {
    title: 'LTA DataMall',
    what: t('Public bus times · Singapore Open Data Licence'),
    href: 'https://datamall.lta.gov.sg/content/datamall/en/SingaporeOpenDataLicence.html',
  },
  { title: 'OpenStreetMap', what: t('Map and walking routes · Open Database License'), href: 'https://www.openstreetmap.org/copyright' },
  { title: 'NUSMods', what: t('Your timetable'), href: 'https://nusmods.com' },
];

const AWAY = 'M7 17 17 7M8 7h9v9';
const DEEPER = 'm9 6 6 6-6 6';

function ErrorReports() {
  const reports = globalThis.terminusErrorReports;
  const [on, setOn] = useState(reports?.on ?? true);
  if (!reports) return null;
  const turn = (v) => {
    reports.set(v);
    setOn(v);
  };
  return html`
      <${Switch} id="error-reports" label=${t('Send crash and performance reports')} sub=${t('Excludes your identity and location.')} checked=${on} onChange=${turn} />
  `;
}

export function About({ sourcesHref, onSources }) {
  const open = (e) => {
    e.preventDefault();
    onSources();
  };
  return html`
    <div class="trips">
      <div class="about-text">
        <div class="about-head"><img src="/assets/mark.svg" alt="" /><strong>terminus</strong></div>
        <p>${t('terminus tells you which NUS shuttle bus to catch, from which stop, and when to leave, from your NUSMods timetable.')}</p>
        <p class="hint">${t("terminus is an independent student project, not affiliated with NUS. Bus times come from NUS's shuttle feed, and LTA DataMall's for public buses. Walking routes and the map use data from OpenStreetMap contributors.")}</p>
      </div>
      <section class="trips-group">
        <h3 class="eyebrow" id="about-links">${t('More')}</h3>
        <nav class="settings-list card about-links" aria-labelledby="about-links">
          ${ABOUT_LINKS().map(({ title, what, href }) => {
            const away = !href.startsWith('/');
            return html`<a class="settings-row" href=${href} key=${href} rel=${away ? 'noopener' : undefined}>
              <span class="row-text"><span class="row-title">${title}</span>${what && html`<span class="row-sum">${what}</span>`}</span>
              <svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d=${away ? AWAY : DEEPER} /></svg>
            </a>`;
          })}
          <a class="settings-row" href=${sourcesHref} onClick=${open}>
            <span class="row-text"><span class="row-title">${t('Data sources')}</span></span>
            <svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d=${DEEPER} /></svg>
          </a>
        </nav>
      </section>
    </div>
  `;
}

export function Sources() {
  return html`
    <section class="trips-group">
      <div class="settings-list card about-links">
        ${SOURCES().map(({ title, what, href }) => {
          const text = html`<span class="row-text"><span class="row-title">${title}</span><span class="row-sum">${what}</span></span>`;
          return href
            ? html`<a class="settings-row" href=${href} key=${title} rel="noopener">
                ${text}<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d=${AWAY} /></svg>
              </a>`
            : html`<div class="settings-row plain" key=${title}>${text}</div>`;
        })}
      </div>
      <${Rich} as="p" class="hint group-hint" text=${t('Use terminus in line with the <a href="https://nus.edu.sg/registrar/docs/info/registration-guides/aup-form.pdf">NUS Acceptable Use Policy for IT Resources</a>.')} />
    </section>
  `;
}

export const NOTE_MAX = 1000;
const NOTE_WARN = 900;

export function Feedback() {
  const [note, setNote] = useState('');
  const [contact, setContact] = useState('');
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const send = async (e) => {
    e.preventDefault();
    if (!note.trim()) return;
    setSending(true);
    try {
      await api('/api/me/feedback', { method: 'POST', body: { kind: 'other', note: note.trim(), ...contactIn(contact), platform: 'web' } });
      setNote('');
      setMsg(t('Thanks. Your feedback was sent.'));
    } catch (err) {
      setMsg(err.message);
    } finally {
      setSending(false);
    }
  };
  return html`
    <form class="feedback" onSubmit=${send}>
      <div class="card compose">
        <textarea
          id="feedback-note"
          rows="6"
          maxlength=${NOTE_MAX}
          aria-label=${t('Ideas or problems')}
          placeholder=${t('Ideas or problems')}
          value=${note}
          onInput=${(e) => setNote(e.currentTarget.value)}
        ></textarea>
        <div class="compose-contact">
          <label for="feedback-contact">${t('How can we reach you? (optional)')}</label>
          <input id="feedback-contact" maxlength=${CONTACT_MAX} autocomplete="off" value=${contact} onInput=${(e) => setContact(e.currentTarget.value)} />
        </div>
        <div class="compose-foot">
          <span class=${`compose-count${note.length >= NOTE_WARN ? ' near' : ''}`} aria-live=${note.length >= NOTE_WARN ? 'polite' : 'off'}>
            ${`${note.length} / ${NOTE_MAX}`}
          </span>
          <button type="submit" class="btn small accent" disabled=${sending || !note.trim()}>${t('Send')}</button>
        </div>
      </div>
      <p class="hint compose-msg" role="status">${msg}</p>
    </form>
  `;
}

const inFull = (name) => name.replace(/^Opp /, 'Opposite ');
const sortKey = (row) => row.name.replace(/^Opposite /, '').toLowerCase();
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function homeStops(c) {
  const shown = new Map((c?.stops ?? []).map((s) => [s.code, s]));
  const rows = (c ? stopIndex(c) : []).map((d) => {
    const { name: short, opposite } = shown.get(d.code);
    const name = inFull(d.label);
    return {
      ...d,
      name,
      short: short === name ? null : short,
      across: shown.get(opposite)?.opposite === d.code ? opposite : null,
      label: name,
      aliases: [...d.aliases, d.label, inFull(short)],
      codes: [name, d.label, short, inFull(short)],
    };
  });
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const isFar = (r) => r.name.startsWith('Opposite ');
  const ordered = [...rows].sort((a, b) => isFar(a) - isFar(b) || compare(sortKey(a), sortKey(b)));
  const taken = new Set();
  const groups = [];
  for (const r of ordered) {
    if (taken.has(r.code)) continue;
    const group = [r, byCode.get(r.across)].filter(Boolean);
    for (const x of group) taken.add(x.code);
    groups.push(group);
  }
  return groups.sort((a, b) => compare(sortKey(a[0]), sortKey(b[0])));
}

export function findHomeStops(groups, query) {
  const q = plain(query).trim().replace(/ +/g, ' ');
  if (!q) return groups;
  const found = rank(groups.flat(), q, Infinity);
  const shown = new Set();
  return found.flatMap((r) => {
    if (shown.has(r.code)) return [];
    const group = groups.find((g) => g.includes(r));
    for (const x of group) shown.add(x.code);
    return [[r, ...group.filter((x) => x !== r)]];
  });
}

const GLASS = html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>`;
const CROSS = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>`;

function HomeStopDialog({ groups, value, onPick, onPicked, onClose }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const list = useRef(null);
  const id = `home-stops-${useId()}`;
  const [text, setText] = useState('');
  const [active, setActive] = useState(-1);
  const found = useMemo(() => findHomeStops(groups, text), [groups, text]);
  const rows = found.flat();
  const close = () => dialog.current?.close();
  useLayoutEffect(() => {
    dialog.current.showModal();
    (matchMedia('(pointer: coarse)').matches ? dialog : input).current.focus();
    list.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'center' });
    addEventListener('hashchange', close);
    return () => removeEventListener('hashchange', close);
  }, []);
  useLayoutEffect(() => {
    if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const pick = (code) => {
    onPick(code);
    close();
    onPicked();
  };
  const search = (next) => {
    setText(next);
    setActive(next.trim() && findHomeStops(groups, next).length ? 0 : -1);
    list.current.scrollTop = 0;
  };
  const keys = (e) => {
    if (isComposing(e)) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && rows.length) {
      e.preventDefault();
      setActive(Math.min(rows.length - 1, Math.max(0, active + step)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows[active]) pick(rows[active].code);
    } else if (e.key === 'Escape' && text) {
      e.preventDefault();
      search('');
    }
  };
  const row = (r) => {
    const i = rows.indexOf(r);
    return html`<li id=${`${id}-${i}`} key=${r.code} role="option" aria-selected=${String(r.code === value)} class=${i === active ? 'active' : ''} onClick=${() => pick(r.code)}>
      <strong>${r.name}</strong>${r.short && html`<span>${r.short}</span>`}
    </li>`;
  };
  return html`
    <dialog class="report-sheet home-stops" ref=${dialog} tabindex="-1" aria-labelledby=${`${id}-title`} onClose=${onClose} onClick=${(e) => e.target === e.currentTarget && close()}>
      <div class="home-stops-inner">
        <header>
          <h2 id=${`${id}-title`}>${t('Choose your home stop')}</h2>
          <button type="button" class="home-stops-x" aria-label=${t('Close')} onClick=${close}>${CROSS}</button>
        </header>
        <div class="home-stops-search">
          ${GLASS}
          <input
            ref=${input} type="search" role="combobox" autocomplete="off" spellcheck=${false} enterkeyhint="done"
            aria-label=${t('Search stops')} placeholder=${t('Search stops')} aria-autocomplete="list" aria-expanded="true"
            aria-controls=${`${id}-list`} aria-activedescendant=${active >= 0 ? `${id}-${active}` : undefined}
            value=${text} onInput=${(e) => search(e.currentTarget.value)} onKeyDown=${keys}
          />
        </div>
        <div class="home-stops-scroll" ref=${list}>
          <p class="hint">${t('Stops shown together are across the road from each other. Your trip may use either one.')}</p>
          <ul id=${`${id}-list`} role="listbox" aria-label=${t('Stops')}>
            ${found.map((g) => html`<li role="presentation" key=${g[0].code}><ul role="group" aria-label=${g.map((r) => r.name).join(t(' or '))}>${g.map(row)}</ul></li>`)}
          </ul>
          ${!found.length && html`<p class="home-stops-none">${t('No stop by that name')}</p>`}
          ${value && !text && html`<button type="button" class="link-btn" onClick=${() => pick('')}>${t('Remove home stop')}</button>`}
        </div>
        <p class="sr-only" role="status">${text.trim() ? (rows.length === 1 ? t('1 result') : rows.length ? t('{0} results', rows.length) : t('No stop by that name')) : ''}</p>
      </div>
    </dialog>
  `;
}

export function HomeStopField({ id, label, value, onPick, opener }) {
  const c = useStore(campus);
  const groups = useMemo(() => homeStops(c), [c]);
  const [isOpen, setIsOpen] = useState(false);
  const field = useRef(null);
  const chosen = groups.flat().find((r) => r.code === value);
  const words = chosen ? [chosen.name, chosen.short].filter(Boolean) : [value || t('Choose a stop')];
  const open = () => setIsOpen(true);
  if (opener) opener.current = open;
  useLayoutEffect(
    () => () => {
      if (document.activeElement === field.current) document.getElementById('residence')?.focus();
    },
    [],
  );
  return html`
    <button type="button" id=${id} ref=${field} class="home-stop-field" aria-haspopup="dialog" aria-label=${[label, ...words].join(', ')} data-stop=${value ?? ''} onClick=${open}>
      <span>${words[0]}</span>${words[1] && html`<small>${words[1]}</small>`}
    </button>
    ${isOpen && html`<${HomeStopDialog} groups=${groups} value=${value} onPick=${onPick} onPicked=${() => field.current?.focus()} onClose=${() => setIsOpen(false)} />`}
  `;
}

const px = (style, names) => names.reduce((sum, name) => sum + (parseFloat(style[name]) || 0), 0);
const SIDES = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'];

function besideScrollbar() {
  const ruler = document.createElement('div');
  ruler.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:99px;visibility:hidden;overflow-y:scroll';
  document.body.append(ruler);
  const width = ruler.clientWidth;
  ruler.remove();
  return width;
}

function roomIn(el, width) {
  const style = getComputedStyle(el);
  const most = parseFloat(style.maxWidth) || Infinity;
  return Math.min(el === document.body ? width : roomIn(el.parentElement, width), most) - px(style, SIDES);
}

function sidesUpTo(tile, el) {
  let sides = 0;
  for (let at = el; ; at = at.parentElement) {
    sides += px(getComputedStyle(at), SIDES);
    if (at === tile) return sides;
  }
}

const LINE = 20;

function needsOneColumn(box, texts, width) {
  const grid = box.matches('.ob-signs') ? box : box.querySelector('.ob-tiles');
  if (!grid) return false;
  const half = (roomIn(grid, width) - px(getComputedStyle(grid), ['columnGap'])) / 2;
  const sheet = document.createElement('div');
  sheet.style.cssText = 'position:fixed;top:0;left:0;visibility:hidden';
  const tries = texts.flatMap(({ of, lines, rows }) => {
    const el = grid.querySelector(of);
    if (!el) return [];
    const room = half - sidesUpTo(el.closest('.ob-tile, .stop-sign'), el);
    const { font } = getComputedStyle(el);
    return rows.map(([words, whole = '']) => {
      const row = document.createElement('div');
      const text = document.createElement('span');
      const end = document.createElement('span');
      row.style.cssText = `width:${room}px;font:${font};line-height:${LINE}px;overflow-wrap:normal`;
      end.style.whiteSpace = 'nowrap';
      end.append(whole);
      text.append(words, end);
      row.append(text);
      sheet.append(row);
      return { row, text, room, lines };
    });
  });
  document.body.append(sheet);
  const isTight = tries.some(
    ({ row, text, room, lines }) => row.offsetHeight > lines * LINE || text.getBoundingClientRect().width > room + 0.05,
  );
  sheet.remove();
  return isTight;
}

const MOST_TURNS = 20;

export function useOneColumn(texts) {
  const [box, setBox] = useState(null);
  const [isOne, setIsOne] = useState(false);
  const shown = useRef({ isOne: false, turns: 0, given: '' });
  const latest = useRef(null);
  latest.current = () => {
    const width = box && besideScrollbar();
    if (!width) return;
    const now = shown.current;
    const given = JSON.stringify([window.innerWidth, getComputedStyle(document.documentElement).fontSize, texts]);
    const turns = given === now.given ? now.turns : 0;
    const next = turns >= MOST_TURNS || needsOneColumn(box, texts, width);
    shown.current = { isOne: next, turns: turns + (next !== now.isOne), given };
    setIsOne(next);
  };
  useLayoutEffect(() => void latest.current());
  useEffect(() => {
    if (!box || !globalThis.ResizeObserver) return;
    const measure = () => latest.current();
    let frame = 0;
    const seen = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    seen.observe(box);
    addEventListener('resize', measure);
    document.fonts?.addEventListener?.('loadingdone', measure);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(frame);
      removeEventListener('resize', measure);
      document.fonts?.removeEventListener?.('loadingdone', measure);
    };
  }, [box]);
  return [setBox, isOne];
}
