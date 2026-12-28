import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPTS = fileURLToPath(new URL('../scripts/data/', import.meta.url));
const python = spawnSync('python3', ['--version']).status === 0;
const skip = process.env.TERMINUS_SKIP_PYTHON === '1' && 'TERMINUS_SKIP_PYTHON=1';

function py(code) {
  assert.ok(python, 'python3 is not on PATH: install it, or set TERMINUS_SKIP_PYTHON=1 to skip the scraper tests');
  const res = spawnSync('python3', ['-I', '-c', `import sys, json\nsys.path.insert(0, ${JSON.stringify(SCRIPTS)})\n${code}`], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, LTA_ACCOUNT_KEY: 'test-lta-key' },
    timeout: 60_000,
  });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

const SERVER = `
import http.server, threading
hits = []
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self):
        hits.append({"path": self.path, "key": self.headers.get("AccountKey"), "auth": self.headers.get("x-api-key")})
        if self.path.startswith("/start"):
            self.send_response(302); self.send_header("Location", base + "/landed"); self.end_headers(); return
        body = b'{"value": []}'
        if self.path.startswith("/big"):
            body = b'{"value": "' + b"x" * 2000 + b'"}'
        elif self.path.startswith("/page"):
            body = json.dumps({"value": [{}] * 500}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    do_GET = do_POST = answer
srv = http.server.HTTPServer(("127.0.0.1", 0), H)
base = f"http://127.0.0.1:{srv.server_port}"
threading.Thread(target=srv.serve_forever, daemon=True).start()
def attempt(fn):
    try:
        fn()
        return "ok"
    except SystemExit as e:
        return str(e)
    except Exception as e:
        return f"{type(e).__name__}: {e}"
`;

test('the scrapers that send keys refuse every redirect, and send nothing on', { skip }, () => {
  const out = py(`${SERVER}
import scrape_lta, scrape_stops
scrape_lta.BASE = base + "/"
lta = attempt(lambda: scrape_lta.get_json("start"))
stops = attempt(lambda: scrape_stops.post_json(base + "/start", {"x-api-key": "test-proxy-key"}, {}))
print(json.dumps({"lta": lta, "stops": stops, "hits": hits}))
`);
  assert.match(out.lta, /HTTP 302 \(redirect refused\)/);
  assert.match(out.stops, /POST \/start -> HTTP 302 \(redirect refused\)/);
  assert.doesNotMatch(out.stops, /127\.0\.0\.1/, 'no address in the message');
  assert.deepEqual(
    out.hits.map((h) => h.path),
    ['/start', '/start'],
    'the redirect is never followed',
  );
});

test('the other scrapers refuse a redirect to plain http', { skip }, () => {
  const out = py(`${SERVER}
import route_shapes, fetch_calendar, walk_routes
r = {}
for name, opener in (("shapes", route_shapes.OPENER), ("calendar", fetch_calendar.OPENER), ("walks", walk_routes.OPENER)):
    r[name] = attempt(lambda: opener.open(base + "/start", timeout=10).read())
print(json.dumps({"r": r, "hits": [h["path"] for h in hits]}))
`);
  for (const v of Object.values(out.r)) assert.match(v, /HTTP Error 302: redirect to plain http refused/);
  assert.ok(!out.hits.includes('/landed'));
});

