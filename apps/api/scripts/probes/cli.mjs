export function cli(script, USAGE, args = process.argv.slice(2)) {
  const usage = (why) => {
    console.error(`${script}: ${why}\n\n${USAGE}`);
    process.exit(2);
  };
  if (args.includes('--help')) {
    console.log(USAGE);
    process.exit(0);
  }
  const opt = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    if (i < 0) return fallback;
    const v = args.splice(i, 2)[1];
    if (v === undefined || v.startsWith('--')) usage(`--${name} needs a value`);
    return v;
  };
  return { args, usage, opt };
}
