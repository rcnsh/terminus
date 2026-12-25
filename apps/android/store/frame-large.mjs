import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SKIES, chrome, head, panoramaScript, shoot } from './frame.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fonts = join(here, '../../web/public/assets/fonts');
const SCALE = 4 / 3;

const SLIDES = [
  {
    file: '1-leave-by',
    sky: 'dawn',
    en: { head: 'Know when to|{leave for class}', sub: 'Your trip on one side, your day on the other.' },
    zh: { head: '{什么时候出发}，|一看就知道', sub: '一边是这趟行程，一边是你的一天。' },
  },
  {
    file: '2-map',
    sky: 'golden',
    en: { head: 'Every bus,|{live on the map}', sub: 'Pick a service to see its line, its stops and its buses.' },
    zh: { head: '每辆巴士，|{地图上实时看}', sub: '选一条线路，看它的路线、车站和巴士。' },
  },
  {
    file: '3-stops',
    sky: 'dusk',
    en: { head: 'What’s coming|{at your stop}', sub: 'Pin your stops: every service’s next buses, live.' },
    zh: { head: '{你的车站}，|下一班什么时候到', sub: '固定常用的车站，看每条线路的下一班巴士，实时到站。' },
  },
  {
    file: '4-line',
    sky: 'night',
    en: { head: 'Every bus|{along its line}', sub: 'Open a service to see where each of its buses is.' },
    zh: { head: '{每条线路}，|巴士开到哪了', sub: '打开一条线路，看它的每辆巴士开到了哪一站。' },
  },
];

export const SETS = {
  tablet: {
    W: 1920,
    H: 1080,
    capture: [2560, 1600],
    top: 236,
    screenW: 1264,
    bezel: 22,
    radius: 46,
    oneLine: true,
    words: { top: 52, h1: 70, h1zh: 66, sub: 30, subzh: 29, gap: 14 },
    scenery: 0.75,
  },
  fold: {
    W: 1080,
    H: 1920,
    capture: [2076, 2152],
    top: 476,
    screenW: 960,
    bezel: 18,
    radius: 46,
    oneLine: false,
    words: { top: 96, h1: 88, h1zh: 84, sub: 37, subzh: 36, gap: 24 },
    scenery: 1,
  },
};

const captureOf = (name, lang, slide) => join(here, 'captures', name, lang, `${slide.file}.png`);

const TOWERS = [
  [0.06, 46, 70],
  [0.96, 60, 96],
  [1.04, 34, 58],
  [1.9, 50, 80],
  [2.55, 70, 110],
  [2.62, 36, 64],
  [3.4, 54, 84],
];
const TREES = [
  [0.06, 3.4],
  [0.94, 2.6],
  [1.06, 3.2],
  [1.95, 3],
  [2.08, 2.4],
  [2.9, 2.8],
  [3.08, 3.6],
  [3.95, 3],
];

function panorama(set, device) {
  return panoramaScript({
    skies: SLIDES.map((sl) => SKIES[sl.sky]),
    W: set.W,
    H: set.H,
    s: set.scenery,
    clear: [
      [-1, set.words.top + 260 * set.scenery, 40, set.W - 40],
      [device.top - 30, set.H, device.left - 30, device.left + device.width + 30],
    ],
    towers: TOWERS.map(([f, w, h]) => [f * set.W, w, h]),
    trees: TREES.map(([f, k]) => [f * set.W, k]),
    dayBus: 1,
  });
}

