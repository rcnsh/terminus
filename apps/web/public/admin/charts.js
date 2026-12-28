import { html, useEffect, useRef, useState } from '/assets/ui.js';

const num = (n) => Number(n ?? 0).toLocaleString('en-SG');
const compactFmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export const compact = (n) => compactFmt.format(n);

export function ticks(max, count = 4, whole = true, min = 0) {
  if (!(max > min)) return min === 0 ? [0, 1] : [min - 1, min, min + 1];
  const span = max - min;
  const raw = whole ? Math.max(1, span / count) : span / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw && (!whole || Number.isInteger(s)));
  const lo = Math.floor(min / step + 1e-9) * step;
  const top = Math.ceil(max / step - 1e-9) * step;
  return Array.from({ length: Math.round((top - lo) / step) + 1 }, (_, i) => +(lo + i * step).toPrecision(12));
}

function useWidth(ref, initial = 640) {
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setW(el.clientWidth || initial);
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return w;
}

function bar(x, w, yTop, yBase, round) {
  const h = yBase - yTop;
  if (!(h > 0.4)) return '';
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${yBase}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yBase}Z`;
}

export function Legend({ series, hidden, onToggle, line }) {
  return html`<div class="legend">
    ${series.map(
      (s) => html`<button
        type="button"
        class=${`key ${hidden?.has(s.name) ? 'off' : ''}`}
        aria-pressed=${!hidden?.has(s.name)}
        onClick=${() => onToggle?.(s.name)}
        disabled=${!onToggle}
      >
        <i class=${line ? 'line' : ''} style=${{ background: s.color }}></i>${s.name}
      </button>`,
    )}
  </div>`;
}

export function Chart({
  rows,
  series,
  stacked = false,
  line = false,
  height = 220,
  fmt = num,
  yfmt = compact,
  max: fixedMax,
  picked = null,
  onPick,
  note,
  pickNote,
  whole = true,
  fromZero = true,
  legend = series.length > 1,
}) {
  const box = useRef(null);
  const w = useWidth(box);
  const [hover, setHover] = useState(null);
  const [hidden, setHidden] = useState(() => new Set());
  const toggle = (name) =>
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(name)) next.delete(name);
      else if (series.filter((s) => !next.has(s.name)).length > 1) next.add(name);
      return next;
    });
  const shown = series.map((s) => !legend || !hidden.has(s.name));
  const vals = (r) => r.values.map((v, i) => (shown[i] ? (v ?? 0) : 0));
  const tops = rows.map((r) => (stacked ? vals(r).reduce((a, b) => a + b, 0) : Math.max(0, ...vals(r))));
  const low = fromZero ? 0 : Math.min(...rows.flatMap((r) => r.values.filter((v, i) => shown[i] && v != null)));
  const ys = ticks(fixedMax ?? Math.max(0, ...tops), 4, whole, Number.isFinite(low) ? low : 0);
  const bottom = ys[0];
  const top = ys.at(-1) || 1;
  const M = { l: Math.max(28, 9 * Math.max(...ys.map((t) => yfmt(t).length)) + 4), r: 6, t: 10, b: 24 };
  const iw = Math.max(20, w - M.l - M.r);
  const ih = height - M.t - M.b;
  const base = M.t + ih;
  const y = (v) => base - ((Math.min(Math.max(v, bottom), top) - bottom) / (top - bottom)) * ih;
  const band = iw / Math.max(1, rows.length);
  const cx = (i) => M.l + band * i + band / 2;
  const bw = Math.max(2, Math.min(24, band - 2, band * 0.72));
  const every = Math.max(1, Math.ceil(52 / band));
  const at = hover ?? picked;

  const move = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - M.l) / band);
    setHover(i >= 0 && i < rows.length ? i : null);
  };
  const key = (e) => {
    const i = hover ?? picked ?? rows.length - 1;
    if (e.key === 'ArrowLeft') setHover(Math.max(0, i - 1));
    else if (e.key === 'ArrowRight') setHover(Math.min(rows.length - 1, i + 1));
    else if ((e.key === 'Enter' || e.key === ' ') && onPick) onPick(i);
    else if (e.key === 'Escape') setHover(null);
    else return;
    e.preventDefault();
  };

  const marks = [];
  if (line) {
    series.forEach((s, si) => {
      if (!shown[si]) return;
      const pts = rows.map((r, i) => (r.values[si] == null ? null : [cx(i), y(r.values[si])]));
      let d = '';
      let pen = false;
      for (const p of pts) {
        if (!p) {
          pen = false;
          continue;
        }
        d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`;
        pen = true;
      }
      const first = pts.findIndex(Boolean);
      const last = pts.findLastIndex(Boolean);
      if (series.length === 1 && first >= 0 && pts.slice(first, last + 1).every(Boolean))
        marks.push(html`<path class="wash" d=${`${d}L${pts[last][0]},${base}L${pts[first][0]},${base}Z`} style=${{ fill: s.color }} />`);
      marks.push(html`<path class="stroke" d=${d} style=${{ stroke: s.color }} />`);
      if (at != null && pts[at])
        marks.push(html`<circle class="dot" cx=${pts[at][0]} cy=${pts[at][1]} r="4.5" style=${{ fill: s.color }} />`);
    });
  } else {
    rows.forEach((r, i) => {
      const x = cx(i) - bw / 2;
      const dim = hover != null && hover !== i ? ' dim' : '';
      if (stacked) {
        let acc = 0;
        const v = vals(r);
        const lastOn = v.findLastIndex((n) => n > 0);
        v.forEach((n, si) => {
          if (!n) return;
          const yb = y(acc) - (acc > 0 ? 2 : 0);
          acc += n;
          marks.push(html`<path class=${`col${dim}`} d=${bar(x, bw, y(acc), yb, si === lastOn)} style=${{ fill: series[si].color }} />`);
        });
      } else {
        const v = vals(r);
        const n = shown.filter(Boolean).length;
        const sw = n > 1 ? Math.max(2, (bw - 2 * (n - 1)) / n) : bw;
        let k = 0;
        v.forEach((n2, si) => {
          if (!shown[si]) return;
          marks.push(
            html`<path class=${`col${dim}`} d=${bar(x + k * (sw + 2), sw, y(n2), base, true)} style=${{ fill: series[si].color }} />`,
          );
          k++;
        });
      }
    });
  }

  const tipRow = hover != null ? rows[hover] : null;
  const tipLeft = hover != null ? Math.min(Math.max(cx(hover), 90), w - 90) : 0;
  return html`
    <div class="chart">
      ${legend && html`<${Legend} series=${series} hidden=${hidden} onToggle=${toggle} line=${line} />`}
      <div
        class="plot"
        ref=${box}
        tabindex="0"
        role="img"
        aria-label=${`${series.map((s) => s.name).join(', ')}: ${rows.length} points, ${rows[0]?.label ?? ''} to ${rows.at(-1)?.label ?? ''}. Arrow keys read each.`}
        onPointerMove=${move}
        onPointerLeave=${() => setHover(null)}
        onClick=${() => onPick && hover != null && onPick(hover)}
        onKeyDown=${key}
        onBlur=${() => setHover(null)}
        style=${{ height: `${height}px`, cursor: onPick ? 'pointer' : 'crosshair' }}
      >
        <svg width=${w} height=${height} aria-hidden="true">
          ${ys.map(
            (t) => html`<g key=${`y${t}`}>
              <line class="gl" x1=${M.l} x2=${w - M.r} y1=${y(t)} y2=${y(t)} />
              <text class="tick" x=${M.l - 6} y=${y(t) + 4} text-anchor="end">${yfmt(t)}</text>
            </g>`,
          )}
          ${hover != null && html`<rect class="band" x=${M.l + band * hover} y=${M.t} width=${band} height=${ih} />`}
          ${picked != null && html`<rect class="picked" x=${cx(picked) - band / 2} y=${M.t} width=${band} height=${ih} />`}
          <g class=${line ? 'lines' : 'bars'} style=${{ transformOrigin: `0 ${base}px` }}>${marks}</g>
          ${rows.map((r, i) =>
            (rows.length - 1 - i) % every === 0
              ? html`<text key=${`x${i}`} class=${`tick ${at === i ? 'on' : ''}`} x=${cx(i)} y=${height - 6} text-anchor="middle">${r.short}</text>`
              : null,
          )}
        </svg>
        ${
          tipRow &&
          html`<div class="tip" style=${{ left: `${tipLeft}px` }}>
          <div class="tip-h">${tipRow.label}</div>
          ${series.map((s, si) =>
            shown[si]
              ? html`<div class="tip-r"><i style=${{ background: s.color }}></i><b>${tipRow.values[si] == null ? '—' : fmt(tipRow.values[si])}</b><span>${s.name}</span></div>`
              : null,
          )}
          ${tipRow.note && html`<div class="tip-n">${tipRow.note}</div>`}
          ${pickNote && html`<div class="tip-n">${pickNote}</div>`}
        </div>`
        }
      </div>
      ${note && html`<p class="hint chart-note">${note}</p>`}
    </div>
  `;
}

