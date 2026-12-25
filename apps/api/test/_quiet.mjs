const METHODS = ['error', 'warn', 'log'];

export async function logged(fn, methods = METHODS) {
  const lines = [];
  const real = Object.fromEntries(methods.map((m) => [m, console[m]]));
  for (const m of methods) console[m] = (...a) => lines.push(a.map(String).join(' '));
  try {
    return { value: await fn(), lines };
  } finally {
    Object.assign(console, real);
  }
}

export const quietly = async (fn) => (await logged(fn)).value;
export const collected = async (fn, methods) => (await logged(fn, methods)).lines;