export function page(set, name, index, lang) {
  const slide = SLIDES[index];
  const k = SKIES[slide.sky];
  const words = slide[lang];
  const zh = lang === 'zh';
  const ink = k.dark ? '#f5f3f0' : '#1c1917';
  const muted = k.dark ? 'rgba(245,243,240,0.8)' : 'rgba(28,25,23,0.72)';
  const accent = k.dark ? '#fb923c' : '#9a3412';
  const face = zh ? `'PingFang SC', 'Hiragino Sans GB', sans-serif` : `'Space Grotesk', sans-serif`;
  const body = zh ? `'PingFang SC', 'Hiragino Sans GB', sans-serif` : `'Inter', sans-serif`;
  const [cw, ch] = set.capture;
  const sw = set.screenW;
  const sh = Math.round((sw * ch) / cw);
  const dw = sw + 2 * set.bezel;
  const left = Math.round(set.W / 2 - dw / 2);
  const device = { top: set.top, left, width: dw };
  const line = set.oneLine ? words.head.replace('|', zh ? '' : ' ') : words.head;
  const devices = SLIDES.map((s, i) => {
    return `<div class="device" style="left:${i * set.W + left}px"><div class="screen"><img src="${pathToFileURL(captureOf(name, lang, s))}"></div></div>`;
  }).join('');
  const w = set.words;
  const crease =
    name === 'fold'
      ? `.screen::after { content: ''; position: absolute; top: 0; bottom: 0; left: 50%; width: 10px; margin-left: -5px; background: linear-gradient(90deg, rgba(0,0,0,0), rgba(0,0,0,0.05) 40%, rgba(255,255,255,0.06) 60%, rgba(0,0,0,0)); }`
      : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: 'Space Grotesk'; font-weight: 300 700; src: url('${pathToFileURL(join(fonts, 'space-grotesk-latin.woff2'))}') format('woff2'); }
    @font-face { font-family: 'Inter'; font-weight: 100 900; src: url('${pathToFileURL(join(fonts, 'inter-latin.woff2'))}') format('woff2'); }
    html, body { margin: 0; width: ${set.W}px; height: ${set.H}px; overflow: hidden; position: relative; }
    .world { position: absolute; top: 0; left: -${index * set.W}px; width: ${set.W * SLIDES.length}px; height: ${set.H}px; }
    #pano { position: absolute; top: 0; left: 0; width: ${set.W * SLIDES.length}px; height: ${set.H}px; }
    .words { position: absolute; top: ${w.top}px; left: 56px; right: 56px; text-align: center; color: ${ink}; }
    h1 { font-family: ${face}; font-weight: 700; font-size: ${zh ? w.h1zh : w.h1}px; line-height: 1.08; letter-spacing: ${zh ? '0.01em' : '-0.025em'}; margin: 0; }
    h1 em { font-style: normal; color: ${accent}; }
    p { font-family: ${body}; font-weight: 500; font-size: ${zh ? w.subzh : w.sub}px; line-height: 1.35; color: ${muted}; margin: ${w.gap}px auto 0; max-width: 940px; text-wrap: pretty; }
    .device { position: absolute; top: ${set.top}px; width: ${sw}px; padding: ${set.bezel}px; border-radius: ${set.radius}px;
      background: linear-gradient(145deg, #3a3a3e, #121214 45%, #26262a); box-shadow: 0 0 0 2px rgba(255,255,255,0.10) inset, 0 40px 80px rgba(10,12,30,0.35), 0 12px 30px rgba(10,12,30,0.22); }
    .screen { position: relative; width: ${sw}px; height: ${sh}px; border-radius: ${set.radius - set.bezel}px; overflow: hidden; background: #000; line-height: 0; }
    .screen > img { width: ${sw}px; height: ${sh}px; display: block; }
    ${crease}
  </style></head><body>
    <div class="world"><canvas id="pano" width="${Math.round(set.W * SLIDES.length * SCALE)}" height="${Math.round(set.H * SCALE)}"></canvas>${devices}</div>
    <div class="words"><h1>${head(line)}</h1><p>${words.sub}</p></div>
    <script>document.getElementById('pano').getContext('2d').scale(${SCALE}, ${SCALE});${panorama(set, device)}</script>
  </body></html>`;
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [onlySet, onlySlide] = process.argv.slice(2);
  const drawn = SLIDES.filter((slide) => !onlySlide || slide.file === onlySlide);
  const missing = Object.keys(SETS)
    .filter((name) => !onlySet || onlySet === name)
    .flatMap((name) => ['en', 'zh'].flatMap((lang) => drawn.map((slide) => captureOf(name, lang, slide))))
    .filter((shot) => !existsSync(shot));
  if (missing.length) {
    console.error(`Nothing was drawn: ${missing.length} captures to frame are missing.\n${missing.join('\n')}`);
    process.exit(1);
  }
  const bin = chrome();
  const tmp = mkdtempSync(join(tmpdir(), 'terminus-frames-'));
  try {
    for (const [name, set] of Object.entries(SETS)) {
      if (onlySet && onlySet !== name) continue;
      SLIDES.forEach((slide, index) => {
        if (onlySlide && slide.file !== onlySlide) return;
        for (const lang of ['en', 'zh']) {
          const outDir = join(here, 'screenshots', name, lang === 'en' ? '' : 'zh');
          mkdirSync(outDir, { recursive: true });
          const html = join(tmp, `${name}-${lang}-${slide.file}.html`);
          writeFileSync(html, page(set, name, index, lang));
          const out = join(outDir, `${slide.file}.png`);
          shoot(bin, html, out, set.W, set.H, SCALE);
          console.log(`wrote ${out}`);
        }
      });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
