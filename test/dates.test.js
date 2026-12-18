import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTicketDate, looksLikeDate } from '../src/lib/dates.js';

test('parseTicketDate parses Russian and numeric dates with times and cinema venues', () => {
  assert.deepEqual(
    parseTicketDate('25.07 19:30', {}, '2026-07-01'),
    { date: '2026-07-25', time: '19:30', rest: '' },
  );
  assert.deepEqual(
    parseTicketDate('25 июля в 19:00', {}, '2026-07-01'),
    { date: '2026-07-25', time: '19:00', rest: '' },
  );
  assert.deepEqual(
    parseTicketDate('20.12 19:30 Arc Cinema', {}, '2026-12-18'),
    { date: '2026-12-20', time: '19:30', rest: 'arc cinema' },
  );
  assert.deepEqual(
    parseTicketDate('завтра в 8 вечера', {}, '2026-12-18'),
    { date: '2026-12-19', time: '20:00', rest: '' },
  );
  assert.deepEqual(
    parseTicketDate('19:30', { date: '2026-12-22', end_date: '2026-12-22' }, '2026-12-18'),
    { date: '2026-12-22', time: '19:30', rest: '' },
  );
});

test('looksLikeDate distinguishes dates from movie titles', () => {
  assert.equal(looksLikeDate('25 июля в 19:00'), true);
  assert.equal(looksLikeDate('32.13 25:99'), true);
  assert.equal(looksLikeDate('Терминатор 2'), false);
  assert.equal(looksLikeDate('Hades 2'), false);
});
