import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BoundRiftEvent, BoundRiftEventData, BoundRiftMatch, BoundRiftStanding } from '../src/boundrift.ts';
import { boundRiftLocation, buildBoundRiftEventFile, buildStandingsEventFile, rejectData, rejectDetail, rejectListed, rejectStandings, standingsLocation } from '../src/boundriftEvent.ts';
import { regionOf } from '../src/regions.ts';

const SWISS = 11;
const CUT = 12;

function event(overrides: Partial<BoundRiftEvent> = {}): BoundRiftEvent {
  return {
    id: 2120125006,
    name: 'Regional Championship',
    location: '3150 Paradise Rd, Las Vegas, NV 89109, USA',
    latitude: 36.13,
    longitude: -115.15,
    startDatetime: '2026-12-11 17:00:00+00',
    lifecycleStatus: 'EVENT_FINISHED',
    gameplayFormatName: 'Constructed',
    source: 'playriftbound',
    externalUrl: 'https://events.playriftbound.com/en-US/events/1',
    phases: [
      { id: SWISS, orderInPhases: 1, roundType: 'SWISS', numberOfRounds: 2 },
      { id: CUT, orderInPhases: 2, roundType: 'SINGLE_ELIMINATION', numberOfRounds: 1 },
    ],
    rounds: [
      { id: 103, phaseId: CUT, roundNumber: 1, roundType: 'SINGLE_ELIMINATION' },
      { id: 101, phaseId: SWISS, roundNumber: 1, roundType: 'SWISS' },
      { id: 102, phaseId: SWISS, roundNumber: 2, roundType: 'SWISS' },
    ],
    ...overrides,
  };
}

const legendOf = (id: number) => `Legend ${id % 3}`;

function match(a: number, b: number, winner: number | null, games: [number, number] = [2, 1]): BoundRiftMatch {
  return {
    matchId: a * 1000 + b,
    status: 'COMPLETE',
    winningPlayerId: winner,
    gamesWonByWinner: winner ? games[0] : 1,
    gamesWonByLoser: winner ? games[1] : 1,
    gamesDrawn: winner ? 0 : 1,
    isBye: false,
    player1Id: a,
    player2Id: b,
    player1: { playerId: a, legendName: legendOf(a) },
    player2: { playerId: b, legendName: legendOf(b) },
  };
}

function data(players = 120, overrides: Partial<BoundRiftEventData> = {}): BoundRiftEventData {
  const ids = Array.from({ length: players }, (_, i) => i + 1);
  const pairs = (shift: number) => ids.filter((_, i) => i % 2 === 0).map((id, i) => match(id, ids[(2 * i + 1 + shift) % players], id));
  const standings: BoundRiftStanding[] = ids.map((id, i) => ({
    rank: i + 1, wins: 2, losses: 0, draws: 0, omwPct: 0.5, gwPct: 0.6667, ogwPct: 0.4, playerId: id, legendName: legendOf(id),
  }));
  const bye: BoundRiftMatch = { matchId: 1, status: 'COMPLETE', isBye: true, player1Id: 1, player2Id: null };
  return {
    event: event(),
    standings,
    provisional: false,
    matches: new Map([
      [101, [...pairs(0), bye]],
      [102, [...pairs(2), match(3, 4, null)]],
      [103, [match(1, 2, 2, [2, 0]), match(3, 4, 3), match(5, 6, 5), match(7, 8, 7)]],
    ]),
    ...overrides,
  };
}

