import { AsyncLocalStorage } from 'node:async_hooks';

import { onlyCookie } from './cookies.ts';

export type Lang = 'en' | 'zh';
export type LangPref = Lang | 'auto';
export const LANG_PREFS: readonly LangPref[] = ['auto', 'en', 'zh'];

const store = new AsyncLocalStorage<{ lang: Lang }>();

export function withLang<T>(lang: Lang, fn: () => T): T {
  return store.run({ lang }, fn);
}

export function lang(): Lang {
  return store.getStore()?.lang ?? 'en';
}

export function useProfileLang(pref: LangPref | undefined): void {
  const s = store.getStore();
  if (s && pref && pref !== 'auto') s.lang = pref;
}

export function useSavedLang(pref: LangPref, req: Request): void {
  const s = store.getStore();
  if (s) s.lang = pref === 'auto' ? langOfRequest(req) : pref;
}

export function langFromHeader(header: string | null | undefined): Lang {
  if (!header) return 'en';
  const tags = header
    .split(',')
    .map((part, i) => {
      const [tag, ...params] = part.trim().toLowerCase().split(';');
      const q = params.map((p) => /^\s*q=([0-9.]+)\s*$/.exec(p)?.[1]).find(Boolean);
      return { tag: tag.trim(), q: q === undefined ? 1 : Number(q), i };
    })
    .filter((t) => t.tag && t.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const t of tags) {
    if (t.tag === 'zh' || t.tag.startsWith('zh-')) return 'zh';
    if (t.tag === 'en' || t.tag.startsWith('en-')) return 'en';
  }
  return 'en';
}

export function langOfRequest(req: Request): Lang {
  const q = new URL(req.url).searchParams.get('lang');
  if (q === 'en' || q === 'zh') return q;
  const c = onlyCookie(req.headers.get('cookie'), 'terminus-lang');
  if (c === 'en' || c === 'zh') return c;
  return langFromHeader(req.headers.get('accept-language'));
}

type Fn<A extends unknown[]> = (...a: A) => string;

const classes = (n: number): string => `${n} ${n === 1 ? 'class' : 'classes'}`;

