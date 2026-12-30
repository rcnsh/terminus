const interval = 12 * 60;
const crowds = ['low', 'medium', 'high'];

export function stubShuttle(svc, i, now) {
  const offset = ((svc.charCodeAt(0) * 7 + i * 5 + 1) % 12) * 60 + 10;
  const second = Math.round(now / 1000);
  const pass = Math.ceil((second - offset) / interval);
  const eta = offset + pass * interval - second;
  return {
    name: svc,
    nextArrivals: [0, 1].map((n) => ({ eta_s: eta + n * interval, passengers: crowds[(pass + i + n) % crowds.length] })),
  };
}