test('converts a BoundRift event to the anonymised file, rounds in play order', () => {
  const file = buildBoundRiftEventFile(data());
  assert.equal(file.tid, 'br-2120125006');
  assert.equal(file.source, 'boundrift');
  assert.equal(file.url, 'https://events.playriftbound.com/en-US/events/1');
  assert.equal(file.date, Date.parse('2026-12-11T17:00:00Z') / 1000);
  assert.equal(file.swissRounds, 2);
  assert.equal(file.topCut, 8);
  assert.equal(file.players.length, 120);
  // Tiebreakers in percent, as TopDeck's files carry them; no names or IDs anywhere.
  assert.deepEqual(file.players[0], [file.legends.indexOf('Legend 1'), 1, 2, 0, 0, 50, 66.67, 40]);
  assert.doesNotMatch(JSON.stringify(file), /2120125006.*playerId|"Name/);

  const rounds = [...new Set(file.matches.map((m) => m[0]))];
  assert.deepEqual(rounds, [1, 2, 'Top 8']);
  // Byes are left out; a match with no winner is a draw with no game score.
  assert.equal(file.matches.filter((m) => m[0] === 1).length, 60);
  assert.ok(file.matches.some((m) => m[0] === 2 && m[3] === 0 && m[4] === null));
  const final = file.matches.find((m) => m[0] === 'Top 8')!;
  assert.deepEqual(final.slice(3), [2, 2, 0]);
});

test('reads a UVS event: Swiss over two days, then a ranked single-elimination cut', () => {
  const DAY2 = 13;
  const uvs = data(120, {
    event: event({
      phases: [
        { id: SWISS, orderInPhases: 1, roundType: 'SWISS', numberOfRounds: 1 },
        { id: DAY2, orderInPhases: 2, roundType: 'SWISS', numberOfRounds: 1 },
        { id: CUT, orderInPhases: 3, roundType: 'RANKED_SINGLE_ELIMINATION', numberOfRounds: 1 },
      ],
      rounds: [
        { id: 101, phaseId: SWISS, roundNumber: 1, roundType: 'PLAY_VS_OPPONENT' },
        { id: 102, phaseId: DAY2, roundNumber: 2, roundType: 'PLAY_VS_OPPONENT' },
        { id: 103, phaseId: CUT, roundNumber: 3, roundType: 'PLAY_VS_OPPONENT' },
      ],
    }),
  });
  // The two days' Swiss are counted together: one round each makes two, short of three.
  assert.equal(rejectDetail(uvs.event), '2 Swiss rounds');
  const file = buildBoundRiftEventFile(uvs);
  assert.equal(file.swissRounds, 2);
  assert.equal(file.topCut, 8);
  assert.deepEqual([...new Set(file.matches.map((m) => m[0]))], [1, 2, 'Top 8']);
});

test('takes the same qualifying rules as TopDeck events', () => {
  assert.equal(rejectData(data()), null);
  assert.equal(rejectData(data(50)), null);
  assert.equal(rejectData(data(49)), '49 players');
  assert.equal(rejectData(data(120, { provisional: true })), 'standings are provisional');

  const bo1 = data();
  for (const list of bo1.matches.values()) for (const m of list) if (m.winningPlayerId) [m.gamesWonByWinner, m.gamesWonByLoser] = [1, 0];
  assert.match(rejectData(bo1)!, /not best-of-3/);

  const running = data();
  running.matches.get(102)![0].status = 'IN_PROGRESS';
  assert.equal(rejectData(running), 'not finished');

  const swissRounds = (n: number, cut = true): Partial<BoundRiftEvent> => ({
    phases: [
      { id: SWISS, orderInPhases: 1, roundType: 'SWISS', numberOfRounds: n },
      ...(cut ? [{ id: CUT, orderInPhases: 2, roundType: 'SINGLE_ELIMINATION', numberOfRounds: 1 }] : []),
    ],
    rounds: Array.from({ length: n }, (_, i) => ({ id: 101 + i, phaseId: SWISS, roundNumber: i + 1, roundType: 'SWISS' })),
  });
  // 5+ Swiss rounds with no cut, or 3+ with one.
  assert.equal(rejectDetail(event(swissRounds(5, false))), null);
  assert.equal(rejectDetail(event(swissRounds(4, false))), '4 Swiss rounds and no top cut');
  assert.equal(rejectDetail(event(swissRounds(3))), null);
  assert.equal(rejectDetail(event(swissRounds(2))), '2 Swiss rounds');
  assert.equal(rejectDetail(event()), '2 Swiss rounds');
  assert.equal(rejectDetail(event({ ...swissRounds(6), rounds: [] })), null, 'falls back to the rounds the phases were set up for');
  assert.equal(rejectDetail(event({ ...swissRounds(5), gameplayFormatName: 'Sealed' })), 'format is Sealed');
  assert.equal(rejectDetail(event({ ...swissRounds(5), lifecycleStatus: 'EVENT_IN_PROGRESS' })), 'status is EVENT_IN_PROGRESS');
});

test('fetches UVS and PlayRiftbound events, and China’s for their standings, never TopDeck’s again', () => {
  const listed = { id: 1, name: 'x', startDatetime: '2026-12-01', lifecycleStatus: 'EVENT_FINISHED', matchesWithLegends: 400 };
  assert.equal(rejectListed({ ...listed, source: 'uvs' }), null);
  assert.equal(rejectListed({ ...listed, source: 'playriftbound' }), null);
  assert.equal(rejectListed({ ...listed, source: 'topdeck' }), 'source is topdeck');
  // China's report no matches with Legends at all, and are still wanted for their standings.
  assert.equal(rejectListed({ ...listed, source: 'loltcg', matchesWithLegends: 0 }), null);
  assert.equal(rejectListed({ ...listed, source: 'loltcg', lifecycleStatus: 'EVENT_IN_PROGRESS' }), 'status is EVENT_IN_PROGRESS');
  assert.equal(rejectListed({ ...listed, source: 'uvs', matchesWithLegends: 0 }), 'no matches with Legends');
});

test('places the venue by the address’s country, as TopDeck events are', () => {
  const config = { countries: { NA: ['USA'], EU: ['Germany', 'Croatia'], CN: ['China'] }, boxes: { CN: [18, 54, 73, 135] as [number, number, number, number] } };
  const at = (location: string | null, lat: number | null = null, lng: number | null = null) =>
    boundRiftLocation(event({ location, latitude: lat, longitude: lng }));

  assert.equal(regionOf(at('3150 Paradise Rd, Las Vegas, NV 89109, USA', 36.1, -115.2), config), 'NA');
  assert.equal(at('3150 Paradise Rd, Las Vegas, NV 89109, USA').city, 'Las Vegas');
  assert.equal(at('Messepiazza 1, 70629 Stuttgart, Germany').city, 'Stuttgart');
  assert.equal(at('Trg Lava Mirskog 3, 31000, Osijek, Croatia').city, 'Osijek');
  assert.equal(at('488 Swanston St, Carlton VIC 3053, Australia').city, 'Carlton');
  // Inside the China box by coordinates, but not China.
  assert.equal(regionOf(at('대한민국 서울특별시 서초구 강남대로 27 aT센터', 37.5, 127.0), config), 'Other');
  assert.equal(regionOf(at('Hong Kong', 22.3, 114.2), config), 'Other');
  // No address: the coordinates are all there is.
  assert.equal(regionOf(at(null, 31.2, 121.5), config), 'CN');
});

test('an event with no top cut publishes with a cut of 0 and only Swiss rounds', () => {
  const swissOnly = data(120, {
    event: event({ phases: [event().phases[0]], rounds: event().rounds.filter((r) => r.phaseId === SWISS) }),
  });
  const file = buildBoundRiftEventFile(swissOnly);
  assert.equal(file.topCut, 0);
  assert.equal(file.swissRounds, 2);
  assert.deepEqual([...new Set(file.matches.map((m) => m[0]))], [1, 2]);
});

test('a Chinese event publishes its standings alone: Legend and rank, no record, no matches', () => {
  const china = event({
    id: 2100000114,
    name: '第五赛季区域公开赛 青岛站',
    nameEn: 'Season 5 Regional Open - Qingdao',
    location: '上海市, 徐汇区',
    latitude: 35.92,
    longitude: 120.2,
    source: 'loltcg',
    phases: [{ id: 1, orderInPhases: 1, roundType: 'SWISS', numberOfRounds: 1 }],
    rounds: [{ id: 2, phaseId: 1, roundNumber: 1, roundType: 'SWISS' }],
  });
  const standings: BoundRiftStanding[] = Array.from({ length: 60 }, (_, i) => ({
    rank: 60 - i,
    playerId: 900 + i,
    wins: 0,
    losses: 0,
    draws: 0,
    legendName: i === 0 ? null : legendOf(i),
  }));

  assert.equal(rejectStandings(china, standings, false), null);
  assert.equal(rejectStandings(china, standings, true), 'standings are provisional');
  assert.equal(rejectStandings(china, standings.slice(0, 40), false), '39 players with a Legend');

  const file = buildStandingsEventFile(china, standings);
  assert.equal(file.name, 'Season 5 Regional Open - Qingdao');
  assert.equal(file.results, 'standings');
  assert.deepEqual(file.matches, []);
  assert.equal(file.topCut, 0);
  assert.equal(file.swissRounds, 0);
  assert.equal(file.players.length, 60);
  // In rank order, with the source's all-zero records left out rather than published as 0–0.
  assert.deepEqual(file.players[0].slice(1), [1, null, null, null, null, null, null]);
  assert.equal(file.legends[file.players[0][0]], legendOf(59));
  assert.equal(file.players[59][0], -1);

  const place = standingsLocation(china);
  assert.equal(place.country, 'China');
  assert.equal(place.city, 'Qingdao');
  assert.equal(regionOf(place, { countries: { CN: ['China'] }, boxes: {} } as never), 'CN');
  assert.equal(standingsLocation(event({ nameEn: 'City Challenge - Shanghai (Dec 12)' })).city, 'Shanghai');
});
