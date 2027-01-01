export const TABS = ['now', 'buses', 'map', 'settings'];

const MAP_STOP = '#map/stop/';

export function mapStopOf(hash) {
  if (!hash.startsWith(MAP_STOP)) return null;
  try {
    return decodeURIComponent(hash.slice(MAP_STOP.length)) || null;
  } catch {
    return null;
  }
}

export function tabOf(hash) {
  if (hash === '#map' || hash.startsWith('#map/')) return 'map';
  if (hash === '#nearby') return 'buses';
  if (hash.startsWith('#settings')) return 'settings';
  if (hash.startsWith('#buses')) return 'buses';
  return 'now';
}