const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const en = {
  now: 'now',
  oneMin: '1 min',
  nMin: ((n: number) => `${n} min`) as Fn<[number]>,
  approx: ((s: string) => `~${s}`) as Fn<[string]>,
  noTimes: 'no times',
  staleLabel: ((svc: string, eta: string, ageMin: number) => `${svc} · ${eta} (${ageMin < 1 ? '<1' : ageMin} min ago)`) as Fn<
    [string, string, number]
  >,

  crossRoad: 'cross the road',
  walkToStop: ((t: string) => `${t} walk`) as Fn<[string]>,
  shortWalk: 'short walk',
  rightHere: 'right here',
  offAt: ((stop: string) => `off at ${stop}`) as Fn<[string]>,
  changeTo: ((stop: string, svc: string) => `change at ${stop} to ${svc}`) as Fn<[string, string]>,
  changeAcross: ((stop: string, svc: string) => `change at ${stop} to ${svc} across the road`) as Fn<[string, string]>,
  changeCap: ((stop: string) => `Change at ${stop}`) as Fn<[string]>,
  changeCapTo: ((stop: string, svc: string) => `Change at ${stop} to ${svc}`) as Fn<[string, string]>,
  changeCapAt: ((stop: string, t: string, svc: string) => `Change at ${stop} ${t} to ${svc}`) as Fn<[string, string, string]>,
  changeAtTime: ((stop: string, t: string, svc: string) => `change at ${stop} ${t} to ${svc}`) as Fn<[string, string, string]>,
  andChange: ((stop: string, svc: string) => `, change at ${stop} to ${svc}`) as Fn<[string, string]>,
  changeLine: ((stop: string, svc: string, t: string) => `change at ${stop} to the ${t} ${svc}`) as Fn<[string, string, string]>,
  rideThen: ((t: string, svc: string) => `${t}, then ${svc}`) as Fn<[string, string]>,
  waitFor: ((t: string) => `${t} wait`) as Fn<[string]>,
  thenAt: ((svc: string, t: string, stop: string) => `Then ${svc} at ${t} from ${stop}`) as Fn<[string, string, string]>,
  thenFrom: ((svc: string, stop: string) => `Then ${svc} from ${stop}`) as Fn<[string, string]>,
  destStops: ((dest: string, n: number) => `${dest}, ${n} stop${n === 1 ? '' : 's'}`) as Fn<[string, number]>,
  destIn: ((dest: string, t: string) => `${dest} in ~${t}`) as Fn<[string, string]>,
  atDest: ((dest: string) => `at ${dest}`) as Fn<[string]>,
  walkingAll: ((t: string) => `walking ${t}`) as Fn<[string]>,
  crowdLow: 'crowding: low',
  crowdMedium: 'crowding: medium',
  crowdHigh: 'crowding: high',
  directionUnconfirmed: 'direction unconfirmed',
  minOld: ((n: number) => (n < 1 ? 'under a minute old' : `${n} min old`)) as Fn<[number]>,
  estimated: 'estimated',
  publicBus: 'public bus',
  liveUnavailable: 'live times unavailable',

  noBuses: 'No buses running',
  walkLabel: ((t: string) => `Walk · ${t}`) as Fn<[string]>,
  walkHeadline: ((t: string) => `Walk ${t}`) as Fn<[string]>,
  walkDirections: ((place: string) => `Walking directions to ${place}`) as Fn<[string]>,
  stopNear: ((place: string) => `Find a stop near ${place}`) as Fn<[string]>,
  noBusWalk: ((t: string) => `No bus · walk ${t}`) as Fn<[string]>,
  servicesEnded: 'Services ended for the night',
  noBusThere: 'No bus goes there from here',
  noBusWalkTo: ((t: string, dest: string | null) => `No bus goes there · ${t} walk to ${dest ?? 'there'}`) as Fn<[string, string | null]>,
  isAWalk: ((dest: string | null, t: string) => `${dest ?? 'It'} is a ${t} walk`) as Fn<[string | null, string]>,
  endedWalkTo: ((t: string, dest: string | null) => `Services ended · ${t} walk to ${dest ?? 'there'}`) as Fn<[string, string | null]>,
  busNoLive: ((svc: string) => `${svc} has no live times`) as Fn<[string]>,
  busWouldBe: ((svc: string, t: string) => `${svc} would be ${t}`) as Fn<[string, string]>,
  onFootTo: ((dest: string) => `On foot to ${dest}`) as Fn<[string]>,
  fasterOnFoot: 'Faster on foot',
  fromStop: ((stop: string) => `from ${stop}`) as Fn<[string]>,

  thenMin: ((times: string) => `then ${times} min`) as Fn<[string]>,
  towardsOne: ((stop: string) => `to ${stop}`) as Fn<[string]>,
  towardsTwo: ((next: string, end: string) => `to ${next}, ${end}`) as Fn<[string, string]>,
  endsHere: 'Ends here',
  viaTo: ((places: string) => `to ${places}`) as Fn<[string]>,
  loopVia: ((place: string) => `via ${place}`) as Fn<[string]>,

  lineLoop: ((stop: string) => `Loop from ${stop}`) as Fn<[string]>,
  lineEnds: ((from: string, to: string) => `${from} to ${to}`) as Fn<[string, string]>,
  busesOut: ((n: number) => `${n} out`) as Fn<[number]>,
  noneOut: 'None out',

  clock12: ((hm: string, pm: boolean) => `${hm}\u00a0${pm ? 'PM' : 'AM'}`) as Fn<[string, boolean]>,
  earlyBy: ((n: number) => `${n} min early`) as Fn<[number]>,
  justInTime: 'just in time',
  lateBy: ((n: number) => `~${n} min late`) as Fn<[number]>,

  crowdLowCap: 'Crowding: low',
  crowdMediumCap: 'Crowding: medium',
  crowdHighCap: 'Crowding: high',
  qualityScheduled: 'Estimated time',
  qualityStale: 'Live times are a few minutes old',
  qualityUnknown: 'No live data',
  feedDown: ((since: string) => `NUS's live bus times have been down since ${since}.`) as Fn<[string]>,
  termSoonTitle: ((term: string, date: string) => `${term} starts ${date}`) as Fn<[string, string]>,
  termSoonBody: 'Import your new timetable from NUSMods, so your plans are right from the first day.',
  estimateNote: 'Estimated',
  busAt: ((svc: string, t: string) => `${svc} at ${t}`) as Fn<[string, string]>,
  leaveBy: ((t: string) => `Leave by ${t}`) as Fn<[string]>,
  leaveNow: 'Leave now',
  leaveVia: ((t: string | null, svc: string, stop: string, off: string | null) =>
    `catch the ${t ? `${t} ` : ''}${svc} at ${stop}${off ? `, off at ${off}` : ''}`) as Fn<[string | null, string, string, string | null]>,
  catchBus: ((t: string | null, svc: string, stop: string, off: string | null) =>
    `Catch the ${t ? `${t} ` : ''}${svc} at ${stop}${off ? `, off at ${off}` : ''}`) as Fn<[string | null, string, string, string | null]>,
  walkThere: 'Walk there',
  arrive: ((t: string, slack: string) => `Arrive ${t} · ${slack}`) as Fn<[string, string]>,
  arriveLower: ((t: string, slack: string) => `arrive ${t} · ${slack}`) as Fn<[string, string]>,
  catchLine: ((c: string, t: string, slack: string) => `${c} · arrive ${t}, ${slack}`) as Fn<[string, string, string]>,
  phaseDue: 'Time to get going',
  phaseHeading: 'On your way',
  phaseWaiting: 'At the stop',
  phaseRiding: 'On the bus',
  phaseMissed: "Missed it. Here's the next way there.",
  pushTitle: 'Your trip',
  pushOpen: 'Open terminus for the latest on your trip.',
  phaseGone: "If you missed it, here's the next way there.",
  svcFrom: ((svc: string, stop: string) => `${svc} from ${stop}`) as Fn<[string, string]>,
  walk: 'walk',
  leaveGlance: ((t: string) => `Leave ${t}`) as Fn<[string]>,
  leaveGlanceShort: ((t: string) => `By ${t}`) as Fn<[string]>,
  svcAtStop: ((svc: string, t: string | null, stop: string) => `${svc} ${t ? `${t} ` : ''}at ${stop}`) as Fn<
    [string, string | null, string]
  >,
  walkThereNow: 'Walk there now',
  walkNow: 'Walk now',
  missedIt: 'Missed it',
  busLeft: ((t: string) => `The ${t} has left`) as Fn<[string]>,
  missedLine: ((missed: string, next: string, late: string | null) => `${missed} · next ${next}${late ? `, ${late}` : ''}`) as Fn<
    [string, string, string | null]
  >,
  onThe: ((svc: string) => `On the ${svc}`) as Fn<[string]>,
  offAtTime: ((stop: string, t: string) => `off at ${stop} ${t}`) as Fn<[string, string]>,
  yourStop: 'your stop',
  offGlance: ((t: string) => `Off ${t}`) as Fn<[string]>,
  fromGlance: ((t: string) => `From ${t}`) as Fn<[string]>,
  doneToday: 'Done today',
  setUp: 'Set up',
  noTrips: 'No trips',
  needsStop: 'Needs a stop',
  online: 'Online',
  venueTba: 'Venue TBA',
  home: 'Home',
  currentLocation: 'Current location',
  locate: 'Turn on location',
  locateGlance: 'Use location',
  locateHome: 'We need your starting point to find the way home.',
  youreThere: "You're there",
  notGoing: 'Not going',
  earlierBus: 'Earlier bus',
  laterBus: 'Later bus',
  bestBus: 'Best bus',
  busRecommended: 'Recommended',
  busSelected: 'Selected',
  busEarlier: 'Earlier',
  busLater: 'Later',
  useRecommendation: 'Use recommendation',
  yourChoice: 'Your choice',
  notOnCampus: 'Not on campus today',
  backOnCampus: 'Back on campus',
  undoHome: 'Undo: going home',
  undoTo: ((label: string) => `Undo: going to ${label}`) as Fn<[string]>,
  undoTrip: 'Undo: not going',
  landmarkKind: ((kind: string) => kind) as Fn<[string]>,
  headClass: ((label: string) => `Next class · ${label}`) as Fn<[string]>,
  headHome: 'Heading home',
  headPlace: ((label: string) => (label === 'Home' ? 'Heading home' : `Going to ${label}`)) as Fn<[string]>,
  journeyTo: ((dest: string) => (dest === 'Home' ? 'Heading home' : `To ${dest}`)) as Fn<[string]>,
  startsShort: ((t: string) => `starts ${t}`) as Fn<[string]>,
  thereBy: ((t: string) => `arrive by ${t}`) as Fn<[string]>,
  byTime: ((t: string) => `by ${t}`) as Fn<[string]>,
  arriveCap: ((t: string) => `Arrive ${t}`) as Fn<[string]>,
  rideFor: ((t: string) => `${t} ride`) as Fn<[string]>,
  walkFrom: ((t: string, stop: string) => `${t} walk from ${stop}`) as Fn<[string, string]>,
  walkToPlace: ((place: string) => `Walk to ${place}`) as Fn<[string]>,
  atStop: ((stop: string) => `at ${stop}`) as Fn<[string]>,
  busTime: ((svc: string, t: string) => `${svc} ${t}`) as Fn<[string, string]>,

  dayStarts: ((t: string) => `Day starts ${t}`) as Fn<[string]>,
  doneForToday: 'Done for today',
  timetableFor: ((term: string) => `Your timetable is for ${term} · import this semester's in Settings`) as Fn<[string]>,
  noTripsComing: 'No campus trips coming up',
  nothingOnTimetable: 'Nothing on your timetable',
  today: 'today',
  tomorrow: 'tomorrow',
  dayNames: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as readonly string[],
  shortDate: ((dow: number, date: number, month: number) =>
    `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow]} ${date} ${monthNames[month]}`) as Fn<[number, number, number]>,
  nextClass: ((off: string | null, label: string, when: string, t: string) =>
    `${off ? `${off} · ` : ''}Next: ${label}, ${when} ${t}`) as Fn<[string | null, string, string, string]>,
  upcomingToday: 'Today',
  upcomingTomorrow: ((dow: number) => `Tomorrow · ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow]}`) as Fn<[number]>,
  classAt: ((name: string, t: string) => `${name} at ${t}`) as Fn<[string, string]>,
  atVenueGetOff: ((venue: string, stop: string) => `At ${venue} · get off at ${stop}`) as Fn<[string, string]>,
  termSem: ((n: number, ay: string) => `Sem ${n} ${ay}`) as Fn<[number, string]>,
  termSpecial: ((roman: string, ay: string) => `Special Term ${roman} ${ay}`) as Fn<[string, string]>,
  recessWeek: 'Recess week',
  readingWeek: 'Reading week',
  exams: 'Exams',
  vacation: 'Vacation',
  holiday: ((name: string) => name) as Fn<[string]>,

  youreHome: "You're home",
  noTimetableYet: 'No timetable yet',
  chooseStopsHint: 'Add stops for your classes in Settings → Timetable.',
  classNeedsStop: ((module: string) => `${module} needs a stop`) as Fn<[string]>,
  chooseAStop: 'Choose a stop',
  chooseForHybrid: 'Choose where to get off for your hybrid class.',
  chooseForVenue: ((venue: string) => `Choose where to get off for ${venue}.`) as Fn<[string]>,
  dayTime: ((dow: number, t: string) => `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow]} · ${t}`) as Fn<[number, string]>,
  noMoreTripsToday: 'No more campus trips today',
  noTripsToday: 'No campus trips today',
  addTimetableHint: 'Add your timetable in Settings. Buses near you are under Nearby.',
  chooseStart: 'Choose a starting point',
  chooseStartHint: 'Search for a stop, building or room, or turn on location',
  addHomeStop: 'Add a home stop',
  addHomeStopHint: 'Pick where your day starts in Settings, or turn on location',
  lastBus: ((svc: string, stop: string, n: number) => `Last ${svc} from ${stop} in ${n} min`) as Fn<[string, string, number]>,
  offAtCap: ((stop: string) => `Off at ${stop}`) as Fn<[string]>,
  arriveAt: ((t: string) => `arrive ${t}`) as Fn<[string]>,
  atPlace: ((label: string) => `At ${label}`) as Fn<[string]>,
  startsAt: ((label: string, t: string) => `${label} starts ${t}`) as Fn<[string, string]>,
  endsAt: ((label: string, t: string) => `${label} ends at ${t}`) as Fn<[string, string]>,
  leaveBeforeEnd: ((t: string) => `You'd need to leave ${t} before the end.`) as Fn<[string]>,
  unmappedWalk: 'No walking route here',
  chooseNearStop: 'Try a nearby stop',
  nearHome: 'Near home',
  nearHomeStop: ((stop: string) => `Near home · ${stop}`) as Fn<[string]>,
  locationUnavailable: 'Location unavailable',
  locationApproximate: 'Approximate location',
  noStartPoint: 'No start point',
  noStartPointHint: 'Turn on location, or pick a stop to start from',
  youreHere: "You're here",
  destIsAt: ((dest: string, stop: string) => `${dest} is at ${stop}`) as Fn<[string, string]>,
  youreAt: ((stop: string) => `You're at ${stop}`) as Fn<[string]>,
  arrivedAt: ((place: string) => `Arrived at ${place}`) as Fn<[string]>,
  arrivedHome: 'Arrived home',

  nusmodsNoAnswer: ((mods: string) => `NUSMods didn't respond for ${mods}. Nothing was changed. Try again in a minute.`) as Fn<[string]>,
  modsNoClasses: ((mods: string, many: boolean, term: string) => `${mods} ${many ? 'have' : 'has'} no classes in ${term}`) as Fn<
    [string, boolean, string]
  >,
  linkNoClasses: ((term: string) => `no classes in that link run in ${term}`) as Fn<[string]>,
  linkOutsideNetwork: 'no classes in this link are served by the NUS shuttle network',
  linkUnreadableWeeks: ((mods: string) => `the teaching weeks NUSMods gives for ${mods} cannot be read`) as Fn<[string]>,
  nothingImported: ((why: string) => `Nothing imported: ${why}. Your timetable was not changed.`) as Fn<[string]>,
  listAnd: ((rest: string, last: string) => `${rest} and ${last}`) as Fn<[string, string]>,
  classTime: ((dow: number, t: string) => `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow]} ${t}`) as Fn<[number, string]>,
  importReplaceTitle: 'Replace imported classes?',
  importReplace: 'Replace',
  importUpdateTitle: 'Update your timetable?',
  importUpdate: 'Update',
  importPartTitle: 'Import an incomplete timetable?',
  importAddTitle: ((n: number) => `Add ${classes(n)}?`) as Fn<[number]>,
  importNothingNew: 'Nothing new to import',
  importAction: 'Import',
  importMissing: ((n: number) => `${n} ${n === 1 ? 'module' : 'modules'} not found`) as Fn<[number]>,
  importNotFound: ((n: number) => `${classes(n)} not found`) as Fn<[number]>,
  importNotListed: ((names: string) => `NUSMods does not list ${names}`) as Fn<[string]>,
  importDropped: ((n: number) => `${classes(n)} cannot be saved`) as Fn<[number]>,
  importRemoves: ((n: number, term: string | null) => `Remove ${classes(n)}${term ? ` from ${term}` : ''}`) as Fn<[number, string | null]>,
  importChanges: ((n: number) => `Change ${classes(n)}`) as Fn<[number]>,
  importAdds: ((n: number) => `Add ${classes(n)}`) as Fn<[number]>,
  importNeedsStop: ((n: number) => `${classes(n)} ${n === 1 ? 'needs' : 'need'} a stop`) as Fn<[number]>,
  importOnline: ((n: number) => `${classes(n)} online`) as Fn<[number]>,
  noTripNeeded: 'No trip needed',
  importVenueTba: ((n: number) => `${classes(n)} with venue TBA`) as Fn<[number]>,
  importAgainForVenue: 'Import again when NUSMods has the venue',
  importOutside: ((n: number) => `${classes(n)} outside the shuttle network`) as Fn<[number]>,
  importLeftOut: 'Not added to your timetable',
  importKeeps: ((n: number) => `Keep ${classes(n)}`) as Fn<[number]>,
  importKeepsManual: ((n: number) => `Keep ${classes(n)} added by hand`) as Fn<[number]>,
  importWas: ((what: string) => `Was ${what}`) as Fn<[string]>,
  importOtherWeeks: 'In different weeks',
  importAndOtherWeeks: ((change: string) => `${change}, in different weeks`) as Fn<[string]>,
  importNowHasStop: 'Now has a stop',
  importNowNeedsStop: 'Now needs a stop',
  importSkipped: 'Skipped',
  savedClasses: ((n: number, term: string | null) => `${classes(n)}${term ? ` in ${term}` : ''}`) as Fn<[number, string | null]>,
  savedTrips: ((n: number) => `${n} campus ${n === 1 ? 'trip' : 'trips'}`) as Fn<[number]>,
  savedSkipped: ((n: number) => `${classes(n)} skipped`) as Fn<[number]>,
  classAtStop: ((module: string, stop: string) => `${module} at ${stop}`) as Fn<[string, string]>,
  andMore: ((list: string, n: number) => `${list} and ${n} more`) as Fn<[string, number]>,
  weekNumbers: ((weeks: string, many: boolean) => `${many ? 'Weeks' : 'Week'} ${weeks}`) as Fn<[string, boolean]>,
  weekDate: ((date: number, month: number) => `${date} ${monthNames[month]}`) as Fn<[number, number]>,
  weekDates: ((date: number, month: number, lastDate: number, lastMonth: number) =>
    `${date} ${monthNames[month]}–${lastDate} ${monthNames[lastMonth]}`) as Fn<[number, number, number, number]>,
  someWeeks: 'Some weeks',
  tooManyModules: ((n: number, max: number) => `that link has ${n} modules; the limit is ${max}`) as Fn<[number, number]>,
  notAModule: ((code: string) => `"${code}" is not a module code`) as Fn<[string]>,
  noteTooLong: ((n: number) => `keep the note under ${n} characters`) as Fn<[number]>,
  contactTooLong: ((n: number) => `keep the contact line to ${n} characters`) as Fn<[number]>,
  tooManyOnce: ((n: number) => `up to ${n} one-off trips at a time`) as Fn<[number]>,
  tooManyKeys: ((n: number) => `you can have ${n} keys; revoke one first`) as Fn<[number]>,
  tooManyWatches: ((n: number) => `you already have ${n} watches paired, the most there can be; remove one in Devices first`) as Fn<
    [number]
  >,
  tooManyDevices: ((n: number) => `that timetable is already on ${n} devices, the most there can be; remove one in Devices first`) as Fn<
    [number]
  >,
  needsKey: ((site: string) => `this needs an API key: create one at ${site}/account and send it as x-api-key`) as Fn<[string]>,
  signalKinds: ((kinds: string) => `kind is one of ${kinds}`) as Fn<[string]>,

  browserOn: ((browser: string, system: string) => `${browser} on ${system}`) as Fn<[string, string]>,
  aBrowser: 'Browser',
  anAndroidPhone: 'Android phone',
  aDevice: 'Device',
  mailFooter: 'terminus, NUS shuttle bus times. An independent student project, not affiliated with NUS.',
};