test('every scraper caps the bytes it reads, and the LTA scraper the pages', { skip }, () => {
  const out = py(`${SERVER}
import scrape_lta, scrape_stops, fetch_calendar, walk_routes, route_shapes
for m in (scrape_lta, scrape_stops, fetch_calendar, walk_routes, route_shapes):
    m.MAX_BYTES = 1000
scrape_lta.BASE = base + "/"
route_shapes.OVERPASS = base + "/big"
scrape_lta.MAX_PAGES = 3
r = {
    "lta": attempt(lambda: scrape_lta.get_json("big")),
    "stops": attempt(lambda: scrape_stops.post_json(base + "/big", {}, {})),
    "calendar": attempt(lambda: fetch_calendar.get_json(base + "/big")),
    "walks": attempt(lambda: walk_routes.fetch(base + "/big")),
    "shapes": attempt(lambda: route_shapes.fetch("x")),
    "small": attempt(lambda: scrape_lta.get_json("small")),
}
scrape_lta.MAX_BYTES = 100_000
pages = attempt(lambda: scrape_lta.dataset("page"))
r["more"] = {"pages": pages, "pageHits": len([h for h in hits if h["path"].startswith("/page")])}
print(json.dumps(r))
`);
  for (const k of ['lta', 'stops', 'calendar', 'walks', 'shapes']) assert.match(out[k], /more than 1000 bytes/, k);
  assert.equal(out.small, 'ok');
  assert.match(out.more.pages, /still going after 3 pages/);
  assert.equal(out.more.pageHits, 3);
});

