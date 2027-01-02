export const PREVIEW = '/api/me/import/preview';
export const APPLY = '/api/me/import/apply';
export const REVIEW = 'a.b.c';

export const group = (kind, count, title, text = null, classes = []) => ({ kind, count, title, text, classes });
export const added = (count) =>
  group(
    'added',
    count,
    `Add ${count} classes`,
    'CS2030',
    Array.from({ length: count }, () => ({ name: 'CS2030', when: 'Mon 10:00–12:00', where: 'COM3-0120' })),
  );

export const adds = (count = 1, others = []) => ({
  review: REVIEW,
  needsConfirmation: false,
  title: `Add ${count} classes?`,
  action: 'Import',
  term: 'Sem 2',
  groups: [...(count ? [added(count)] : []), ...others],
});

export const replaces = (more = {}) => ({
  review: REVIEW,
  needsConfirmation: true,
  title: 'Replace imported classes?',
  action: 'Replace',
  term: 'Sem 2',
  groups: [
    group('missing', 1, '1 module not found', 'XX9999 has no classes in Sem 2'),
    group('removed', 1, 'Remove 1 class', 'MA2001', [{ name: 'MA2001', when: 'Wed 09:00–11:00', where: 'LT19' }]),
    group('kept', 1, 'Keep 1 class', 'CS2030', [{ name: 'CS2030', when: 'Mon 10:00–12:00', where: 'COM3-0120', note: 'Skipped' }]),
  ],
  ...more,
});
