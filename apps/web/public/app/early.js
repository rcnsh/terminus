(() => {
  if (navigator.serviceWorker?.controller) return;
  const MAX_ERROR_M = 200;
  const KNOWN = { maximumAge: 600_000, timeout: 100 };
  const read = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const clock = read('terminus.clock');
  const hour12 =
    clock === '12' ||
    (clock !== '24' && new Intl.DateTimeFormat(window.i18n?.locale ?? [], { hour: 'numeric' }).resolvedOptions().hour12 === true);

  const known = async () => {
    const state = await navigator.permissions?.query({ name: 'geolocation' }).then(
      (p) => p.state,
      () => null,
    );
    if (state !== 'granted' || !navigator.geolocation) return { place: null, isFixComing: false };
    const place = await new Promise((resolve) => navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), KNOWN));
    return { place, isFixComing: true };
  };

  const errorOf = (place, at) => Math.round((place.coords.accuracy || 0) + (Math.max(0, at - place.timestamp) / 1000) * 1.3);
  const ask = (path, place, at) => {
    const q = new URLSearchParams(hour12 ? { h12: '1' } : {});
    if (place) {
      const { latitude, longitude } = place.coords;
      q.set('lat', latitude.toFixed(4));
      q.set('lon', longitude.toFixed(4));
      q.set('acc', String(errorOf(place, at)));
    }
    const query = String(q);
    const from = performance.now();
    const reply = fetch(`${path}${query && `?${query}`}`, {
      credentials: 'same-origin',
      headers: { 'accept-language': window.i18n?.header ?? 'en' },
      signal: AbortSignal.timeout?.(20_000),
    });
    reply.catch(() => {});
    return { reply, from };
  };

  window.terminusAsked = known()
    .then(({ place, isFixComing }) => {
      const sentAt = Date.now();
      const isUsable = place !== null && errorOf(place, sentAt) <= MAX_ERROR_M;
      const day = isUsable || !isFixComing ? ask('/api/me/day', place, sentAt) : undefined;
      return { place, sentAt, day, next: ask('/api/me/next', place, sentAt) };
    })
    .catch(() => null);
})();
