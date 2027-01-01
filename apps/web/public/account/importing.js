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
  let isHere = false;
  const show = (step, more) => state.set({ ...IDLE, step, ...more });
  const end = () => {
    run = null;
    show('idle');
  };

  async function apply(mine) {
    show('saving', { preview: mine.isAsked ? mine.preview : null });
    try {
      const saved = await applyImport(mine.account, mine.link, mine.preview.review);
      end();
      return outcome(mine, saved);
    } catch (err) {
      if (err.isMoved) return end();
      if (err.preview) Object.assign(mine, { preview: err.preview, isAsked: true });
      mine.isUnsure = !err.preview && (mine.isUnsure || mayHaveSaved(err));
      if (mine.isAsked && isHere) return show('asking', { preview: mine.preview, error: err.message });
      show('idle');
      if (!isHere) cancel();
      throw err;
    }
  }

  function cancel() {
    if (state.get().step === 'saving') return;
    const { account, isUnsure } = run ?? {};
    if (run) end();
    if (isUnsure && isAccountNow(account)) reloadProfile().catch(() => {});
  }

  return {
    state,
    cancel,
    enter() {
      isHere = true;
      addEventListener('hashchange', cancel);
      return () => {
        removeEventListener('hashchange', cancel);
        isHere = false;
        cancel();
      };
    },
    async start(link, ready = null) {
      if (state.get().step !== 'idle') return null;
      if (run?.preview && run.link === link && isAccountNow(run.account)) return apply(run);
      const mine = (run = { link });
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
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    dialog.current.scrollTop = 0;
    title.current.focus();
  }, [preview]);
  return html`
    <dialog
      class="report-sheet import-review"
      ref=${dialog}
      aria-labelledby="import-title"
      onCancel=${(e) => {
        e.preventDefault();
        importer.cancel();
      }}
      onClose=${() => dialog.current && importer.cancel()}
      onClick=${(e) => e.target === e.currentTarget && importer.cancel()}
    >
      <div class="import-groups">
        <h2 id="import-title" tabindex="-1" ref=${title}>${preview.title}</h2>
        ${preview.groups.map(
          ({ kind, title, text, classes }) => html`<section key=${kind} class=${kind} aria-labelledby=${`import-${kind}`}>
            <h3 id=${`import-${kind}`}>${title}</h3>
            ${classes.length ? html`<${Classes} classes=${classes} />` : text && html`<p>${text}</p>`}
          </section>`,
        )}
      </div>
      <div class="import-actions">
        <p class="form-error" role="alert">${error}</p>
        <div class="confirm-actions">
          <button type="button" class="btn ghost" disabled=${isSaving} onClick=${importer.cancel}>${t('Cancel')}</button>
          <button type="button" class="btn accent" aria-disabled=${isSaving ? 'true' : undefined} onClick=${onConfirm}>${isSaving ? t('Saving…') : preview.action}</button>
        </div>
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
