// CSV import/export: one row per credential, so the file opens in any spreadsheet
// and can be written by hand from the template. Pure - no browser globals - so the
// options page can import the template and the unit tests can import all of it.

export const CSV_HEADER = Object.freeze(['name', 'instance', 'url', 'username', 'password', 'note']);

// A spreadsheet runs a cell that starts with one of these as a formula. The export is
// full of passwords, so every such value is written with a leading apostrophe (which
// the spreadsheet hides) and the apostrophe is removed again on import. Values that
// already start with apostrophes before one of these get one more, so it round-trips.
const FORMULA_LIKE = /^'*[=+\-@\t\r]/;

function protect(value) {
  const v = String(value ?? '');
  return FORMULA_LIKE.test(v) ? `'${v}` : v;
}

function unprotect(value) {
  return /^'+[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

function quote(value) {
  const v = protect(value);
  return /[",\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v;
}

/** rows -> CSV text with CRLF line ends (what spreadsheets expect). */
export function toCsv(rows) {
  return rows.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

/** RFC 4180 CSV -> rows of strings. Tolerates a BOM, LF or CRLF, and a missing last newline. */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(unprotect(cell)); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(unprotect(cell));
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(unprotect(cell)); rows.push(row); }
  return rows;
}

/**
 * What a person types in the url column -> a site pattern. A pattern with '*' is kept
 * as typed. A plain page address covers its folder: http://host/HRM/Login.aspx ->
 * http://host/HRM/* - so two apps on one host stay apart. '' when it is not a URL.
 */
export function patternFromUrl(value) {
  const v = String(value ?? '').trim();
  if (v.includes('*')) return v;
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) return '';
    return `${u.origin}${u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1)}*`;
  } catch {
    return '';
  }
}

/** Sites -> header + one row per credential in chain (priority) order. */
export function sitesToRows(sites) {
  const rows = [[...CSV_HEADER]];
  for (const site of sites) {
    const base = [site.label ?? '', site.instance ?? '', site.urlPattern ?? ''];
    const creds = [...(site.credentials ?? [])].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    if (!creds.length) rows.push([...base, '', '', '']); // keeps a site with no sets yet
    for (const c of creds) rows.push([...base, c.username ?? '', c.password ?? '', c.note ?? '']);
  }
  return rows;
}

const hostOf = (pattern) => {
  const m = /^[^:]*:\/\/([^/]*)/.exec(pattern);
  return m && !m[1].includes('*') ? m[1] : pattern;
};

/**
 * Rows -> partial sites (no ids; the vault assigns them). Columns are found by header
 * name, in any order and any case. Rows with the same url + instance form one site,
 * in file order = chain order.
 * @returns {{sites: object[], errors: string[]}}
 */
export function rowsToSites(rows) {
  const header = (rows[0] ?? []).map((h) => String(h).trim().toLowerCase());
  const col = Object.fromEntries(CSV_HEADER.map((name) => [name, header.indexOf(name)]));
  if (col.url < 0) throw new Error('This file has no "url" column. Start from the template.');

  const sites = new Map();
  const errors = [];
  rows.slice(1).forEach((row, i) => {
    const get = (name) => (col[name] >= 0 ? String(row[col[name]] ?? '') : '');
    if (row.every((cell) => !String(cell).trim())) return; // blank line
    const line = i + 2;
    const urlPattern = patternFromUrl(get('url'));
    if (!urlPattern) {
      errors.push(`line ${line}: "${get('url')}" is not a web address or pattern`);
      return;
    }
    const instance = get('instance').trim();
    const key = `${urlPattern.toLowerCase()}|${instance.toLowerCase()}`;
    if (!sites.has(key)) {
      sites.set(key, { label: get('name').trim() || hostOf(urlPattern), instance, urlPattern, credentials: [] });
    }
    const username = get('username').trim();
    const password = get('password'); // verbatim: spaces in a password can be real
    if (!username && !password) return; // a site with no sets yet
    const site = sites.get(key);
    site.credentials.push({ username, password, note: get('note'), priority: site.credentials.length });
  });
  return { sites: [...sites.values()], errors };
}

/** What "Download template" gives someone filling the file in by hand. */
export const CSV_TEMPLATE = toCsv([
  [...CSV_HEADER],
  ['PeoplesHR', 'Local', 'http://localhost:5000/*', 'admin@example.com', 'change-me', 'Tried first'],
  ['PeoplesHR', 'Local', 'http://localhost:5000/*', 'tester@example.com', 'change-me-too', 'Tried if the first fails'],
  ['PeoplesHR', 'QA server', 'http://localhost:5000/*', 'qa@example.com', 'change-me', 'Same address, other instance'],
  ['Jira', '', 'https://jira.example.com/login', 'me@example.com', 'change-me', 'A page address works too'],
]);
