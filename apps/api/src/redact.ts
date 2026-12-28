const SECRET_FIELD =
  '"(?:token|access_?token|refresh_?token|id_?token|userid|user_?id|deviceid|device_?id|authorization|password|passwd|secret|api_?key|x-api-key)"';

export function redactDetail(detail: string): string {
  return detail
    .replace(new RegExp(`(${SECRET_FIELD}\\s*:\\s*)(?:"(?:\\\\.|[^"\\\\])*"|-?\\d[\\d.eE+-]*)`, 'gi'), '$1"[redacted]"')
    .replace(new RegExp(`(${SECRET_FIELD}\\s*:\\s*")(?:\\\\.|[^"\\\\])*$`, 'i'), '$1[redacted]')
    .replace(/eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g, '[redacted]')
    .replace(/(Bearer\s+)[\w.~+/=-]+/gi, '$1[redacted]');
}
