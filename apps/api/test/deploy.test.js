import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import defineSite from '../cloudflare.config.ts';
import { MAX_KIB, bundleKib, verdict } from '../scripts/deploy/bundle-size.mjs';
import { deploy } from '../scripts/deploy/deploy.mjs';
import { conflictMarkers, problems } from '../scripts/deploy/predeploy.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const STABLE = defineSite({ mode: undefined }).worker;
const BETA = defineSite({ mode: 'beta' }).worker;

function resources(b) {
  switch (b.type) {
    case 'd1':
      return [`d1:${b.id}`, `d1-name:${b.name}`];
    case 'kv':
      return [`kv:${b.id}`];
    case 'r2':
      return [`r2:${b.name}`];
    case 'rate-limit':
      return [`rl:${b.namespace}`];
    case 'analytics-engine-dataset':
      return [`ae:${b.name}`];
    case 'durable-object':
      return [`worker:${b.worker}`];
    default:
      return [];
  }
}

const everything = (w) => new Set([`worker:${w.name}`, ...w.domains.map((d) => `domain:${d}`), ...Object.values(w.env).flatMap(resources)]);

test('stable is the default mode, and an unknown mode is refused', () => {
  assert.deepEqual(defineSite({ mode: 'production' }).worker, STABLE);
  assert.throws(() => defineSite({ mode: 'staging' }), /unknown mode/);
});

test('the beta shares no database, store, bucket, limit, dataset, Worker or domain with the stable site', () => {
  assert.deepEqual(
    Object.keys(BETA.env).filter((k) => !(k in STABLE.env)),
    ['PUBLIC_ORIGIN', 'AE_DATASET'],
    'the beta only adds the vars that say it is the beta',
  );
  for (const [name, binding] of Object.entries(STABLE.env)) {
    const stable = resources(binding);
    const beta = resources(BETA.env[name]);
    assert.equal(beta.length, stable.length, name);
  }
  const shared = [...everything(STABLE)].filter((r) => everything(BETA).has(r));
  assert.deepEqual(shared, [], 'nothing on one site is used by any binding on the other');
  const rl = [STABLE, BETA].flatMap((w) =>
    Object.values(w.env)
      .filter((b) => b.type === 'rate-limit')
      .map((b) => b.namespace),
  );
  assert.equal(
    new Set(rl).size,
    rl.length,
    `rate-limit namespaces repeat, so two limits would count each other's requests: ${rl.join(' ')}`,
  );
  for (const w of [STABLE, BETA]) {
    for (const b of Object.values(w.env).filter((b) => b.type === 'durable-object'))
      assert.equal(b.worker, w.name, "each Durable Object binding is to this Worker's own class");
  }
});

test('each site answers on its own address alone', () => {
  const detached = 'a deploy detaches any domain missing here, taking it offline with every app that still calls it';
  assert.deepEqual(STABLE.domains, ['terminus.run'], detached);
  assert.deepEqual(BETA.domains, ['beta.terminus.run'], detached);
});

test('mail to the operator comes from an address the email binding may send from', () => {
  for (const w of [STABLE, BETA]) {
    assert.equal(w.env.EMAIL_FROM.value, 'login@terminus.run');
    assert.deepEqual(
      w.env.EMAIL.allowedSenderAddresses,
      [w.env.EMAIL_FROM.value],
      'outside the allowed senders every send fails, and no alert or report arrives',
    );
  }
});

test('the beta knows it is the beta, and writes its analytics to its own dataset', () => {
  assert.equal(STABLE.env.PUBLIC_ORIGIN, undefined);
  assert.equal(BETA.env.PUBLIC_ORIGIN.value, `https://${BETA.domains[0]}`, 'origin.ts isBeta reads PUBLIC_ORIGIN');
  assert.equal(STABLE.env.AE.name, 'terminus', 'admin.ts falls back to "terminus" without AE_DATASET');
  assert.equal(BETA.env.AE_DATASET.value, BETA.env.AE.name, 'admin.ts queries AE_DATASET');
  assert.equal(STABLE.env.TIMELAPSE_ENABLED.value, 'on', 'allowed to record, on the days KV names');
  assert.equal(BETA.env.TIMELAPSE_ENABLED.value, 'off', 'only one site may poll NUS for the recorder');
});

