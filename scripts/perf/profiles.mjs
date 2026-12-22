export const PROFILES = {
  wifi: { rttMs: 20, downBitsPerSecond: 30_000_000, upBitsPerSecond: 15_000_000 },
  slow4g: { rttMs: 150, downBitsPerSecond: 1_600_000, upBitsPerSecond: 750_000 },
};

export function profileNamed(name) {
  if (!Object.hasOwn(PROFILES, name)) throw new Error(`unknown profile ${name}: use ${Object.keys(PROFILES).join(' or ')}`);
  return PROFILES[name];
}
