import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCardSummary, buildEventFile, rejectReason } from '../src/event.ts';
import { regionOf } from '../src/regions.ts';
import type { TopDeckEvent, TopDeckTable } from '../src/topdeck.ts';

function table(a: string, b: string, winner: string | null, games: [number, number] | null = [2, 1]): TopDeckTable {
  return {
    table: 1,
    players: [
      { name: `Name ${a}`, id: a, leader: `Legend ${a}` },
      { name: `Name ${b}`, id: b, leader: `Legend ${b}` },
    ],
    winner: winner === 'Draw' ? 'Draw' : winner ? `Name ${winner}` : null,
    winner_id: winner,
    winner_games: games?.[0] ?? null,
    loser_games: games?.[1] ?? null,
    status: 'Completed',
  };
}

function event(overrides: Partial<TopDeckEvent> = {}): TopDeckEvent {
  const ids = Array.from({ length: 120 }, (_, i) => `p${i}`);
  return {
    TID: 'test-event',
    tournamentName: 'Test Event',
    swissNum: 7,
    topCut: 8,
    startDate: 1790000000,
    game: 'Riftbound',
    format: 'Constructed',
    standings: ids.map((id, i) => ({
      name: `Name ${id}`,
      id,
      leader: `Legend ${id}`,
      wins: 7 - (i % 7),
      losses: i % 7,
      draws: 0,
      metrics: { OWR: 55.5, GWR: 60, OGWR: 52.1 },
      deckObj: {
        Legend: { [`Legend ${id}`]: { id: 'AAA-001', count: 1 } },
        Mainboard: { Staple: { id: 'AAA-010', count: 3 }, ...(i < 30 ? { Shiny: { id: 'BBB-005', count: 3 } } : {}) },
        metadata: {} as never,
      },
    })),
    rounds: [
      { round: 1, tables: [table('p0', 'p1', 'p0'), table('p2', 'p3', 'p3', [2, 0]), table('p4', 'p5', 'Draw', [1, 1])] },
      { round: 'Top 8', tables: [table('p0', 'p3', 'p3')] },
    ],
    ...overrides,
  };
}

test('qualifying events pass, others say why not', () => {
  assert.equal(rejectReason(event()), null);
  // 5+ Swiss rounds with no cut, or 3+ with one.
  assert.equal(rejectReason(event({ swissNum: 5, topCut: 0 })), null);
  assert.equal(rejectReason(event({ swissNum: 4, topCut: 0 })), '4 Swiss rounds and no top cut');
  assert.equal(rejectReason(event({ swissNum: 3, topCut: 8 })), null);
  assert.equal(rejectReason(event({ swissNum: 2, topCut: 8 })), '2 Swiss rounds');
  assert.equal(rejectReason(event({ swissNum: undefined, topCut: undefined })), '0 Swiss rounds and no top cut');
  assert.equal(rejectReason(event({ standings: event().standings.slice(0, 50) })), null);
  assert.equal(rejectReason(event({ standings: event().standings.slice(0, 49) })), '49 players');
  assert.match(rejectReason(event({ rounds: [{ round: 1, tables: [table('p0', 'p1', 'p0', [1, 0])] }] }))!, /best-of-3/);
});

test('the event file carries no names or TopDeck IDs', () => {
  const file = buildEventFile(event());
  const text = JSON.stringify(file);
  assert.ok(!text.includes('Name p'));
  assert.ok(!/"p\d+"/.test(text));
  assert.equal(file.players.length, 120);
  assert.deepEqual(file.players[0], [0, 1, 7, 0, 0, 55.5, 60, 52.1]);
  assert.deepEqual(file.matches, [
    [1, 0, 1, 1, 2, 1],
    [1, 2, 3, 2, 2, 0],
    [1, 4, 5, 0, 1, 1],
    ['Top 8', 0, 3, 2, 2, 1],
  ]);
});

test('the card summary counts decklists per set and per card', () => {
  const summary = buildCardSummary(event());
  assert.equal(summary.decklists, 120);
  assert.deepEqual(summary.setDecks, { AAA: 120, BBB: 30 });
  assert.equal(summary.cards.Staple, 120);
  assert.equal(summary.cards.Shiny, 30);
});

const regions = {
  countries: { NA: ['United States'], EU: ['Hungary'], CN: ['China'] },
  boxes: { NA: [14, 72, -170, -50] as [number, number, number, number] },
};

test('regions come from the country, then the coordinates, else Online', () => {
  assert.equal(regionOf({ country: 'Hungary' }, regions), 'EU');
  assert.equal(regionOf({ country: 'Philippines' }, regions), 'Other');
  assert.equal(regionOf({ country: null, lat: 29.7, lng: -95.5 }, regions), 'NA');
  assert.equal(regionOf({ name: 'https://discord.gg/x', country: null, lat: null, lng: null }, regions), 'Online');
  assert.equal(regionOf(null, regions), 'Online');
});