export type Msgs = typeof en;

const HAN = /[\u3400-\u9fff]/;
const LATIN = /[!-~]/;

function zs(parts: TemplateStringsArray, ...values: unknown[]): string {
  let out = '';
  const add = (piece: string) => {
    if (!piece) return;
    const a = out.slice(-1);
    const b = piece[0];
    if ((HAN.test(a) && LATIN.test(b)) || (LATIN.test(a) && HAN.test(b))) out += ' ';
    out += piece;
  };
  parts.forEach((part, i) => {
    add(part);
    if (i < values.length) add(String(values[i]));
  });
  return out;
}

const zhTo = (dest: string) => zs`到${dest}`;

const zhDays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const HOLIDAYS_ZH: Record<string, string> = {
  'Chinese New Year': '农历新年',
  'Christmas Day': '圣诞节',
  Deepavali: '屠妖节',
  'Good Friday': '耶稣受难日',
  'Hari Raya Haji': '哈芝节',
  'Hari Raya Puasa': '开斋节',
  'Labour Day': '劳动节',
  'National Day': '国庆日',
  "New Year's Day": '元旦',
  'Polling Day': '投票日',
  'Vesak Day': '卫塞节',
  'Well-Being Day': '身心健康日',
};

const zh: Msgs = {
  now: '现在',
  oneMin: '1 分钟',
  nMin: (n) => `${n} 分钟`,
  approx: (s) => `约 ${s}`,
  noTimes: '暂无时间',
  staleLabel: (svc, eta, ageMin) => `${svc} · ${eta}（${ageMin < 1 ? '不到 1' : ageMin} 分钟前）`,

  crossRoad: '过马路',
  walkToStop: (t) => zs`步行${t}`,
  shortWalk: '走几步',
  rightHere: '就在这里',
  offAt: (stop) => zs`在${stop}下车`,
  changeTo: (stop, svc) => zs`在${stop}换乘${svc}`,
  changeAcross: (stop, svc) => zs`在${stop}过马路换乘${svc}`,
  changeCap: (stop) => zs`在${stop}换乘`,
  changeCapTo: (stop, svc) => zs`在${stop}换乘${svc}`,
  changeCapAt: (stop, t, svc) => zs`${t}在${stop}换乘${svc}`,
  changeAtTime: (stop, t, svc) => zs`${t}在${stop}换乘${svc}`,
  andChange: (stop, svc) => zs`，在${stop}换乘${svc}`,
  changeLine: (stop, svc, t) => zs`在${stop}换乘${t}的${svc}`,
  rideThen: (t, svc) => zs`${t}，再换乘${svc}`,
  waitFor: (t) => zs`等${t}`,
  thenAt: (svc, t, stop) => zs`然后在${stop}搭${t}的${svc}`,
  thenFrom: (svc, stop) => zs`然后在${stop}搭${svc}`,
  destStops: (dest, n) => `${zhTo(dest)}，${n} 站`,
  destIn: (dest, t) => zs`约${t}${zhTo(dest)}`,
  atDest: (dest) => zhTo(dest),
  walkingAll: (t) => zs`步行要${t}`,
  crowdLow: '拥挤程度：低',
  crowdMedium: '拥挤程度：中',
  crowdHigh: '拥挤程度：高',
  directionUnconfirmed: '方向未确认',
  minOld: (n) => `${n < 1 ? '不到 1' : n} 分钟前的数据`,
  estimated: '估计',
  publicBus: '公共巴士',
  liveUnavailable: '暂无实时时间',

  noBuses: '没有巴士在运行',
  walkLabel: (t) => `步行 · ${t}`,
  walkHeadline: (t) => zs`步行${t}`,
  walkDirections: (place) => zs`到${place}的步行路线`,
  stopNear: (place) => zs`查找${place}附近的车站`,
  noBusWalk: (t) => zs`无巴士 · 步行${t}`,
  servicesEnded: '今晚已停运',
  noBusThere: '这里没有巴士前往目的地',
  noBusWalkTo: (t, dest) => (dest ? zs`没有巴士前往 · 步行${t}${zhTo(dest)}` : zs`没有巴士前往 · 步行${t}`),
  isAWalk: (dest, t) => (dest ? zs`步行${t}${zhTo(dest)}` : zs`步行${t}`),
  endedWalkTo: (t, dest) => (dest ? zs`已停运 · 步行${t}${zhTo(dest)}` : zs`已停运 · 步行${t}`),
  busNoLive: (svc) => zs`${svc}暂无实时时间`,
  busWouldBe: (svc, t) => zs`搭${svc}要${t}`,
  onFootTo: (dest) => (dest === '家' ? '步行回家' : zs`步行去${dest}`),
  fasterOnFoot: '走路更快',
  fromStop: (stop) => zs`从${stop}出发`,

  thenMin: (times) => zs`之后${times} 分钟`,
  towardsOne: (stop) => zs`开往${stop}`,
  towardsTwo: (next, end) => zs`经${next}，开往${end}`,
  endsHere: '本站为终点站',
  viaTo: (places) => zs`往${places}方向`,
  loopVia: (place) => zs`经${place}`,

  lineLoop: (stop) => zs`${stop}环线`,
  lineEnds: (from, to) => zs`${from}至${to}`,
  busesOut: (n) => `${n} 辆在路上`,
  noneOut: '暂无巴士',

  clock12: (hm, pm) => `${pm ? '下午' : '上午'}\u00a0${hm}`,
  earlyBy: (n) => `早到 ${n} 分钟`,
  justInTime: '刚好赶上',
  lateBy: (n) => `约迟到 ${n} 分钟`,

  crowdLowCap: '拥挤程度：低',
  crowdMediumCap: '拥挤程度：中',
  crowdHighCap: '拥挤程度：高',
  qualityScheduled: '估计时间',
  qualityStale: '实时时间已是几分钟前的',
  qualityUnknown: '没有实时数据',
  feedDown: (since) => zs`NUS 的实时巴士时间自${since}起无法获取。`,
  termSoonTitle: (term, date) => zs`${term}将于${date}开始`,
  termSoonBody: '从 NUSMods 导入新课表，让第一天起的行程安排都准确无误。',
  estimateNote: '估计时间',
  busAt: (svc, t) => zs`${t}的${svc}`,
  leaveBy: (t) => zs`${t}前出发`,
  leaveNow: '现在出发',
  leaveVia: (t, svc, stop, off) => zs`在${stop}搭${t ? zs`${t}的` : ''}${svc}${off ? zs`，在${off}下车` : ''}`,
  catchBus: (t, svc, stop, off) => zs`在${stop}搭${t ? zs`${t}的` : ''}${svc}${off ? zs`，在${off}下车` : ''}`,
  walkThere: '走过去',
  arrive: (t, slack) => zs`${t}到达 · ${slack}`,
  arriveLower: (t, slack) => zs`${t}到达 · ${slack}`,
  catchLine: (c, t, slack) => zs`${c} · ${t}到达，${slack}`,
  phaseDue: '该出发了',
  phaseHeading: '在路上',
  phaseWaiting: '在车站',
  phaseRiding: '在车上',
  phaseMissed: '错过了。还可以这样去。',
  pushTitle: '你的行程',
  pushOpen: '打开 terminus 查看行程的最新情况。',
  phaseGone: '如果错过了，还可以这样去。',
  svcFrom: (svc, stop) => zs`在${stop}搭${svc}`,
  walk: '步行',
  leaveGlance: (t) => zs`${t}出发`,
  leaveGlanceShort: (t) => zs`${t}走`,
  svcAtStop: (svc, t, stop) => zs`在${stop}搭${t ? zs`${t}的` : ''}${svc}`,
  walkThereNow: '现在走过去',
  walkNow: '现在走',
  missedIt: '错过了',
  busLeft: (t) => zs`${t}那班已开走`,
  missedLine: (missed, next, late) => zs`${missed} · 下一班${next}${late ? `，${late}` : ''}`,
  onThe: (svc) => zs`在${svc}上`,
  offAtTime: (stop, t) => zs`${t}在${stop}下车`,
  yourStop: '你的车站',
  offGlance: (t) => zs`${t}下车`,
  fromGlance: (t) => zs`${t}起`,
  doneToday: '今天结束',
  setUp: '去设置',
  noTrips: '没有行程',
  needsStop: '需要选择车站',
  online: '线上',
  venueTba: '地点待定',
  home: '家',
  currentLocation: '当前位置',
  locate: '打开定位',
  locateGlance: '打开定位',
  locateHome: '需要知道你的出发地点才能规划回家的路线。',
  youreThere: '已到达',
  notGoing: '不去了',
  earlierBus: '早一班',
  laterBus: '晚一班',
  bestBus: '最佳班次',
  busRecommended: '推荐',
  busSelected: '已选',
  busEarlier: '较早',
  busLater: '较晚',
  useRecommendation: '采用推荐',
  yourChoice: '你的选择',
  notOnCampus: '今天不在学校',
  backOnCampus: '回学校了',
  undoHome: '撤销：回家',
  undoTo: (label) => zs`撤销：去${label}`,
  undoTrip: '撤销：不去了',
  landmarkKind: (kind) => ({ 'Food court': '食阁' })[kind] ?? kind,
  headClass: (label) => `下一节课 · ${label}`,
  headHome: '回家',
  headPlace: (label) => (label === '家' ? '回家' : zs`去${label}`),
  journeyTo: (dest) => (dest === '家' ? '回家' : zs`去${dest}`),
  startsShort: (t) => zs`${t}开始`,
  thereBy: (t) => zs`${t}前到`,
  byTime: (t) => zs`${t}前出发`,
  arriveCap: (t) => zs`${t}到达`,
  rideFor: (t) => zs`乘车${t}`,
  walkFrom: (t, stop) => zs`从${stop}步行${t}`,
  walkToPlace: (place) => zs`步行到${place}`,
  atStop: (stop) => zs`在${stop}`,
  busTime: (svc, t) => zs`${t}的${svc}`,

  dayStarts: (t) => zs`一天从${t}开始`,
  doneForToday: '今天结束了',
  timetableFor: (term) => zs`你的课表是${term}的 · 请在设置中导入本学期的课表`,
  noTripsComing: '接下来没有校园行程',
  nothingOnTimetable: '课表上没有课',
  today: '今天',
  tomorrow: '明天',
  dayNames: zhDays,
  shortDate: (dow, date, month) => `${month + 1} 月 ${date} 日（${zhDays[dow].replace('星期', '周')}）`,
  nextClass: (off, label, when, t) => zs`${off ? `${off} · ` : ''}下一节：${label}，${when}${t}`,
  upcomingToday: '今天',
  upcomingTomorrow: (dow) => `明天 · ${zhDays[dow].replace('星期', '周')}`,
  classAt: (name, t) => zs`${name}，${t}开始`,
  atVenueGetOff: (venue, stop) => zs`在${venue} · 在${stop}下车`,
  termSem: (n, ay) => zs`${ay}第${n}学期`,
  termSpecial: (roman, ay) => zs`${ay}特别学期${roman}`,
  recessWeek: '休息周',
  readingWeek: '温书周',
  exams: '考试期间',
  vacation: '假期',
  holiday: (name) => {
    const observed = name.endsWith(' (Observed)');
    const base = observed ? name.slice(0, -' (Observed)'.length) : name;
    const zhName = HOLIDAYS_ZH[base] ?? base;
    return observed ? `${zhName}（补假）` : zhName;
  },

  youreHome: '你已到家',
  noTimetableYet: '还没有课表',
  chooseStopsHint: '请在“设置”→“课表”中为课程选择车站。',
  classNeedsStop: (module) => zs`${module}需要选择车站`,
  chooseAStop: '选择车站',
  chooseForHybrid: '为这节混合课选择下车的车站。',
  chooseForVenue: (venue) => zs`为${venue}选择下车的车站。`,
  dayTime: (dow, t) => `${zhDays[dow].replace('星期', '周')} · ${t}`,
  noMoreTripsToday: '今天没有其他校园行程了',
  noTripsToday: '今天没有校园行程',
  addTimetableHint: '在设置里添加课表。在“附近”里查看周围的巴士。',
  chooseStart: '选择出发地',
  chooseStartHint: '搜索车站、建筑或教室，或打开定位',
  addHomeStop: '添加家附近的车站',
  addHomeStopHint: '在设置里选择一天从哪里出发，或打开定位',
  lastBus: (svc, stop, n) => zs`${stop}的末班${svc}还有${n} 分钟`,
  offAtCap: (stop) => `在 ${stop} 下车`,
  arriveAt: (t) => zs`${t}到达`,
  atPlace: (label) => zs`在${label}`,
  startsAt: (label, t) => zs`${label} ${t}开始`,
  endsAt: (label, t) => zs`${label} ${t}结束`,
  leaveBeforeEnd: (t) => zs`需要在结束前${t}出发。`,
  unmappedWalk: '这里没有可用的步行路线',
  chooseNearStop: '请尝试附近的车站',
  nearHome: '家附近',
  nearHomeStop: (stop) => `家附近 · ${stop}`,
  locationUnavailable: '无法获取位置',
  locationApproximate: '只有大致位置',
  noStartPoint: '没有出发点',
  noStartPointHint: '打开定位，或选一个出发的车站',
  youreHere: '你已经在这里',
  destIsAt: (dest, stop) => zs`${dest}在${stop}`,
  youreAt: (stop) => zs`你在${stop}`,
  arrivedAt: (place) => zs`已到达${place}`,
  arrivedHome: '已到家',

  nusmodsNoAnswer: (mods) => zs`查询${mods}时 NUSMods 没有响应。没有做任何改动，请一分钟后再试。`,
  modsNoClasses: (mods, _many, term) => zs`${mods}在${term}没有课`,
  linkNoClasses: (term) => zs`这个链接里没有在${term}期间开设的课`,
  linkOutsideNetwork: '这个链接里没有可搭乘校车前往的课程',
  linkUnreadableWeeks: (mods) => zs`无法识别 NUSMods 上${mods}的上课周次`,
  nothingImported: (why) => `没有导入任何课：${why}。你的课表没有改动。`,
  listAnd: (rest, last) => zs`${rest}和${last}`,
  classTime: (dow, t) => `${zhDays[dow].replace('星期', '周')} ${t}`,
  importReplaceTitle: '替换已导入的课？',
  importReplace: '替换',
  importUpdateTitle: '更新课表？',
  importUpdate: '更新',
  importPartTitle: '导入不完整的课表？',
  importAddTitle: (n) => `添加 ${n} 节课？`,
  importNothingNew: '没有新内容可导入',
  importAction: '导入',
  importMissing: (n) => `找不到 ${n} 个模块`,
  importNotFound: (n) => `找不到 ${n} 节课`,
  importNotListed: (names) => zs`NUSMods 上没有${names}`,
  importDropped: (n) => `${n} 节课无法保存`,
  importRemoves: (n, term) => (term ? zs`移除${term}的 ${n} 节课` : `移除 ${n} 节课`),
  importChanges: (n) => `更改 ${n} 节课`,
  importAdds: (n) => `添加 ${n} 节课`,
  importNeedsStop: (n) => `${n} 节课需要选择车站`,
  importOnline: (n) => `${n} 节线上课`,
  noTripNeeded: '无需出行',
  importVenueTba: (n) => `${n} 节课地点待定`,
  importAgainForVenue: 'NUSMods 公布地点后请重新导入',
  importOutside: (n) => `${n} 节课不在校车路线范围内`,
  importLeftOut: '不会加入课表',
  importKeeps: (n) => `保留 ${n} 节课`,
  importKeepsManual: (n) => `保留 ${n} 节手动添加的课`,
  importWas: (what) => zs`原为${what}`,
  importOtherWeeks: '上课周次不同',
  importAndOtherWeeks: (change) => `${change}，上课周次不同`,
  importNowHasStop: '现在有车站了',
  importNowNeedsStop: '现在需要选择车站',
  importSkipped: '已跳过',
  savedClasses: (n, term) => (term ? zs`${term}共 ${n} 节课` : `共 ${n} 节课`),
  savedTrips: (n) => `${n} 个校园行程`,
  savedSkipped: (n) => `已跳过 ${n} 节课`,
  classAtStop: (module, stop) => zs`${module}在${stop}`,
  andMore: (list, n) => zs`${list}，另有 ${n} 节`,
  weekNumbers: (weeks) => `第 ${weeks} 周`,
  weekDate: (date, month) => `${month + 1} 月 ${date} 日`,
  weekDates: (date, month, lastDate, lastMonth) => `${month + 1} 月 ${date} 日至 ${lastMonth + 1} 月 ${lastDate} 日`,
  someWeeks: '部分周次',
  tooManyModules: (n, max) => `这个链接有 ${n} 个模块，最多 ${max} 个`,
  notAModule: (code) => `“${code}”不是模块代码`,
  noteTooLong: (n) => `说明请少于 ${n} 个字符`,
  contactTooLong: (n) => `联系方式最多 ${n} 个字符`,
  tooManyOnce: (n) => `一次最多 ${n} 个单次行程`,
  tooManyKeys: (n) => `最多只能有 ${n} 个密钥，请先停用一个`,
  tooManyWatches: (n) => `已经配对了 ${n} 块手表，达到上限；请先在“设备”里移除一块`,
  tooManyDevices: (n) => `这个课表已经在 ${n} 台设备上使用，达到上限；请先在“设备”里移除一台`,
  needsKey: (site) => `这需要 API 密钥：在 ${site}/account 创建，并以 x-api-key 发送`,
  signalKinds: (kinds) => `kind 必须是以下之一：${kinds}`,

  browserOn: (browser, system) => zs`${system}上的${browser}`,
  aBrowser: '浏览器',
  anAndroidPhone: 'Android 手机',
  aDevice: '设备',
  mailFooter: 'terminus，NUS 校园巴士时间。独立的学生项目，与 NUS 无关。',
};

