import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CardSummary } from '../src/event.ts';
import { liveFormats, normaliseName, placeEvents, suspectedBans, type BansConfig, type Period, type SetsConfig } from '../src/periods.ts';

const sets: SetsConfig = {
  sets: [
    { code: 'AAA', name: 'Alpha', released: '2026-01-01' },
    { code: 'BBB', name: 'Beta', released: '2026-04-01' },
  ],
  supplemental: ['PRM'],
};

const bans: BansConfig = {
  waves: [
    { id: 'w1', name: 'First bans', effective: '2026-02-01', banned: ['Old Staple', "Reaver's Row"] },
    { id: 'w2', name: 'Second bans', effective: '2026-05-01', banned: ['New Menace'] },
  ],
};

const day = (iso: string) => Date.parse(iso) / 1000;

function event(tid: string, date: string, setDecks: Record<string, number>, cards: Record<string, number>, decklists = 100) {
  const summary: CardSummary = { schema: 1, tid, decklists, setDecks, cards };
  return { tid, date: day(date), summary };
}

test('an event belongs to the newest main set a real share of its decklists use', () => {
  const { placements } = placeEvents(
    [event('early', '2026-03-25', { AAA: 100, BBB: 95, PRM: 60 }, { 'New Menace': 30 })],
    sets,
    bans,
  );
  // Played a week before Beta's release, with Beta cards: it is a Beta event. It still plays
  // New Menace, so it is before the second wave; the first wave's cards appear nowhere, so
  // that one goes by date.
  assert.equal(placements[0].period, 'BBB+w1');
});

test('a few stray cards of a new set do not move an event', () => {
  const { placements } = placeEvents([event('e', '2026-03-01', { AAA: 100, BBB: 5 }, {})], sets, bans);
  assert.equal(placements[0].period, 'AAA+w1');
});

test('ban waves follow the decklists, not the date', () => {
  const { placements, periods } = placeEvents(
    [
      event('before', '2026-01-10', { AAA: 100 }, { 'Old Staple': 40 }),
      // After the official date, but nobody has dropped the card yet.
      event('late', '2026-02-03', { AAA: 100 }, { "Reaver’s Row": 12 }),
      // Before the official date, but already playing to the new list.
      event('keen', '2026-01-28', { AAA: 100 }, { 'Something Else': 50 }),
    ],
    sets,
    bans,
  );
  assert.deepEqual(
    placements.map((p) => p.period),
    ['AAA', 'AAA', 'AAA+w1'],
  );
  assert.deepEqual(
    periods.map((p) => [p.id, p.label]),
    [
      ['AAA', 'Alpha'],
      ['AAA+w1', 'Alpha · First bans'],
    ],
  );
});

test('a wave whose cards are not in the format yet is not counted as past', () => {
  const { placements } = placeEvents(
    [
      // An Alpha event long after the second wave's date: New Menace is a Beta card, so the
      // second wave cannot be read from Alpha decklists and is not counted.
      event('alpha', '2026-01-20', { AAA: 100 }, { 'Old Staple': 20 }),
      event('alpha-late', '2026-03-01', { AAA: 100 }, {}),
      event('beta', '2026-04-10', { AAA: 100, BBB: 100 }, { 'New Menace': 30 }),
      event('beta-late', '2026-05-10', { AAA: 100, BBB: 100 }, {}),
    ],
    sets,
    bans,
  );
  assert.deepEqual(
    placements.map((p) => p.period),
    ['AAA', 'AAA+w1', 'BBB+w1', 'BBB+w2'],
  );
});

test('a wave only counts once every earlier wave has', () => {
  const { placements } = placeEvents([event('e', '2026-06-01', { AAA: 100, BBB: 100 }, { 'Old Staple': 10 })], sets, bans);
  assert.equal(placements[0].period, 'BBB');
});

test('events without set codes or decklists fall back to their date', () => {
  const { placements } = placeEvents(
    [event('uuid', '2026-04-10', {}, { 'Old Staple': 1 }, 80), event('thin', '2026-06-01', { BBB: 10 }, {}, 10)],
    sets,
    bans,
  );
  assert.equal(placements[0].period, 'BBB');
  assert.match(placements[0].reason, /no set codes/);
  assert.equal(placements[1].period, 'BBB+w2');
});

const threeSets: SetsConfig = {
  sets: [
    { code: 'AAA', name: 'Alpha', released: '2026-01-01' },
    { code: 'BBB', name: 'Beta', released: '2026-04-01' },
    { code: 'CCC', name: 'Gamma', released: '2026-07-01' },
  ],
  supplemental: [],
};
const legendSets = { sets: { AAA: ['Old, One', 'Old, Two'], BBB: ['Mid, One'], CCC: ['New, One'] } };

function noDecks(tid: string, date: string, legends: Record<string, number>) {
  return { ...event(tid, date, {}, {}, 0), legends };
}

