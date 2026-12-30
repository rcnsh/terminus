export const TABS = ['now', 'buses', 'map', 'settings'];

export function tabOf(hash) {
  if (hash === '#map') return 'map';
  if (hash === '#nearby') return 'buses';
  if (hash.startsWith('#settings')) return 'settings';
  if (hash.startsWith('#buses')) return 'buses';
  return 'now';
}
