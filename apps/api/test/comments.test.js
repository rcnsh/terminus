import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SYNTAX, commentLines, lowered, moved, ratchet, strip, tally } from '../../../scripts/comments.mjs';

const lines = (text, kind) => commentLines(text, SYNTAX[kind]).lines;

test('JS: line and block comments, not slashes inside strings, templates or regexes', () => {
  const src = [
    "const url = 'https://terminus.run'; // trailing",
    '/* block',
    '   spans */',
    'const re = /\\/\\/not/g;',
    'const t = `a ${b /* inside */} // not`;',
    'const d = a / b / c;',
    '// oxlint-disable-next-line no-control-regex',
    '/** doc */',
  ].join('\n');
  assert.deepEqual(lines(src, 'js'), [1, 2, 3, 5, 8]);
});

test('Kotlin and Swift: nested blocks, string templates and raw strings', () => {
  const kt = ['/* a /* b */ still */', 'val s = "${x // no}" // yes', 'val t = """// no"""'].join('\n');
  assert.deepEqual(lines(kt, 'kotlin'), [1, 2]);
  const swift = ['let a = "\\(x) // no" // yes', 'let r = #"// no"#', '#expect(a == b)', '/// doc', '// swift-tools-version: 6.0'].join(
    '\n',
  );
  assert.deepEqual(lines(swift, 'swift'), [1, 4]);
});

test('shell, Python and YAML: hashes that start a word, shebangs and pinned versions stay', () => {
  const sh = ['#!/usr/bin/env bash', 'echo "${#arr[@]}" # count', "echo 'a # b'", '# shellcheck disable=SC2086'].join('\n');
  assert.deepEqual(lines(sh, 'sh'), [2]);
  assert.deepEqual(lines('- uses: actions/checkout@abc # v7.0.1\n# why', 'yaml'), [2]);
  assert.deepEqual(lines("x = '#'  # real\ns = '''\n# in a string\n'''", 'py'), [1]);
});

test('HTML: comments in its style and script count, markup inside a script does not', () => {
  const html = [
    '<!-- a -->',
    '<style>',
    '  /* css */ p { }',
    '</style>',
    '<script type="module">',
    "  const s = '<!-- no -->'; // js",
    '</script>',
  ].join('\n');
  assert.deepEqual(lines(html, 'html'), [1, 3, 6]);
});

test('shell: a heredoc is text, not comments, until its delimiter', () => {
  const sh = [
    'cat > lock <<EOF',
    '# written to the file',
    'EOF',
    '# real',
    "cat <<-'END'",
    '\t# also text',
    '\tEND',
    'echo $((1<<2)) # real',
  ].join('\n');
  assert.deepEqual(lines(sh, 'sh'), [4, 8]);
});

test('shell: a quoted string runs over its lines, and a backslash does not escape in single quotes', () => {
  const sh = [
    "awk '",
    '  # heading',
    '  { print $1 }',
    "' file # real",
    'echo "first',
    '  # still the message"',
    "tr '\\' '/' # real",
    "sh -c '",
    '  # the inner script',
    "' # real",
  ].join('\n');
  assert.deepEqual(lines(sh, 'sh'), [4, 7, 10]);
  assert.equal(strip("awk '\n  # heading\n  { print $1 }\n' file # gone\n", SYNTAX.sh), "awk '\n  # heading\n  { print $1 }\n' file\n");
  assert.deepEqual(lines("x = 'one\n# real\ny = 'two'\n", 'py'), [2]);
});

test('shell: a backslash escapes a quote outside a string and inside an ANSI-C string', () => {
  const apostrophe = "echo don\\'t\necho 'a # b'\n";
  assert.deepEqual(lines(apostrophe, 'sh'), []);
  assert.equal(strip(apostrophe, SYNTAX.sh), apostrophe);
  assert.deepEqual(lines('echo \\"\n# real\necho "a # b"\n', 'sh'), [2]);
  assert.deepEqual(lines("x=$'can\\'t' # real\n# real\necho done\n", 'sh'), [1, 2]);
  assert.deepEqual(lines("echo it$'\\'s' # real\necho 'a # b'\n", 'sh'), [1]);
  assert.deepEqual(lines("x=\\$'a\\' # real\necho 'a # b'\n", 'sh'), [1]);
  assert.deepEqual(lines('echo a \\\n# real\n', 'sh'), [2]);
});