test('a date-placed event whose Legends are all older is placed by its Legends', () => {
  const { placements } = placeEvents(
    [
      // In Gamma's months, but nobody on a Beta or Gamma Legend: an Alpha-only event.
      noDecks('alpha-only', '2026-08-01', { 'Old, One': 300, 'Old, Two': 200 }),
      // One format back is not told apart: Beta Legends are still in Gamma's field.
      noDecks('beta', '2026-08-01', { 'Old, One': 100, 'Mid, One': 100 }),
    ],
    threeSets,
    bans,
    {},
    legendSets,
  );
  assert.equal(placements[0].period, 'AAA+w1');
  assert.match(placements[0].reason, /placed by its Legends: 0% of 500 players on BBB or CCC Legends/);
  // Alpha's own ban wave applies, and not Beta's, which came after Beta's release.
  assert.match(placements[0].reason, /before the 2026-05-01 bans/);
  assert.equal(placements[1].period, 'CCC+w2');
});

test('an event with a real share of new Legends stays where its date puts it', () => {
  const { placements } = placeEvents(
    [noDecks('normal', '2026-08-01', { 'Old, One': 80, 'Mid, One': 10, 'New, One': 10 })],
    threeSets,
    bans,
    {},
    legendSets,
  );
  assert.equal(placements[0].period, 'CCC+w2');
  assert.match(placements[0].reason, /no decklists/);
});

test('Legends the config does not know count as new, and small events are left to their date', () => {
  const { placements } = placeEvents(
    [
      noDecks('unknown', '2026-08-01', { 'Old, One': 90, 'Brand, New': 10 }),
      noDecks('small', '2026-08-01', { 'Old, One': 20 }),
    ],
    threeSets,
    bans,
    {},
    legendSets,
  );
  assert.equal(placements[0].period, 'CCC+w2');
  assert.equal(placements[1].period, 'CCC+w2');
});

test('an unknown set code opens a provisional period and is reported', () => {
  const { placements, periods, warnings } = placeEvents([event('e', '2026-09-01', { AAA: 100, BBB: 100, CCC: 90 }, {})], sets, bans);
  assert.equal(placements[0].period, 'CCC+w2');
  assert.equal(periods.find((p) => p.set === 'CCC')?.provisional, true);
  assert.ok(warnings.some((w) => w.includes('CCC')));
});

test('overrides win', () => {
  const { placements } = placeEvents([event('e', '2026-06-01', { BBB: 100 }, {})], sets, bans, { e: 'AAA' });
  assert.equal(placements[0].period, 'AAA');
  assert.equal(placements[0].reason, 'pinned in config/overrides.json');
});

test('a banned card that no decklist ever held is reported as a possible typo', () => {
  const { warnings } = placeEvents([event('e', '2026-01-10', { AAA: 100 }, { 'Old Staple': 4, "Reaver's Row": 4 })], sets, {
    waves: [...bans.waves, { id: 'w3', name: 'Third', effective: '2026-08-01', banned: ['Mispelt Card', 'Unreleased'], neverPlayed: ['Unreleased'] }],
  });
  assert.ok(warnings.some((w) => w.includes('Mispelt Card')));
  assert.ok(!warnings.some((w) => w.includes('Unreleased')));
});

test('names match across apostrophe styles, case and a leading "The"', () => {
  assert.equal(normaliseName("The Arena’s Greatest"), normaliseName("arena's greatest"));
});

test('a widely played card that vanishes is suspected of being banned', () => {
  const events = [
    event('a', '2026-01-01', { AAA: 100 }, { Popular: 40, Niche: 3 }),
    event('b', '2026-01-08', { AAA: 100 }, { Popular: 35, Niche: 2 }),
    event('c', '2026-01-15', { AAA: 100 }, {}),
    event('d', '2026-01-22', { AAA: 100 }, {}),
  ];
  assert.deepEqual(suspectedBans(events, bans), ['Popular']);
});

test('keeps the current format, the one before it, and anything newer', () => {
  const period = (set: string, wave: string | null): Period => ({ id: wave ? `${set}+${wave}` : set, set, setName: set, provisional: false, wave, label: set });

  // Between the second wave and nothing newer: Beta under w2 now, Beta under w1 before it.
  const may = liveFormats(sets, bans, day('2026-06-01'));
  assert.equal(may.current, 'BBB+w2');
  assert.equal(may.previous, 'BBB+w1');
  assert.equal(may.previousStart, day('2026-04-01'));
  assert.ok(may.keeps(period('BBB', 'w2')));
  assert.ok(may.keeps(period('BBB', 'w1')));
  assert.ok(!may.keeps(period('AAA', 'w1')), 'two formats back is history');
  assert.ok(!may.keeps(period('AAA', null)));
  assert.ok(may.keeps(period('CCC', 'w2')), 'an unreleased set played early is kept');

  // Just after Beta's release: Beta is current, Alpha under w1 is previous, and events already
  // playing w2 ahead of its date are kept as the next format.
  const april = liveFormats(sets, bans, day('2026-04-10'));
  assert.equal(april.current, 'BBB+w1');
  assert.equal(april.previous, 'AAA+w1');
  assert.ok(april.keeps(period('AAA', 'w1')));
  assert.ok(april.keeps(period('BBB', 'w2')));
  assert.ok(!april.keeps(period('AAA', null)));

  // Before anything changed there is no previous format.
  const first = liveFormats(sets, bans, day('2026-01-10'));
  assert.equal(first.current, 'AAA');
  assert.equal(first.previous, null);
});