test("scrape_stops takes the version the Worker sends, and keeps the secret when it can't", { skip }, () => {
  const out = py(`import http.server, threading, os, io, contextlib, socket
import scrape_stops
hits = []
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        hits.append({"path": self.path, "token": self.headers.get("x-health-token")})
        if self.path.startswith("/moved/"):
            self.send_response(302); self.send_header("Location", base + "/api/admin/appversion"); self.end_headers(); return
        token = self.headers.get("x-health-token")
        body = {"good": {"version": "univus_android_2.60.3_144"}, "junk": {"version": "2.60.3"}}.get(token)
        if body is None:
            self.send_response(404); self.end_headers(); return
        data = json.dumps(body).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
srv = http.server.HTTPServer(("127.0.0.1", 0), H)
base = f"http://127.0.0.1:{srv.server_port}"
threading.Thread(target=srv.serve_forever, daemon=True).start()
def run(token, origin=base):
    os.environ["NEXTBUS_APP_VERSION"] = "univus_android_2.59.2_140"
    os.environ["TERMINUS_ORIGIN"] = origin
    os.environ.pop("TERMINUS_SCRAPE_TOKEN", None)
    if token: os.environ["TERMINUS_SCRAPE_TOKEN"] = token
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        scrape_stops.use_live_version()
    return {"version": os.environ["NEXTBUS_APP_VERSION"], "said": err.getvalue()}
r = {k: run(t) for k, t in (("none", None), ("good", "good"), ("wrong", "wrong"), ("junk", "junk"))}
r["moved"] = run("good", base + "/moved")
r["plain"] = run("good", "http://terminus.example")
raw = socket.socket(); raw.bind(("127.0.0.1", 0)); raw.listen(1)
def garbage():
    conn, _ = raw.accept(); conn.recv(4096); conn.sendall(b"GARBAGE\\r\\n\\r\\n"); conn.close()
threading.Thread(target=garbage, daemon=True).start()
r["garbage"] = run("good", f"http://127.0.0.1:{raw.getsockname()[1]}")
srv.server_close()
r["down"] = run("good")
print(json.dumps({"r": r, "hits": hits}))
`);
  const { r, hits } = out;
  const OLD = 'univus_android_2.59.2_140';
  assert.equal(r.none.version, OLD);
  assert.match(r.none.said, /no TERMINUS_SCRAPE_TOKEN; using NEXTBUS_APP_VERSION/, 'a missing token shows in the log');
  assert.equal(r.good.version, 'univus_android_2.60.3_144');
  assert.match(r.good.said, /update the secret/);
  assert.doesNotMatch(r.good.said, /univus_android/, 'no version printed');
  assert.equal(r.wrong.version, OLD);
  assert.match(r.wrong.said, /HTTP 404; using NEXTBUS_APP_VERSION/);
  assert.equal(r.junk.version, OLD, 'a malformed version is never sent');
  assert.equal(r.moved.version, OLD);
  assert.match(r.moved.said, /HTTP 302/, 'a redirect is refused');
  assert.equal(r.plain.version, OLD);
  assert.match(r.plain.said, /isn't https/, 'the token never goes out in the clear');
  assert.equal(r.garbage.version, OLD);
  assert.match(r.garbage.said, /didn't answer \(BadStatusLine\)/, 'a reply that is not HTTP falls back too');
  assert.equal(r.down.version, OLD);
  assert.match(r.down.said, /didn't answer/);
  assert.deepEqual(
    hits.map((h) => h.path),
    ['/api/admin/appversion', '/api/admin/appversion', '/api/admin/appversion', '/moved/api/admin/appversion'],
    'one request each, none without a token, and the redirect never followed',
  );
  assert.ok(hits.every((h) => h.token));
});

test('route_shapes asks only the Overpass project itself', { skip }, () => {
  const out = py(`import route_shapes
print(json.dumps({"url": route_shapes.OVERPASS, "mirrors": hasattr(route_shapes, "MIRRORS")}))`);
  assert.deepEqual(out, { url: 'https://overpass-api.de/api/interpreter', mirrors: false });
});

const CAL = {
  semesters: [
    { acadYear: '2026/2027', semester: 1, start: '2026-08-10' },
    { acadYear: '2026/2027', semester: 2, start: '2027-01-11' },
    { acadYear: '2026/2027', semester: 3, start: '2027-05-10' },
    { acadYear: '2026/2027', semester: 4, start: '2027-06-21' },
  ],
  holidays: [
    { date: '2026-08-09', name: 'National Day' },
    { date: '2026-08-10', name: 'National Day (Observed)' },
    { date: '2026-11-08', name: 'Deepavali' },
    { date: '2026-11-09', name: 'Deepavali (Observed)' },
    { date: '2026-12-25', name: 'Christmas Day' },
    { date: '2027-01-01', name: 'New Year’s Day' },
    { date: '2027-02-06', name: 'Chinese New Year' },
    { date: '2027-02-07', name: 'Chinese New Year' },
    { date: '2027-03-26', name: 'Good Friday' },
    { date: '2027-05-01', name: 'Labour Day' },
  ],
};

function checked(edit) {
  return py(`import check_scraped as c, copy, datetime as dt, pathlib
data = pathlib.Path(c.ROOT) / c.DATA
g = json.loads((data / "stops.json").read_text())
p = json.loads((data / "public.json").read_text())
cal = json.loads(${JSON.stringify(JSON.stringify(CAL))})
og, op, ocal = copy.deepcopy(g), copy.deepcopy(p), copy.deepcopy(cal)
r = next(k for k, v in sorted(g["routes"].items()) if len(v) >= 3)
pr = next(k for k, v in sorted(p["routes"].items()) if len(v) >= 3)
today = dt.date(2026, 10, 5)
${edit}
problems = []
c.check_graph(g, og, problems)
c.check_public_data(p, {s["code"] for s in g["stops"]}, op, problems)
c.check_calendar_data(cal, ocal, today, problems)
print(json.dumps(problems))
`);
}

test('check_scraped.py passes the committed data', { skip }, () => {
  assert.deepEqual(checked(''), []);
});

test('check_scraped.py fails a stop moved more than 100 m, but not 50 m', { skip }, () => {
  assert.match(checked('g["stops"][0]["lat"] += 0.001').join('\n'), /^stops moved more than 100 m: \S+ \(111 m\)$/m);
  assert.deepEqual(checked('g["stops"][0]["lat"] += 0.0005'), []);
  assert.match(checked('p["stops"][0]["lon"] -= 0.002').join('\n'), /public stops moved more than 100 m/);
});

test('check_scraped.py fails a route that runs another way; a new route passes', { skip }, () => {
  assert.match(checked('g["routes"][r] = g["routes"][r][::-1]').join('\n'), /^route \S+ changed: /m);
  assert.match(checked('g["routes"][r] = g["routes"][r][:-1]').join('\n'), /^route \S+ changed/m);
  assert.match(
    checked('p["routes"][pr] = p["routes"][pr][1:]; p["along"][pr] = p["along"][pr][1:]').join('\n'),
    /^public route \S+ changed/m,
  );
  assert.deepEqual(checked('g["routes"]["NEW"] = g["routes"][r][:2]'), []);
});

test('check_scraped.py fails a short list that loses one item', { skip }, () => {
  assert.match(checked('del g["routes"][r]').join('\n'), /^routes: \S+ gone$/m);
  assert.match(checked('del p["routes"][pr]; del p["along"][pr]').join('\n'), /^public routes: \S+ gone$/m);
  assert.match(checked('p["stops"] = p["stops"][1:]').join('\n'), /^public stops: \d+ gone$/m);
});

test('check_scraped.py fails a name that is not plain', { skip }, () => {
  assert.match(checked('g["stops"][0]["name"] = "<b>COM 3</b>"').join('\n'), /has an odd name/);
  assert.match(checked('g["stops"][0]["longName"] = "Go to evil.example"').join('\n'), /has an odd name/);
  assert.match(checked('g["stops"][0]["longName"] = "COM 3\\u0007"').join('\n'), /has an odd name/);
  assert.match(checked('p["stops"][0]["longName"] = "x" * 81').join('\n'), /public stop \d+ has an odd name/);
  assert.match(checked('cal["holidays"][-1]["name"] = "http://x"').join('\n'), /holiday .* is malformed/);
  assert.deepEqual(checked('g["stops"][0]["longName"] = "电脑 3"; cal["holidays"][-1]["name"] = "春节 (Observed)"'), []);
});

test('check_scraped.py holds the calendar to calendarsync.ts valid()', { skip }, () => {
  assert.match(checked('cal["holidays"][0]["date"] = "2026-02-30"').join('\n'), /holiday .* is malformed/);
  assert.match(checked('cal["holidays"] = cal["holidays"][:4]').join('\n'), /only 4 holidays/);
  assert.match(checked('cal["semesters"][-1]["start"] = "2027-06-22"').join('\n'), /is malformed/, 'a Tuesday');
  assert.match(
    checked('cal["semesters"].append({"acadYear": "2027/2028", "semester": 1, "start": "2026-08-10"})').join('\n'),
    /is malformed/,
    'outside its year',
  );
  assert.match(
    checked('cal["semesters"].append({"acadYear": "2027/2029", "semester": 1, "start": "2027-08-09"})').join('\n'),
    /is malformed/,
  );
  assert.deepEqual(checked('cal["semesters"].append({"acadYear": "2027/2028", "semester": 1, "start": "2027-08-09"})'), []);
});

test('check_scraped.py fails a semester moved, or many holidays to come gone', { skip }, () => {
  assert.match(
    checked('cal["semesters"][1]["start"] = "2027-01-18"').join('\n'),
    /semester 2026\/2027 2 moved from 2027-01-11 to 2027-01-18/,
  );
  assert.deepEqual(
    checked('cal["holidays"] = [h for h in cal["holidays"] if h["date"] not in ("2026-08-09", "2026-08-10", "2026-11-09")]'),
    [],
  );
  assert.match(
    checked(
      'cal["holidays"] = [h for h in cal["holidays"] if h["date"] not in ("2026-11-08", "2026-11-09", "2026-12-25", "2027-01-01")]',
    ).join('\n'),
    /4 holidays to come are gone/,
  );
});

const walks = (overrides) =>
  py(`
import contextlib, io, pathlib, tempfile, walk_routes as w
root = pathlib.Path(tempfile.mkdtemp())
(root / "data/src").mkdir(parents=True)
stop = lambda code, lon: {"code": code, "lat": 1.3, "lon": lon}
put = lambda name, value: (root / name).write_text(json.dumps(value))
put("data/stops.json", {"stops": [stop("NEAR", 103.77), stop("FAR", 103.78)]})
put("data/src/venues-base.json", {"venues": {
    "HALL": {"stop": "NEAR", "m": 50}, "DOUBLED": {"stop": "NEAR", "m": 50}, "UNPLACED": {"stop": "NEAR", "m": 50},
    "GYM": {"stop": "NEAR", "m": 300}, "GYM-Lab": {"stop": "FAR", "m": 60}, "ThCom": {"stop": "NEAR", "m": 500}}})
line = [103.77 + i * 0.0005 for i in range(21)]
put("osm.json", {"elements": [{"type": "node", "id": i, "lat": 1.3, "lon": lon} for i, lon in enumerate(line)]
    + [{"type": "way", "id": 99, "nodes": list(range(21))}]})
room = lambda lon: {"roomName": "Room", "location": {"x": lon, "y": 1.3}}
put("rooms.json", {"HALL-01": room(103.7705), "DOUBLED-01": room(103.773), "UNPLACED-01": {"roomName": "Room"},
    "GYM-01": room(103.7725), "GYM-Lab": room(103.7795), "THCOM-01": room(103.774)})
put("residences.json", {"elements": []})
w.ROOT, w.OSM_FILE, w.ROOMS_FILE, w.RES_FILE = root, root / "osm.json", root / "rooms.json", root / "residences.json"
w.LANDMARKS, w.RESIDENCES, w.OPPOSITES, w.VENUE_STOPS = {}, {}, [], json.loads(${JSON.stringify(JSON.stringify(overrides))})
error = None
try:
    with contextlib.redirect_stdout(io.StringIO()) as said: w.main()
except SystemExit as e:
    error = str(e)
read = lambda name, key: json.loads((root / "data" / name).read_text())[key] if error is None else None
print(json.dumps({"error": error, "said": said.getvalue(), "venues": read("venues.json", "venues"), "detour": read("walks.json", "detour"), "rooms": read("rooms.json", "rooms")}))
`);

test('walk_routes.py leaves buildings listed by hand out of the detour of the stop they had', { skip }, () => {
  const beside = { stops: ['FAR'], why: 'x', at: [1.3006, 103.771] };
  const { detour, error } = walks({ HALL: beside, DOUBLED: beside, UNPLACED: beside, ThCom: beside, GYM: beside });
  assert.equal(error, null);
  assert.deepEqual(detour, walks({}).detour);
});

test('walk_routes.py applies a building listed by hand whatever the map says of it, or stops and names it', { skip }, () => {
  const far = { stops: ['FAR'], why: 'x' };
  const { venues, said } = walks({});
  assert.deepEqual(venues.DOUBLED, { stop: 'NEAR', m: 50 }, 'a walk doubled by the map is not believed');
  assert.match(said, /kept venues-base\.json's figures, with no position or walks out, for 2 buildings .*: DOUBLED 50->/);
  assert.deepEqual(venues.UNPLACED, { stop: 'NEAR', m: 50 });

  const listed = walks({ HALL: far, DOUBLED: far, UNPLACED: { ...far, at: [1.3, 103.779] }, ThCom: far });
  assert.equal(listed.error, null);
  for (const [code, least, most] of [
    ['HALL', 1000, 1100],
    ['DOUBLED', 750, 800],
    ['UNPLACED', 100, 125],
    ['ThCom', 650, 680],
  ]) {
    const v = listed.venues[code];
    assert.equal(v.stop, 'FAR', code);
    assert.deepEqual(v.out, { FAR: v.m }, code);
    assert.ok(v.m >= least && v.m <= most, `${code}: ${v.m} m`);
  }

  assert.match(walks({ UNPLACED: far }).error, /no position for UNPLACED.*add "at"/);
  assert.match(walks({ NOWHERE: far }).error, /NOWHERE is not a building/);
  assert.match(walks({ 'GYM-Lab': far }).error, /GYM-Lab is a room; list its building, GYM/);
});

test('walk_routes.py finds a venue spelt in mixed case by its code, and never adds it again in capitals', { skip }, () => {
  const { venues, rooms } = walks({});
  assert.equal(rooms['GYM-Lab'].stop, 'FAR', 'its own stop, not its building’s');
  assert.equal(rooms['THCOM-01'].stop, 'NEAR');
  assert.ok(venues.ThCom.lat, 'ThCom takes the position of its rooms');
  assert.equal(venues.THCOM, undefined);
});
