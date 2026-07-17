export const D = (value = 0) => new Decimal(value === null || value === undefined || value === '' ? 0 : value);

export function uid(prefix = 'op') {
  if (globalThis.crypto?.randomUUID) return `${prefix}_${crypto.randomUUID()}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function normalizeText(value) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDecimalInput(value) {
  const raw = normalizeText(value).replace(/\s/g, '');
  if (!raw) return '0';
  let cleaned = raw.replace(/[^0-9,.-]/g, '');
  const comma = cleaned.lastIndexOf(',');
  const dot = cleaned.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    if (comma > dot) cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    else cleaned = cleaned.replace(/,/g, '');
  } else if (comma >= 0) {
    cleaned = cleaned.replace(',', '.');
  }
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) throw new Error(`Número no válido: ${value}`);
  return D(cleaned).toString();
}

export function formatMoney(value, currency = 'EUR') {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(D(value).toDecimalPlaces(2).toString());
  return new Intl.NumberFormat('es-ES', {
    style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2
  }).format(number);
}

export function formatNumber(value, max = 8) {
  if (value === null || value === undefined || value === '') return '—';
  return new Intl.NumberFormat('es-ES', { maximumFractionDigits: max }).format(Number(D(value).toString()));
}

export function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(`${iso.slice(0, 10)}T12:00:00`);
  return new Intl.DateTimeFormat('es-ES').format(date);
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('es-ES', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
}

export function toIsoDate(spanishDate) {
  const match = normalizeText(spanishDate).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) throw new Error(`Fecha no reconocida: ${spanishDate}`);
  return `${match[3]}-${match[2]}-${match[1]}`;
}

export function toIsoDateTime(spanishDateTime) {
  const match = normalizeText(spanishDateTime).match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  return `${match[3]}-${match[2]}-${match[1]}T${match[4]}:${match[5]}:${match[6]}`;
}

export function downloadText(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function csvEscape(value) {
  const text = String(value ?? '');
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function deepClone(value) {
  return globalThis.structuredClone ? globalThis.structuredClone(value) : JSON.parse(JSON.stringify(value));
}

export function compareIso(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''));
}