test('shell: a command substitution inside double quotes is code until it closes', () => {
  const dated = 'x="$(\n  date # real\n)"\necho "$x # text"\n';
  assert.deepEqual(lines(dated, 'sh'), [2]);
  assert.equal(strip(dated, SYNTAX.sh), 'x="$(\n  date\n)"\necho "$x # text"\n');
  assert.deepEqual(lines('out="$(\n  grep "x # text" file # real\n) # text"\n', 'sh'), [2]);
  assert.deepEqual(lines('x="$(echo "$(\n  date # real\n) # text") # text"\n', 'sh'), [2]);
  assert.deepEqual(lines('x="`\n  date # real\n` # text"\n', 'sh'), [2]);
  assert.deepEqual(lines('echo "\\$( # text"\necho "$((1<<n)) # text"\n# real\n', 'sh'), [3]);
  const picked = [
    'os="$(',
    '  case "$(uname)" in',
    '    Darwin) echo "mac # text" ;; # real',
    '    (Linux) echo linux ;;',
    '    *) echo other ;;',
    '  esac',
    ') # text"',
    'case=1 # real',
    'echo "$(echo case) # text"',
  ].join('\n');
  assert.deepEqual(lines(picked, 'sh'), [3, 8]);
});

test('strip leaves blank lines inside strings and keeps tokens apart', () => {
  assert.equal(strip('const s = `a\n\n\n\nb`;\n', SYNTAX.js), 'const s = `a\n\n\n\nb`;\n');
  assert.equal(strip('x = a+/**/+b;\nreturn/**/x;\n', SYNTAX.js), 'x = a+ +b;\nreturn x;\n');
  assert.equal(strip('a();\n\n// gone\n\nb();\n', SYNTAX.js), 'a();\n\nb();\n');
});

test('a renamed file carries its allowance from the path that went', () => {
  const counts = { 'apps/api/src/renamed-config.ts': { lines: [1, 2, 3] } };
  assert.deepEqual(moved(counts, { 'apps/api/src/gone-config.ts': 5, 'apps/api/src/http.ts': 1 }), {
    'apps/api/src/renamed-config.ts': 3,
    'apps/api/src/http.ts': 1,
  });
});

test('strip removes comments and the lines they stood on, and leaves code alone', () => {
  const src = ['// gone', 'const a = 1; // gone', '', '/*', ' * gone', ' */', 'const b = "//kept";', ''].join('\n');
  assert.equal(strip(src, SYNTAX.js), ['const a = 1;', '', 'const b = "//kept";', ''].join('\n'));
});

test('the ratchet fails a file over its allowance, a new file with any, and only ever lowers', () => {
  const counts = { 'a.ts': { lines: [1, 2, 3] }, 'b.ts': { lines: [1] }, 'new.ts': { lines: [4] } };
  const baseline = { 'a.ts': 2, 'b.ts': 5, 'gone.ts': 3 };
  assert.deepEqual(
    ratchet(counts, baseline).map((o) => [o.path, o.count, o.allowed]),
    [
      ['a.ts', 3, 2],
      ['new.ts', 1, 0],
    ],
  );
  assert.deepEqual(lowered(counts, baseline), { 'a.ts': 2, 'b.ts': 1 });
});

test('the repo is at or under its baseline, and the baseline is as low as the repo', () => {
  const baseline = JSON.parse(readFileSync(new URL('../../../scripts/comments-baseline.json', import.meta.url), 'utf8'));
  const counts = tally();
  assert.deepEqual(
    ratchet(counts, baseline).map((o) => `${o.path}: ${o.count} > ${o.allowed}`),
    [],
    'delete the comments, or move a decision into an ADR (docs/adr/0018-no-comments.md)',
  );
  assert.deepEqual(baseline, lowered(counts, baseline), 'run node scripts/comments.mjs --update to lower the baseline');
});
