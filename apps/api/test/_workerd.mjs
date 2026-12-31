import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire, stripTypeScriptTypes } from 'node:module';

import defineSite from '../cloudflare.config.ts';

const from = (file, name) => createRequire(file).resolve(name);

function binary() {
  const miniflare = from(from(import.meta.filename, 'wrangler/package.json'), 'miniflare');
  const found = createRequire(miniflare)('workerd');
  return found.default ?? found;
}

export const source = (file) => stripTypeScriptTypes(fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'));

export async function workerd(t, modules) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminus-workerd-'));
  const names = Object.keys(modules);
  const { compatibilityDate, compatibilityFlags } = defineSite({ mode: 'beta' }).worker;
  for (const name of names) fs.writeFileSync(path.join(dir, name), modules[name]);
  fs.writeFileSync(
    path.join(dir, 'config.capnp'),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = (
    modules = [${names.map((n) => `(name = "${n}", esModule = embed "${n}")`).join(', ')}],
    compatibilityDate = "${compatibilityDate}",
    compatibilityFlags = ${JSON.stringify(compatibilityFlags)},
    globalOutbound = "main",
  ))],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "main")],
);`,
  );
  const child = spawn(binary(), ['serve', path.join(dir, 'config.capnp'), '--control-fd=3'], {
    stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
  });
  t.after(() => {
    child.kill();
    fs.rmSync(dir, { recursive: true });
  });
  const port = await new Promise((ok, no) => {
    let said = '';
    child.on('error', no);
    child.on('exit', (code) => no(new Error(`workerd stopped: ${code}`)));
    child.stdio[3].on('data', (d) => {
      said += d;
      const line = said.split('\n').find((l) => l.includes('"listen"') && l.endsWith('}'));
      if (line) ok(JSON.parse(line).port);
    });
  });
  return (target, headers) =>
    new Promise((ok, no) => {
      const got = [];
      const lines = [`GET ${target} HTTP/1.1`, 'Host: terminus.test', 'Connection: close', ...headers, '', ''];
      const socket = net.connect(port, '127.0.0.1', () => socket.write(Buffer.from(lines.join('\r\n'), 'utf8')));
      socket.on('data', (d) => got.push(d));
      socket.on('error', no);
      socket.on('end', () => {
        const [head, ...body] = Buffer.concat(got).toString().split('\r\n\r\n');
        ok({ status: Number(head.split(' ')[1]), body: body.join('\r\n\r\n') });
      });
    });
}
