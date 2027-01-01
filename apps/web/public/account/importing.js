import { html, store, useLayoutEffect, useRef, useStore } from '../assets/ui.js';
import { accountNow, isAccountNow } from './active-account.js';
import { sentence, sentences, t } from './dom.js';
import { applyImport, mayHaveSaved, previewImport, reloadProfile } from './profile.js';

const IDLE = { step: 'idle', preview: null, error: '' };
const LEFT_OUT = new Set(['missing', 'notFound', 'dropped', 'online', 'outsideNetwork']);

function importedText(count, term) {
  if (!count) return t('Timetable saved.');
  return count === 1 ? t('Imported 1 class for {0}.', term) : t('Imported {0} classes for {1}.', count, term);
}

function outcome({ link, preview }, { profile, term }) {
  const { groups } = preview;
  const count = preview.needsConfirmation ? profile.trips.length : (groups.find((g) => g.kind === 'added')?.count ?? 0);
  const notes = groups.filter((g) => LEFT_OUT.has(g.kind)).map((g) => sentence(sentences([g.title, g.text])));
  return { link, profile, text: importedText(count, term), notes };
}

export const isBusy = (step) => step === 'reading' || step === 'saving';

export function newImporter() {
  const state = store(IDLE);
  let run = null;
  let saving = null;
  let isMounted = false;
  const isHere = () => isMounted && run?.hash === location.hash;
  const show = (step, more) => state.set({ ...IDLE, step, ...more });
  const end = () => {
    run = null;
    show('idle');
  };

  async function save(mine) {
    show('saving', { preview: mine.isAsked ? mine.preview : null });
    try {
      const saved = await applyImport(mine.account, mine.link, mine.preview.review);
      end();
      return outcome(mine, saved);
    } catch (err) {
      if (err.isMoved) return end();
      if (err.preview) Object.assign(mine, { preview: err.preview, isAsked: true });
      mine.isStale ||= err.status === 409 || mayHaveSaved(err);
      if (mine.isAsked && isHere()) return show('asking', { preview: mine.preview, error: err.message });
      err.isAway = !isHere();
      show('idle');
      if (err.isAway) cancel();
      throw err;
    }
  }

  function apply(mine) {
    const work = save(mine);
    saving = work.then(
      (saved) => ({ isSaved: Boolean(saved), error: state.get().error }),
      (err) => ({ isSaved: false, error: err.message }),
    );
    return work;
  }

  function cancel() {
    if (state.get().step === 'saving') return;
    const { account, isStale } = run ?? {};
    if (run) end();
    if (isStale && isAccountNow(account)) reloadProfile().catch(() => {});
  }

  function moved() {
    if (state.get().step !== 'saving') return cancel();
    show('saving', { preview: run.isAsked && isHere() ? run.preview : null });
  }

  return {
    state,
    cancel,
    settled: () => (state.get().step === 'saving' ? saving : null),
    enter() {
      isMounted = true;
      addEventListener('hashchange', moved);
      return () => {
        removeEventListener('hashchange', moved);
        isMounted = false;
        cancel();
      };
    },
    async start(link, ready = null) {
      if (state.get().step !== 'idle') return null;
      if (run?.preview && run.link === link && isAccountNow(run.account)) return apply(run);
      const mine = (run = { link, hash: location.hash });
      const isWanted = () => run === mine;
      show('reading');
      try {
        await ready?.();
        if (!isWanted()) return null;
        mine.account = accountNow();
        mine.preview = await previewImport(mine.account, link, isWanted);
      } catch (err) {
        if (!isWanted()) return null;
        end();
        if (err.isMoved) return null;
        if (err.status === 500) err.message = t('Something went wrong on our side. Your timetable was not changed.');
        throw err;
      }
      if (!isWanted()) return null;
      mine.isAsked = mine.preview.needsConfirmation !== false;
      return mine.isAsked ? show('asking', { preview: mine.preview }) : apply(mine);
    },
    async confirm() {
      return state.get().step === 'asking' ? apply(run) : null;
    },
  };
}

function Classes({ classes }) {
  return html`
    <ul>
      ${classes.map(
        ({ name, when, where, note }, i) => html`<li key=${i}>
          <strong>${name}</strong>
          <span>${[when, where].filter(Boolean).join(' · ')}</span>
          ${note && html`<span class="hint">${note}</span>`}
        </li>`,
      )}
    </ul>
  `;
}

function Review({ importer, preview, error, isSaving, onConfirm }) {
  const dialog = useRef(null);
  const title = useRef(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    return () => el.close();
  }, []);
  const show = () => {
    if (dialog.current.open) return;
    dialog.current.showModal();
    title.current.focus();
  };
  const closed = () => {
    if (!dialog.current || dialog.current.open) return;
    if (isSaving) show();
    else importer.cancel();
  };
  useLayoutEffect(() => {
    show();
    dialog.current.scrollTop = 0;
  }, [preview, error]);
  useLayoutEffect(() => title.current.focus(), [preview]);
  return html`
    <dialog
      class="report-sheet import-review"
      ref=${dialog}
      aria-labelledby="import-title"
      closedby=${isSaving ? 'none' : undefined}
      onCancel=${(e) => {
        e.preventDefault();
        importer.cancel();
      }}
      onClose=${closed}
      onClick=${(e) => e.target === e.currentTarget && importer.cancel()}
    >
      <div class="import-groups">
        <h2 id="import-title" tabindex="-1" ref=${title}>${preview.title}</h2>
        <p class="form-error" role="alert">${error}</p>
        ${preview.groups.map(
          ({ kind, title, text, classes }) => html`<section key=${kind} class=${kind} aria-labelledby=${`import-${kind}`}>
            <h3 id=${`import-${kind}`}>${title}</h3>
            ${classes.length ? html`<${Classes} classes=${classes} />` : text && html`<p>${text}</p>`}
          </section>`,
        )}
      </div>
      <div class="confirm-actions">
        <button type="button" class="btn ghost" disabled=${isSaving} onClick=${importer.cancel}>${t('Cancel')}</button>
        <button type="button" class="btn accent" aria-disabled=${isSaving ? 'true' : undefined} onClick=${onConfirm}>${isSaving ? t('Saving…') : preview.action}</button>
      </div>
    </dialog>
  `;
}

export function ImportReview({ importer, onConfirm }) {
  const { step, preview, error } = useStore(importer.state);
  return (
    preview &&
    html`<${Review} importer=${importer} preview=${preview} error=${error} isSaving=${step === 'saving'} onConfirm=${onConfirm} />`
  );
}