test('each deploy checks the tree, then applies its own D1 migrations, then deploys its own mode', () => {
  assert.equal(
    pkg.scripts.deploy,
    `node scripts/deploy/predeploy.mjs && node scripts/deploy/deploy.mjs ${STABLE.env.DB.id} production "$(git rev-parse --short HEAD)"`,
  );
  assert.equal(
    pkg.scripts['deploy:beta'],
    `node scripts/deploy/predeploy.mjs && node scripts/deploy/deploy.mjs ${BETA.env.DB.id} beta "$(git rev-parse --short HEAD)" && node scripts/deploy/smoke.mjs https://beta.terminus.run --account`,
  );
});

test('the beta release uses the guarded deploy before uploading', () => {
  const beta = readFileSync(new URL('../../../scripts/release/release-beta.sh', import.meta.url), 'utf8');
  assert.match(beta, /\(cd apps\/api && pnpm run deploy:beta\)[\s\S]*\nupload_all/);
  assert.doesNotMatch(beta, /cf (deploy|d1 migrations apply)/);
});

function bucketsIn(script) {
  const names = new Set();
  for (const m of script.matchAll(/\bBUCKETS?=("[^"]*"|'[^']*'|[^\s;]+)/g)) {
    for (let word of m[1].replace(/^["']|["']$/g, '').split(/\s+/)) {
      word = word.replace(/^\$\{\w+:-(.*)\}$/, '$1');
      if (word && !word.startsWith('$')) names.add(word);
    }
  }
  for (const m of script.matchAll(/r2 object put ["']?([a-z0-9][a-z0-9-]*)\//g)) names.add(m[1]);
  return names;
}

test('the release and map scripts upload to the buckets each site reads from', () => {
  const stable = STABLE.env.FILES.name;
  const beta = BETA.env.FILES.name;
  const script = (name) => readFileSync(new URL(`../../../scripts/${name}`, import.meta.url), 'utf8');
  assert.deepEqual([...bucketsIn(script('release/release.sh'))], [stable], 'scripts/release/release.sh uploads to the stable bucket');
  assert.deepEqual([...bucketsIn(script('release/release-beta.sh'))], [beta], 'scripts/release/release-beta.sh uploads to the beta bucket');
  const tiles = script('map-tiles.sh');
  assert.deepEqual([...bucketsIn(tiles)].sort(), [stable, beta].sort(), 'scripts/map-tiles.sh knows both buckets');
  const arm = (channel) => tiles.split('\n').find((l) => new RegExp(`^\\s*${channel}\\)`).test(l));
  for (const [channel, want] of [
    ['stable', [stable]],
    ['beta', [beta]],
    ['both', [stable, beta]],
  ]) {
    const line = arm(channel);
    if (line) assert.deepEqual([...bucketsIn(line)].sort(), want.sort(), `CHANNEL=${channel} in scripts/map-tiles.sh`);
  }
  const dir = new URL('../../../scripts/', import.meta.url);
  for (const f of readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.sh'))) {
    for (const b of bucketsIn(readFileSync(new URL(f, dir), 'utf8')))
      assert.ok(b === stable || b === beta, `scripts/${f} names bucket ${b}`);
  }
});

test('the street map is cut to the bounds the map style declares', async () => {
  const { MAP_BOUNDS } = await import('../src/map/map.ts');
  const tiles = readFileSync(new URL('../../../scripts/map-tiles.sh', import.meta.url), 'utf8');
  const bbox = tiles.match(/^BBOX=([\d.,]+)$/m);
  assert.ok(bbox, 'scripts/map-tiles.sh sets BBOX');
  assert.deepEqual(bbox[1].split(',').map(Number), [...MAP_BOUNDS], 'BBOX in scripts/map-tiles.sh is MAP_BOUNDS in src/map/map.ts');
});

test('a release takes the scrape commit for the same data files and bot that scrape.yml commits with', () => {
  const lib = readFileSync(new URL('../../../scripts/release/release-lib.sh', import.meta.url), 'utf8');
  const yml = readFileSync(new URL('../../../.github/workflows/scrape.yml', import.meta.url), 'utf8');
  const words = (s) => s.split(/\s+/).filter(Boolean).sort();
  const data = yml.match(/^\s*DATA: (.+)$/m);
  assert.ok(data, 'scrape.yml commits a DATA list');
  assert.deepEqual(words(lib.match(/^SCRAPE_DATA="([^"]+)"/m)[1]), words(data[1]), 'SCRAPE_DATA in scripts/release/release-lib.sh');
  const name = yml.match(/user\.name="([^"]+)"/)[1];
  const email = yml.match(/user\.email="([^"]+)"/)[1];
  assert.equal(lib.match(/^SCRAPE_BOT="([^"]+)"/m)[1], `${name} <${email}>`, 'SCRAPE_BOT in scripts/release/release-lib.sh');
});

test('a release takes APKs signed with the release key, as apksigner 36 and 37 print it', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const links = JSON.parse(readFileSync(new URL('../../web/public/.well-known/assetlinks.json', import.meta.url), 'utf8'));
  const ours = links[0].target.sha256_cert_fingerprints[0].replaceAll(':', '').toLowerCase();
  const foreign = 'ab'.repeat(32);
  const check = (out) => {
    const sdk = mkdtempSync(join(tmpdir(), 'sdk-'));
    try {
      mkdirSync(join(sdk, 'build-tools/99.0.0'), { recursive: true });
      writeFileSync(join(sdk, 'printed'), out);
      writeFileSync(join(sdk, 'build-tools/99.0.0/apksigner'), `#!/bin/sh\ncat '${join(sdk, 'printed')}'\n`, { mode: 0o755 });
      const run = spawnSync('bash', ['-c', 'set -euo pipefail; source scripts/release/release-lib.sh; apks_signed terminus.apk'], {
        cwd: root,
        env: { ...process.env, ANDROID_HOME: sdk },
        encoding: 'utf8',
      });
      return { ok: run.status === 0, said: run.stdout + run.stderr };
    } finally {
      rmSync(sdk, { recursive: true, force: true });
    }
  };
  const v36 = (d) =>
    `Signer #1 certificate DN: CN=terminus\nSigner #1 certificate SHA-256 digest: ${d}\nSigner #1 certificate SHA-1 digest: 00\n`;
  const v37 = (d) =>
    `V2 Signer: certificate DN: CN=terminus\nV2 Signer: certificate SHA-256 digest: ${d}\nV3 Signer: certificate SHA-256 digest: ${d}\n`;
  assert.ok(check(v36(ours)).ok, 'build-tools 36');
  assert.ok(check(v37(ours)).ok, 'build-tools 37, a line per scheme');
  for (const out of [v36(foreign), v37(foreign), v37(ours) + v37(foreign).replaceAll('V2', 'V1')]) {
    const { ok, said } = check(out);
    assert.ok(!ok && said.includes(`signed by ${foreign}`), said);
  }
  const unsigned = check('DOES NOT VERIFY\n');
  assert.ok(!unsigned.ok && unsigned.said.includes('has no signer'), unsigned.said);
});

test('a release stops without push set up for its package, or with an APK or bundle that does not carry it', () => {
  const lib = fileURLToPath(new URL('../../../scripts/release/release-lib.sh', import.meta.url));
  const script = (name) => readFileSync(new URL(`../../../scripts/release/${name}`, import.meta.url), 'utf8');
  const app = (packageName, id, key = 'test-key') => ({
    client_info: { mobilesdk_app_id: id, android_client_info: { package_name: packageName } },
    api_key: [{ current_key: key }],
  });
  const config = (...client) => ({ project_info: { project_id: 'test', project_number: '1' }, client });
  const both = config(app('sh.rcn.terminus', '1:1:android:aa'), app('sh.rcn.terminus.beta', '1:1:android:bb'));
  const root = mkdtempSync(join(tmpdir(), 'push-'));
  try {
    mkdirSync(join(root, 'apps/android/app'), { recursive: true });
    const run = (code) => {
      const { status, stdout, stderr } = spawnSync('bash', ['-c', `set -euo pipefail; source '${lib}'; ${code}`], {
        cwd: root,
        encoding: 'utf8',
      });
      return { ok: status === 0, said: stdout + stderr };
    };
    const stable = 'has_push_config sh.rcn.terminus';
    const missing = run(stable);
    assert.ok(!missing.ok && missing.said.includes('no apps/android/app/google-services.json'), missing.said);
    const configured = (json, code) => {
      writeFileSync(join(root, 'apps/android/app/google-services.json'), JSON.stringify(json));
      return run(code);
    };
    assert.equal(configured(both, `${stable}; echo "$FIREBASE_APP_ID"`).said, '1:1:android:aa\n');
    assert.equal(configured(both, 'has_push_config sh.rcn.terminus.beta; echo "$FIREBASE_APP_ID"').said, '1:1:android:bb\n');
    for (const json of [config(app('sh.rcn.terminus.beta', '1:1:android:bb')), config(app('sh.rcn.terminus', '1:1:android:aa', '')), {}]) {
      const { ok, said } = configured(json, stable);
      assert.ok(!ok && said.includes('no complete entry for sh.rcn.terminus,'), said);
    }
    const built = (dex) => {
      const zip = `import sys, zipfile; z = zipfile.ZipFile('app.apk', 'w', zipfile.ZIP_DEFLATED); z.writestr('base/dex/classes2.dex', sys.argv[1]); z.writestr('notes.txt', '1:1:android:aa')`;
      assert.equal(spawnSync('python3', ['-c', zip, dex], { cwd: root }).status, 0);
      return configured(both, `${stable}; has_push app.apk`);
    };
    assert.ok(built('dex 1:1:android:aa dex').ok);
    const without = built('dex');
    assert.ok(!without.ok && without.said.includes("app.apk doesn't carry the Firebase app ID"), without.said);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.match(script('release-lib.sh'), /^has_release_keys\(\) \{\n {2}has_push_config "\$1"$/m);
  assert.match(script('release.sh'), /^has_release_keys sh\.rcn\.terminus$/m);
  assert.match(script('release.sh'), /^has_push "\$APK" .*-armv7\.apk" .*-x86_64\.apk" .*\.aab"$/m);
  assert.match(script('release-beta.sh'), /^has_release_keys sh\.rcn\.terminus\.beta$/m);
  assert.match(script('release-beta.sh'), /^has_push "\$APK" .*-armv7\.apk" .*-x86_64\.apk"$/m);
});

test('a release goes ahead with a Gradle apiBase set, which release builds ignore', () => {
  const lib = fileURLToPath(new URL('../../../scripts/release/release-lib.sh', import.meta.url));
  const home = mkdtempSync(join(tmpdir(), 'keys-'));
  try {
    mkdirSync(join(home, '.terminus'));
    writeFileSync(join(home, '.terminus/sparkle-ed25519.key'), 'test');
    writeFileSync(join(home, 'gradle.properties'), 'TERMINUS_KEYSTORE=test.jks\napiBase=http://localhost:8787\n');
    const checked = 'has_push_config() { :; }; has_sign_identity() { :; }; has_notary_profile() { :; }';
    const { status, stderr } = spawnSync(
      'bash',
      ['-c', `set -euo pipefail; source '${lib}'; ${checked}; has_release_keys sh.rcn.terminus`],
      {
        cwd: home,
        env: { ...process.env, HOME: home, GRADLE_USER_HOME: home, ORG_GRADLE_PROJECT_apiBase: 'http://localhost:8787' },
        encoding: 'utf8',
      },
    );
    assert.equal(status, 0, stderr);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const gradle = readFileSync(new URL('../../android/app/build.gradle.kts', import.meta.url), 'utf8');
  assert.match(gradle, /onVariants\(selector\(\)\.withBuildType\("debug"\)\) \{ variant ->\n\s+if \(apiBase != null\)/);
});

test('release notes list the commits since the tag before, and every commit when there is none', () => {
  const root = mkdtempSync(join(tmpdir(), 'notes-'));
  const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' };
  const env = { ...process.env, ...who, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CHANNEL: '' };
  const run = (command, ...args) => spawnSync(command, args, { cwd: root, env, encoding: 'utf8' });
  const git = (...args) => {
    const { status, stderr } = run('git', ...args);
    assert.equal(status, 0, stderr);
  };
  const notes = (version) => {
    const dir = join(root, 'build/release', version);
    mkdirSync(dir, { recursive: true });
    for (const ext of ['apk', 'dmg']) writeFileSync(join(dir, `terminus-${version}.${ext}`), ext);
    return run('bash', 'scripts/release/github-release.sh', version, '--notes');
  };
  try {
    mkdirSync(join(root, 'scripts/release'), { recursive: true });
    for (const name of ['github-release.sh', 'release-notes.py'])
      copyFileSync(new URL(`../../../scripts/release/${name}`, import.meta.url), join(root, 'scripts/release', name));
    git('init', '-q');
    for (const [subject, tag] of [
      ['feat: start', null],
      ['feat: try it early', 'v1.0.0-beta.1'],
      ['feat: open to everyone', 'v1.0.0'],
      ['fix(map): draw <every> stop', 'v1.1.0-beta.1'],
      ['fix: say when', 'v1.1.0'],
    ]) {
      git('commit', '-q', '--allow-empty', '-m', subject);
      if (tag) git('tag', tag);
    }
    for (const [version, changes] of [
      ['1.0.0-beta.1', '- Start\n- Try it early'],
      ['1.0.0', '- Start\n- Try it early\n- Open to everyone'],
      ['0.1.0', '- Start'],
    ]) {
      if (version === '0.1.0') git('tag', 'v0.1.0', 'v1.0.0-beta.1^');
      const { status, stdout, stderr } = notes(version);
      assert.equal(status, 0, stderr);
      assert.ok(stdout.includes(`## What changed\n\n${changes}\n\n## Install`), stdout);
    }
    const { status, stdout, stderr } = notes('1.1.0');
    assert.equal(status, 0, stderr);
    assert.equal(stdout.match(/\*\*Pair with a code\*\*/g)?.length, 2);
    assert.doesNotMatch(stdout, /sign in|email|account/i);
    assert.match(stdout, /## What changed\n\n- Draw &lt;every&gt; stop\n- Say when\n\n## Install/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a release and a beta write the same latest.json: each APK and the DMG by name, hash and size', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  for (const version of ['2.1.0', '2.1.1-beta.2']) {
    const out = mkdtempSync(join(tmpdir(), 'release-'));
    try {
      const entry = (name) => {
        writeFileSync(join(out, name), name);
        return { file: `releases/${version}/${name}`, sha256: createHash('sha256').update(name).digest('hex'), size: name.length };
      };
      const android = {
        'arm64-v8a': entry(`terminus-${version}.apk`),
        'armeabi-v7a': entry(`terminus-${version}-armv7.apk`),
        x86_64: entry(`terminus-${version}-x86_64.apk`),
      };
      const mac = entry(`terminus-${version}.dmg`);
      const run = spawnSync('bash', ['-c', 'set -euo pipefail; source scripts/release/release-lib.sh; write_latest'], {
        cwd: root,
        env: { ...process.env, VERSION: version, OUT: out },
        encoding: 'utf8',
      });
      assert.equal(run.status, 0, run.stderr);
      const written = readFileSync(join(out, 'latest.json'), 'utf8');
      assert.equal(run.stdout, written, 'the release prints what it wrote');
      const { released, ...latest } = JSON.parse(written);
      assert.match(released, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      assert.deepEqual(latest, { version, android: android['arm64-v8a'], androidAbis: android, mac });
      assert.deepEqual(Object.keys(JSON.parse(written)), ['version', 'released', 'android', 'androidAbis', 'mac']);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});

const MIGRATIONS = new URL('../migrations/', import.meta.url);
const migrationFiles = () =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();

test('migrations are numbered 0001, 0002, ... with no gap or repeat', () => {
  const files = migrationFiles();
  assert.ok(files.length > 0);
  files.forEach((f, i) => {
    assert.match(f, /^\d{4}_[a-z0-9_]+\.sql$/, f);
    assert.equal(Number(f.slice(0, 4)), i + 1, `${f} should be numbered ${String(i + 1).padStart(4, '0')}`);
  });
});

const statements = (sql) =>
  sql
    .replace(/--[^\n]*/g, '')
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

function notAdditive(sql) {
  return statements(sql).filter((s) => {
    if (/^DROP (TABLE|COLUMN|VIEW)\b/i.test(s)) return true;
    if (!/^ALTER TABLE\b/i.test(s)) return false;
    if (/\b(DROP|RENAME)\b/i.test(s)) return true;
    return /\bADD\b/i.test(s) && /\bNOT NULL\b/i.test(s) && !/\bDEFAULT\b/i.test(s);
  });
}

const BEFORE_THE_RULE = ['0002_public_beta.sql', '0006_anonymous.sql'];

test('migrations only add, unless one says it is the contract step', () => {
  assert.ok(notAdditive('ALTER TABLE a DROP COLUMN b;').length);
  assert.ok(notAdditive('ALTER TABLE a RENAME COLUMN b TO c;').length);
  assert.ok(notAdditive('ALTER TABLE a RENAME TO b;').length);
  assert.ok(notAdditive('ALTER TABLE a ADD COLUMN b TEXT NOT NULL;').length);
  assert.ok(notAdditive('DROP TABLE a;').length);
  assert.ok(notAdditive('DROP VIEW a;').length);
  assert.deepEqual(
    notAdditive(
      "ALTER TABLE a ADD COLUMN b TEXT NOT NULL DEFAULT '';\nALTER TABLE a ADD COLUMN c INTEGER;\nCREATE TABLE d (e TEXT NOT NULL);\nDROP INDEX f;",
    ),
    [],
  );
  for (const f of migrationFiles()) {
    if (BEFORE_THE_RULE.includes(f)) continue;
    const sql = readFileSync(new URL(f, MIGRATIONS), 'utf8');
    if (/^-- contract:/m.test(sql)) continue;
    assert.deepEqual(notAdditive(sql), [], `${f} would break the Worker still running while it deploys`);
  }
});

test('an applied migration is never edited', () => {
  const lock = readFileSync(new URL('./fixtures/migrations.sha256', import.meta.url), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(l));
  assert.ok(lock.length && lock.every(Boolean), 'each line is "<sha256>  <file>"');
  const files = migrationFiles();
  for (const [, hash, file] of lock) {
    assert.ok(files.includes(file), `${file} is applied; it can't be renamed or removed`);
    const now = createHash('sha256')
      .update(readFileSync(new URL(file, MIGRATIONS)))
      .digest('hex');
    assert.equal(now, hash, `${file} is applied and must not change: write a new migration instead`);
  }
  for (const f of BEFORE_THE_RULE)
    assert.ok(
      lock.some((l) => l[2] === f),
      `${f} stays locked`,
    );
});

test('the deploy guard spots conflict markers, not markdown headings', () => {
  assert.deepEqual(conflictMarkers('a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> main\n'), ['2: <<<<<<< HEAD', '4: =======', '6: >>>>>>> main']);
  assert.deepEqual(conflictMarkers('Title\n=======\n\ntext <<<<<<< inline\n'), ['2: ======='], 'a heading underline alone');
  const git = (out) => (args) => out[args[0] === 'diff' ? 'diff' : args[0]] ?? '';
  const read = (texts) => (f) => texts[f];
  assert.deepEqual(problems(git({}), read({})), []);
  const found = problems(
    git({
      diff: 'apps/api/src/a.ts\n',
      status: ' M apps/api/src/b.ts\n?? apps/api/src/c.ts\n',
      grep: 'apps/api/src/d.ts\napps/web/public/e.md\n',
    }),
    read({ 'apps/api/src/d.ts': '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n', 'apps/web/public/e.md': '>>>>>>> quoted\n' }),
  );
  assert.equal(found.length, 3, found.join('\n'));
  assert.match(found[0], /unmerged files:\n {2}apps\/api\/src\/a\.ts/);
  assert.match(found[1], /not committed[\s\S]*b\.ts[\s\S]*c\.ts/);
  assert.match(found[2], /conflict markers in apps\/api\/src\/d\.ts/);
});

test('a Worker bundle over its limit, or none, fails the size check; its source map does not count', () => {
  const folder = mkdtempSync(join(tmpdir(), 'bundle-'));
  try {
    assert.equal(verdict(bundleKib(folder)).ok, false);
    writeFileSync(join(folder, 'index.js.map'), 'x'.repeat(5_000_000));
    writeFileSync(join(folder, 'index.js'), 'x'.repeat(MAX_KIB * 1024));
    assert.deepEqual([bundleKib(folder), verdict(bundleKib(folder)).ok], [MAX_KIB, true]);
    writeFileSync(join(folder, 'more.wasm'), 'x');
    assert.equal(verdict(bundleKib(folder)).ok, false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const ci = readFileSync(new URL('../../../.github/workflows/js.yml', import.meta.url), 'utf8');
  assert.match(
    ci,
    /cf deploy --dry-run\n.*apps\/api\n\s+- run: node scripts\/deploy\/bundle-size\.mjs/,
    'CI measures what it has just built',
  );
});

test('every rate limiter is bound on both sites: with one missing, its limit holds nothing and says nothing', () => {
  for (const w of [STABLE, BETA])
    for (const [name, limit] of Object.entries({
      RL_AUTH: 10,
      RL_ANON: 300,
      RL_ANON_IP: 60,
      RL_PUBLIC: 60,
      RL_PAIR: 60,
      RL_ME: 120,
      RL_MAP: 300,
    }))
      assert.deepEqual(w.env[name]?.simple, { limit, period: 60 }, name);
});

const reset = () => readFileSync(new URL('../scripts/deploy/reset-riders.sql', import.meta.url), 'utf8');

function rehearsal(through) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = migrationFiles();
  let applied = 0;
  const migrate = (end = files.length) => {
    while (applied < end) {
      db.exec(readFileSync(new URL(files[applied], MIGRATIONS), 'utf8'));
      applied++;
    }
  };
  migrate(through);
  const scalar = (sql) => Object.values(db.prepare(sql).get())[0];
  const commands = [];
  const cf = (args) => {
    if (args[1] === 'raw') {
      const [{ sql }] = JSON.parse(args.at(-1));
      const rows = db.prepare(sql).all().map(Object.values);
      return JSON.stringify([{ success: true, results: { rows } }]);
    }
    commands.push(args);
    if (args[1] === 'migrations') migrate();
  };
  return { db, migrate, scalar, commands, cf };
}

test('migration 0033 itself refuses an old user, including one with no email', () => {
  const { db, migrate } = rehearsal(32);
  db.exec("INSERT INTO users(id, created, last_seen) VALUES ('old', 1, 1)");
  assert.throws(() => migrate(), /CHECK constraint failed/);
});

test('reset once per site, before the first deploy, and keep later setups', () => {
  for (const [mode, worker, through] of [
    ['production', STABLE, 19],
    ['beta', BETA, 27],
    ['beta', BETA, 31],
  ]) {
    const { db, commands, scalar, cf } = rehearsal(through);
    const id = worker.env.DB.id;
    const run = () => deploy(id, mode, 'commit', cf);
    db.exec(`INSERT INTO users(id, email, created, last_seen) VALUES ('u', 'rider@example.test', 1, 1);
      INSERT INTO sessions(token_hash, user_id, kind, created, last_seen, client)
        VALUES ('p','u','device',1,1,'ios/3.12.2'), ('w','u','device',1,1,'ios-watch/3.12.2');
      INSERT INTO profiles VALUES ('u','{}',1);
      INSERT INTO feedback(id,user_id,created,kind,note,platform,reply_to) VALUES ('f','u',1,'other','','ios','rider@example.test');
      INSERT INTO crowd_stats VALUES ('A1','A','sat',1,1,0)`);
    if (through >= 29) db.exec("UPDATE sessions SET phone='p' WHERE token_hash='w'");
    if (through >= 21) db.exec("INSERT INTO kv_copies VALUES ('config:minClient','{}',1)");
    if (through < 28) db.exec("INSERT INTO magic_links(token_hash,email,created,expires) VALUES ('m','rider@example.test',1,2)");
    assert.throws(run, /reset/i);
    assert.deepEqual(commands, []);
    assert.equal(scalar('SELECT count(*) FROM users'), 1);
    db.exec(reset());
    run();
    const expected = [
      ['d1', 'migrations', 'apply', id],
      ['deploy', ...(mode === 'beta' ? ['--mode', 'beta'] : []), '--message', 'commit'],
    ];
    assert.deepEqual(commands, expected);
    for (const table of ['users', 'sessions', 'profiles', 'feedback']) assert.equal(scalar(`SELECT count(*) FROM ${table}`), 0);
    assert.equal(scalar("SELECT count(*) FROM sqlite_schema WHERE name='magic_links'"), 0);
    assert.equal(scalar('SELECT count(*) FROM crowd_stats'), 1);
    if (through >= 21) assert.equal(scalar('SELECT count(*) FROM kv_copies'), 1);
    db.exec("INSERT INTO users(id,created,last_seen) VALUES ('new',1,1)");
    db.exec(reset());
    run();
    assert.deepEqual(commands, [...expected, ...expected]);
    assert.equal(scalar('SELECT id FROM users'), 'new');
  }
});

test('an aborted migration, a failed deploy or a late old-Worker write cannot certify a cutover', () => {
  const { db, cf, scalar } = rehearsal(27);
  const run = (execute) => deploy(STABLE.env.DB.id, 'production', 'commit', execute);
  assert.throws(() => run(() => '[]'));
  assert.throws(() => run((args) => (args[1] === 'migrations' ? undefined : cf(args))));
  assert.throws(
    () =>
      run((args) => {
        if (args[0] === 'deploy') throw Error('failed deploy');
        return cf(args);
      }),
    /failed deploy/,
  );
  const write = () => db.exec("INSERT INTO users(id,created,last_seen) VALUES ('late',1,1)");
  assert.throws(() =>
    run((args) => {
      if (args[0] === 'deploy') write();
      return cf(args);
    }),
  );
  assert.equal(scalar('SELECT count(*) FROM clean_start'), 0);
  assert.throws(() => run(cf), /reset/i);
});

test('a mismatched site or unrecognised marker cannot bypass the reset', () => {
  const { db, cf, commands } = rehearsal(31);
  assert.throws(() => deploy(BETA.env.DB.id, 'production', 'commit', cf), /D1 id/);
  db.exec(`CREATE TABLE clean_start (deployed INTEGER);
    INSERT INTO clean_start VALUES (0);
    INSERT INTO users(id,created,last_seen) VALUES ('old',1,1)`);
  assert.throws(() => deploy(BETA.env.DB.id, 'beta', 'commit', cf), /reset/i);
  assert.deepEqual(commands, []);
});
