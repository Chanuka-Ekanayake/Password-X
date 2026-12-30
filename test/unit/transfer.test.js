import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, toCsv, sitesToRows, rowsToSites, patternFromUrl, CSV_TEMPLATE, CSV_HEADER } from '../../src/background/transfer.js';

test('parseCsv handles quotes, embedded commas, quotes and newlines, CRLF and a BOM', () => {
  const text = '﻿a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n1,,3\n';
  assert.deepEqual(parseCsv(text), [
    ['a', 'b', 'c'],
    ['x, y', 'say "hi"', 'line1\nline2'],
    ['1', '', '3'],
  ]);
});

test('toCsv -> parseCsv round-trips awkward values exactly, including spreadsheet-formula lookalikes', () => {
  const rows = [CSV_HEADER, ['n', '', 'https://a.com/*', 'u', '=SUM(A1)', 'x,"y"'], ['n', '', 'u', "'=x", '-pass', '@me']];
  const back = parseCsv(toCsv(rows));
  assert.deepEqual(back, rows);
  // ...and nothing in the file itself starts with a formula character.
  for (const line of toCsv(rows).split('\r\n')) {
    for (const cell of line.split(',')) assert.doesNotMatch(cell.replace(/^"/, ''), /^[=+\-@]/);
  }
});

test('patternFromUrl: a pasted page address becomes a folder-wide pattern; a pattern stays as typed', () => {
  assert.equal(patternFromUrl('https://app.example.com/login?next=/'), 'https://app.example.com/*');
  assert.equal(patternFromUrl('http://localhost:5000/HRM/Login.aspx'), 'http://localhost:5000/HRM/*');
  assert.equal(patternFromUrl('*://*/HRM/*'), '*://*/HRM/*');
  assert.equal(patternFromUrl('  https://a.com/*  '), 'https://a.com/*');
  assert.equal(patternFromUrl('not a url'), '');
});

test('sites <-> rows: one row per credential, in chain order, and empty sites survive', () => {
  const sites = [
    { label: 'HRM', instance: 'Local', urlPattern: 'http://localhost/HRM/*', credentials: [
      { username: 'b', password: '2', note: '', priority: 1 },
      { username: 'a', password: '1', note: 'admin', priority: 0 },
    ] },
    { label: 'Jira', instance: '', urlPattern: 'https://jira/*', credentials: [] },
  ];
  const rows = sitesToRows(sites);
  assert.deepEqual(rows, [
    CSV_HEADER,
    ['HRM', 'Local', 'http://localhost/HRM/*', 'a', '1', 'admin'],
    ['HRM', 'Local', 'http://localhost/HRM/*', 'b', '2', ''],
    ['Jira', '', 'https://jira/*', '', '', ''],
  ]);
  const back = rowsToSites(rows);
  assert.equal(back.sites.length, 2);
  assert.deepEqual(back.sites[0].credentials.map((c) => [c.username, c.priority]), [['a', 0], ['b', 1]]);
  assert.deepEqual(back.sites[1].credentials, []);
});

test('rowsToSites: columns by header name in any order, same url but different instance = two sites', () => {
  const rows = [
    ['Password', 'URL', 'Username', 'Instance'],
    ['1', 'http://localhost/HRM/*', 'dev', 'Dev DB'],
    ['2', 'http://localhost/HRM/*', 'qa', 'QA DB'],
  ];
  const { sites, errors } = rowsToSites(rows);
  assert.deepEqual(errors, []);
  assert.deepEqual(sites.map((s) => [s.instance, s.credentials[0].username]), [['Dev DB', 'dev'], ['QA DB', 'qa']]);
  assert.equal(sites[0].label, 'localhost', 'no name column: the host names the site');
});

test('rowsToSites reports bad rows by line number and skips blank lines', () => {
  const { sites, errors } = rowsToSites([CSV_HEADER, ['', '', '', '', '', ''], ['x', '', 'not a url', 'u', 'p', '']]);
  assert.equal(sites.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /line 3/);
  assert.throws(() => rowsToSites([['foo', 'bar']]), /url/i, 'a file without a url column is not ours');
});

test('the template parses cleanly into example sites', () => {
  const { sites, errors } = rowsToSites(parseCsv(CSV_TEMPLATE));
  assert.deepEqual(errors, []);
  assert.ok(sites.length >= 2);
});