const MSGS: Record<Lang, Msgs> = { en, zh };

export function m(): Msgs {
  return MSGS[lang()];
}

export function listOf(items: string[]): string {
  return items.join(lang() === 'zh' ? '、' : ', ');
}

export const ERRORS_ZH: Record<string, string> = {
  'unknown stop': '未知的车站',
  'codes is required': '需要 codes 参数',
  'too many stops at once': '一次请求的车站太多',
  'unknown service': '未知的线路',
  'stop not on this service': '这条线路不经过这个车站',
  'that request came from another site': '这个请求来自其他网站',
  'too many bus choices today, reset another trip first': '今天选择的班次已达上限，请先将另一趟行程改回推荐班次',
  'no such trip today': '今天没有这趟行程',
  'too many requests, slow down': '请求太多了，请慢一点',
  'too many requests for this key, slow down': '这个密钥的请求太多了，请慢一点',
  'not found': '找不到',
  'method not allowed': '不支持这个请求方法',
  'a report needs platform, version and type': '报告需要 platform、version 和 type',
  'name must be active, errors or timing, and on true or false': 'name 必须是 active、errors 或 timing，on 必须是 true 或 false',
  'timings need client, version and 1 to 20 samples, each with metric, ms and start as documented':
    '计时需要 client、version 和 1 到 20 个 samples，每个都要有文档所列的 metric、ms 和 start',
  'fingerprint must be a crash report fingerprint': 'fingerprint 必须是崩溃报告的 fingerprint',
  'id must be a report id': 'id 必须是一条反馈的 id',
  'something went wrong on our side': '我们这边出了问题',
  'nothing was changed, because this page is not for the account this browser is signed in to. Reload the page, then try again':
    '没有更改任何内容，因为这个页面显示的不是浏览器当前登录的账户。请刷新页面，然后再试',
  'only a phone can keep a restore ticket': '只有手机可以保存恢复凭证',
  'only a phone can use a restore ticket': '只有手机可以使用恢复凭证',
  'that restore ticket no longer works': '这个恢复凭证已失效',
  'do this on your iPhone': '请在 iPhone 上操作',
  'only this device has your timetable now': '现在只有这台设备有你的课表',
  'this is the device you are using: unpair it instead': '这是你正在使用的设备：请改用取消配对',
  'send the profile as JSON': '请以 JSON 发送资料',
  'that is too much to save: remove some classes or favourites, or shorten their names, then try again':
    '内容太多，无法保存：请删除一些课或收藏，或缩短名称，然后再试',
  "send place (a favourite's key) or to (a stop, place or room code)": '请发送 place（收藏的键）或 to（车站、地点或教室代码）',
  'label must be 1-60 characters': '名称必须是 1 到 60 个字符',
  'atMin must be minutes past midnight, Singapore time': 'atMin 必须是新加坡时间午夜后的分钟数',
  'date must be today or within the next week (YYYY-MM-DD)': '日期必须是今天或接下来一周内（YYYY-MM-DD）',
  'choose a destination': '请选择目的地',
  'choose one starting point': '请选择一个出发点',
  'choose a later arrival time today': '请选择今天稍后的到达时间',
  'that time has passed today': '今天这个时间已经过了',
  'not a valid NUSMods share link': '不是有效的 NUSMods 分享链接',
  'send share and the review from the preview of that link': '请发送 share 和该链接预览中的 review',
  'your timetable changed after you checked this import, so nothing was saved. Check it again':
    '你查看这次导入后，课表有了改动，所以没有保存任何内容。请再查看一次',
  'what this link imports changed after you checked it, so nothing was saved. Check it again':
    '你查看后，这个链接导入的内容有了变化，所以没有保存任何内容。请再查看一次',
  'no modules found in that link': '这个链接里没有找到模块',
  'give the key a name, so you know what uses it': '给密钥起个名字，方便知道是谁在用',
  'no such key': '没有这个密钥',
  'no such device': '没有这台设备',
  'trip tracking is not available': '行程功能暂不可用',
  'send trip (card.step.trip) and to: card.step.earlier or card.step.later as it is, or null for the best bus':
    '请发送 trip（card.step.trip）和 to：原样发送 card.step.earlier 或 card.step.later，或用 null 回到最佳班次',
  'no trip in progress to say that about': '目前没有进行中的行程',
  'web push is not set up on this server': '这台服务器没有设置网页推送',
  'send subscription: an https endpoint with keys.p256dh and keys.auth': '请发送 subscription：带 keys.p256dh 和 keys.auth 的 https 端点',
  'send token (the FCM registration token) or subscription': '请发送 token（FCM 注册令牌）或 subscription',
  'send token as apns:<hex device token>, apnsla:<hex Live Activity token> or apnsstart:<hex Live Activity start token>, with :sandbox from a development build':
    '请以 apns:<十六进制设备令牌>、apnsla:<十六进制实时活动令牌> 或 apnsstart:<十六进制实时活动启动令牌> 发送 token，开发版本再加上 :sandbox',
  "that's a lot of reports for one day; thanks, try again tomorrow": '今天的反馈已经很多了，谢谢！请明天再试',
  'accounts are not configured': '账户功能未配置',
  'too many attempts, try again in a minute': '尝试次数太多，请一分钟后再试',
  'pairing is busy, try again in a minute': '配对繁忙，请一分钟后再试',
  'that code is wrong or has expired': '配对代码不对或已失效',
  'terminus is busy, try again in a minute': 'terminus 正忙，请一分钟后再试',
  'enter the 6-character pairing code': '请输入 6 位配对代码',
  'sign in first': '请先登录',
  'Update terminus to keep using it.': '请更新 terminus 以继续使用。',
  'do this from the account page': '请在账户页面进行',
  'turn on location, or add a home stop in Settings': '打开定位，或在设置里添加家附近的车站',
  'your location is only approximate, so add a home stop in Settings': '只有大致位置，请在设置里添加家附近的车站',
  'profile must be an object': '资料必须是一个对象',
  "platform is 'android', 'mac', 'ios' or 'web'": "platform 必须是 'android'、'mac'、'ios' 或 'web'",
  'context is the answer object': 'context 必须是答案对象',
  'context is too large': 'context 太大了',
  'downloads are not configured': '下载未配置',
  'publicBuses must be true or false': 'publicBuses 必须是 true 或 false',
  'preferBus must be true or false': 'preferBus 必须是 true 或 false',
  'pinnedStops must be up to 8 known stop codes': 'pinnedStops 最多只能有 8 个已知的车站代码',
  'gapHours must be between 0.5 and 12': 'gapHours 必须在 0.5 到 12 之间',
  'home must be {stops: [...]}': 'home 必须是 {stops: [...]}',
  'home.residence must be a residence code or null': 'home.residence 必须是宿舍代码或 null',
  'homeWalkMin must be 0 to 30 minutes': 'homeWalkMin 必须是 0 到 30 分钟',
  'lang must be auto, en or zh': 'lang 必须是 auto、en 或 zh',
  'clock must be auto, 12 or 24': 'clock 必须是 auto、12 或 24',
  'no release yet': '还没有发布版本',
  'release file missing': '找不到发布文件',
  'say what went wrong': '请说说哪里出了问题',
  'reason is not one of the choices': 'reason 不是可选的原因之一',
  "kind is 'wrong' or 'other'": "kind 必须是 'wrong' 或 'other'",
  'unresolved must be a list of up to 100 classes without stops': 'unresolved 必须是尚未选择车站的课程列表，最多 100 节',
  'listOnly must be a list of up to 100 classes without trips': 'listOnly 必须是没有行程的课程列表，最多 100 节',
  'seen must be a short list of names': 'seen 必须是一个简短的名称列表',
  'share must be a NUSMods link': 'share 必须是 NUSMods 链接',
  'term must be {acadYear: "2026/2027", semester: 1-4}': 'term 必须是 {acadYear: "2026/2027", semester: 1-4}',
  'the day must start before it ends': '一天的开始时间必须早于结束时间',
  'the NUS feed is not configured': 'NUS 数据源未配置',
  'expected id, key, alg, clientData and authData': '需要 id、key、alg、clientData 和 authData',
  'expected id, clientData, authData and signature': '需要 id、clientData、authData 和 signature',
  'passkey not accepted': '通行密钥未被接受',
  'the passkeys already added could not be read, so nothing was changed; try again in a minute':
    '无法读取已添加的通行密钥，所以没有更改任何内容；请一分钟后再试',
  'the passkeys kept in KV under operator:passkeys are damaged, so nothing was changed; repair or delete that key':
    'KV 中 operator:passkeys 保存的通行密钥已损坏，所以没有更改任何内容；请修复或删除该键',
  'unsupported passkey type': '不支持这种通行密钥',
  'too many passkeys; remove one first': '通行密钥太多，请先删除一个',
  'walkPace must be slow, normal or fast': 'walkPace 必须是 slow、normal 或 fast',
  'trips must be a list of up to 100': '课程最多 100 节',
  'manual must be a list of up to 100': '自己添加的课程最多 100 节',
  'places must be a list of up to 12': '最多可以收藏 12 个地点',
  'usual must be a list of up to 30': '平时的行程最多 30 个',
  'once must be a list of up to 10': '单次行程最多 10 个',
  'your settings were changed on another device; try again': '你的设置刚在另一台设备上改过，请再试一次',
  "terminus can't reach your account right now; try again in a minute": 'terminus 现在无法访问你的账户，请一分钟后再试',
};

export function errorText(en: string): string {
  if (lang() === 'en') return en;
  return ERRORS_ZH[en] ?? en;
}