export function Spark({ values, color = 'var(--accent-bright)' }) {
  const counted = values.map((n) => n != null);
  const v = values.slice(counted.indexOf(true), counted.lastIndexOf(true) + 1);
  if (v.length < 2) return null;
  const known = v.filter((n) => n != null);
  const max = Math.max(...known);
  const min = Math.min(0, ...known);
  const span = max - min || 1;
  const runs = [[]];
  v.forEach((n, i) => {
    if (n == null) runs.push([]);
    else runs.at(-1).push([((i / (v.length - 1)) * 100).toFixed(2), (30 - ((n - min) / span) * 28).toFixed(2)]);
  });
  const lines = runs
    .filter((run) => run.length)
    .map((run) => ({ from: run[0][0], to: run.at(-1)[0], pts: run.map((p) => p.join()).join('L') }));
  return html`<svg class="spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
    <path class="wash" d=${lines.map((l) => `M${l.from},32L${l.pts}L${l.to},32Z`).join('')} style=${{ fill: color }} />
    <path class="stroke" d=${lines.map((l) => `M${l.pts}${l.from === l.to ? 'h0' : ''}`).join('')} style=${{ stroke: color }} />
  </svg>`;
}

export const Meter = ({ n, max, color }) =>
  html`<span class="meter" aria-hidden="true"><i style=${{ width: `${max > 0 ? Math.max(1.5, (n / max) * 100) : 0}%`, background: color }}></i></span>`;

export const Diverge = ({ n, max }) => {
  const share = max > 0 && n != null ? Math.min(1, Math.abs(n) / max) * 50 : 0;
  return html`<span class="diverge" aria-hidden="true"><i class=${n > 0 ? 'late' : 'early'} style=${{
    width: `${share}%`,
    left: n > 0 ? '50%' : `${50 - share}%`,
  }}></i></span>`;
};

export function Stack({ parts }) {
  const total = parts.reduce((t, p) => t + p.n, 0) || 1;
  const [hover, setHover] = useState(null);
  return html`<div class="stack" onPointerLeave=${() => setHover(null)}>
    ${parts.map(
      (p, i) => html`<span
        class=${hover != null && hover !== i ? 'dim' : ''}
        style=${{ flexGrow: p.n, background: p.color }}
        title=${`${p.name}: ${num(p.n)} (${Math.round((p.n / total) * 100)}%)`}
        onPointerEnter=${() => setHover(i)}
      ></span>`,
    )}
  </div>`;
}
