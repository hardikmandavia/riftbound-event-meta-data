/**
 * BoundRift's events (UVS Games and PlayRiftbound organised play) in the same anonymised
 * shape as TopDeck's: the same qualifying rules, the same EventFile, no names or player IDs.
 *
 * Pure: no I/O.
 */

import type { BoundRiftEvent, BoundRiftEventData, BoundRiftListedEvent, BoundRiftMatch, BoundRiftStanding } from './boundrift.ts';
import { BO3_SHARE, MATCH_FIELDS, MIN_PLAYERS, structureReason, PLAYER_FIELDS, SCHEMA, type CardSummary, type EventFile, type Match, type Player } from './event.ts';
import type { TopDeckLocation } from './topdeck.ts';

/** Published event IDs carry the source, so a BoundRift event can never collide with a TopDeck one. */
export function boundRiftTid(id: number): string {
  return `br-${id}`;
}

/** Sources BoundRift carries that are fetched here with their matches. TopDeck's own come from TopDeck. */
const SOURCES = new Set(['uvs', 'playriftbound']);

/**
 * Sources fetched for their final standings alone: China's official events (loltcg) publish
 * each player's rank and Legend, but no matches, no records and no top cut.
 */
export const STANDINGS_SOURCES = new Set(['loltcg']);

/** Why a listed event is not worth asking about, or null. Costs no request. */
export function rejectListed(e: BoundRiftListedEvent): string | null {
  if (STANDINGS_SOURCES.has(e.source)) {
    if (e.lifecycleStatus && e.lifecycleStatus !== 'EVENT_FINISHED') return `status is ${e.lifecycleStatus}`;
    return null;
  }
  if (!SOURCES.has(e.source)) return `source is ${e.source}`;
  if (e.lifecycleStatus && e.lifecycleStatus !== 'EVENT_FINISHED') return `status is ${e.lifecycleStatus}`;
  if (e.matchesWithLegends === 0) return 'no matches with Legends';
  return null;
}

/** Why an event's settings rule it out, or null. Needs only the event's own record. */
export function rejectDetail(event: BoundRiftEvent): string | null {
  if (event.gameplayFormatName && event.gameplayFormatName !== 'Constructed') return `format is ${event.gameplayFormatName}`;
  if (event.lifecycleStatus !== 'EVENT_FINISHED') return `status is ${event.lifecycleStatus}`;
  const structure = structureReason(swissRoundCount(event), cutPhase(event) !== undefined);
  if (structure) return structure;
  return null;
}

/** Why a standings-only event is ruled out, or null. No rounds or matches to judge, so only its format and standings. */
export function rejectStandings(event: BoundRiftEvent, standings: BoundRiftStanding[], provisional: boolean): string | null {
  if (event.gameplayFormatName && event.gameplayFormatName !== 'Constructed') return `format is ${event.gameplayFormatName}`;
  if (event.lifecycleStatus !== 'EVENT_FINISHED') return `status is ${event.lifecycleStatus}`;
  if (provisional) return 'standings are provisional';
  const withLegend = new Set(standings.filter((s) => s.legendName).map((s) => s.playerId)).size;
  if (withLegend < MIN_PLAYERS) return `${withLegend} players with a Legend`;
  return null;
}

/**
 * A standings-only event's file: each player's Legend and rank, no record (the source fills
 * it with zeros, which would read as real), no matches, no top cut.
 */
export function buildStandingsEventFile(event: BoundRiftEvent, standings: BoundRiftStanding[]): EventFile {
  const legends: string[] = [];
  const legendIndex = (name: string | null | undefined): number => {
    if (!name) return -1;
    let i = legends.indexOf(name);
    if (i < 0) i = legends.push(name) - 1;
    return i;
  };
  const seen = new Set<number>();
  const players: Player[] = [];
  for (const s of [...standings].sort((a, b) => a.rank - b.rank)) {
    if (seen.has(s.playerId)) continue;
    seen.add(s.playerId);
    players.push([legendIndex(s.legendName), s.rank, null, null, null, null, null, null]);
  }
  return {
    schema: SCHEMA,
    tid: boundRiftTid(event.id),
    name: event.nameEn || event.name,
    date: unixSeconds(event.startDatetime),
    swissRounds: 0,
    topCut: 0,
    source: 'boundrift',
    url: event.externalUrl || `https://boundrift.com/events/${event.id}`,
    results: 'standings',
    playerFields: PLAYER_FIELDS,
    matchFields: MATCH_FIELDS,
    legends,
    players,
    matches: [],
  };
}

/**
 * A Chinese event's place. Its address is the organiser's office, often in another city, so
 * the country is China whatever it says, and the city is read from the English name
 * ("Season 5 Regional Open - Qingdao", "City Challenge - Shanghai (Dec 12)").
 */
export function standingsLocation(event: BoundRiftEvent): TopDeckLocation {
  const city = (event.nameEn ?? '').match(/-\s*([A-Za-z][A-Za-z' .]*?)\s*(?:\(|$)/)?.[1] ?? null;
  return { city, country: 'China', lat: event.latitude ?? null, lng: event.longitude ?? null };
}

/** Why the results rule it out, or null: the same tests TopDeck's events pass. */
export function rejectData(data: BoundRiftEventData): string | null {
  if (data.provisional) return 'standings are provisional';
  const players = playerIds(data).size;
  if (players < MIN_PLAYERS) return `${players} players`;
  const played = [...data.matches.values()].flat().filter((m) => !m.isBye && m.player1Id && m.player2Id);
  if (played.some((m) => m.status !== 'COMPLETE')) return 'not finished';
  const scored = played.filter((m) => m.winningPlayerId && m.gamesWonByWinner != null);
  if (scored.length === 0) return 'no game scores';
  const twoWins = scored.filter((m) => m.gamesWonByWinner === 2).length;
  if (twoWins / scored.length < BO3_SHARE) {
    return `not best-of-3 (${Math.round((100 * twoWins) / scored.length)}% of matches won 2 games)`;
  }
  return null;
}

/**
 * The Swiss phases. A large UVS event plays Swiss over two of them — Day 1, then Day 2 for
 * the players with a good enough record — whose rounds are numbered on from each other, so
 * together they are one Swiss.
 */
function swissPhases(event: BoundRiftEvent) {
  return (event.phases ?? []).filter((p) => p.roundType === 'SWISS');
}

/**
 * How many Swiss rounds the event played: its rounds in Swiss phases, or, when the record
 * lists no rounds, the rounds its Swiss phases were set up for.
 */
function swissRoundCount(event: BoundRiftEvent): number {
  const swiss = swissPhases(event);
  const ids = new Set(swiss.map((p) => p.id));
  const played = (event.rounds ?? []).filter((r) => ids.has(r.phaseId)).length;
  return played || swiss.reduce((n, p) => n + (p.numberOfRounds ?? 0), 0);
}

/** The top cut, if there is one: PlayRiftbound calls it SINGLE_ELIMINATION, UVS RANKED_SINGLE_ELIMINATION. */
function cutPhase(event: BoundRiftEvent) {
  return event.phases?.find((p) => p.roundType.includes('ELIMINATION'));
}

function playerIds(data: BoundRiftEventData): Set<number> {
  const ids = new Set<number>();
  for (const s of data.standings) ids.add(s.playerId);
  for (const m of [...data.matches.values()].flat()) {
    if (m.isBye) continue;
    if (m.player1Id) ids.add(m.player1Id);
    if (m.player2Id) ids.add(m.player2Id);
  }
  return ids;
}

/** BoundRift gives tiebreakers as fractions; the published files carry percent, as TopDeck does. */
function percent(x: number | null | undefined): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 10000) / 100 : null;
}

export function buildBoundRiftEventFile(data: BoundRiftEventData): EventFile {
  const { event } = data;
  const legends: string[] = [];
  const legendIndex = (name: string | null | undefined): number => {
    if (!name) return -1;
    let i = legends.indexOf(name);
    if (i < 0) i = legends.push(name) - 1;
    return i;
  };

  const index = new Map<number, number>();
  const players: Player[] = [];
  const standings = [...data.standings].sort((a, b) => a.rank - b.rank);
  for (const s of standings) {
    if (index.has(s.playerId)) continue;
    players.push([legendIndex(s.legendName), s.rank, s.wins ?? null, s.losses ?? null, s.draws ?? null, percent(s.omwPct), percent(s.gwPct), percent(s.ogwPct)]);
    index.set(s.playerId, players.length - 1);
  }
  const add = (id: number, legend: string | null | undefined): number => {
    const known = index.get(id);
    if (known !== undefined) {
      if (players[known][0] === -1 && legend) players[known][0] = legendIndex(legend);
      return known;
    }
    players.push([legendIndex(legend), null, null, null, null, null, null, null]);
    index.set(id, players.length - 1);
    return players.length - 1;
  };

  const swiss = new Set(swissPhases(event).map((p) => p.id));
  const rounds = [...(event.rounds ?? [])].sort((a, b) => {
    const pa = event.phases.find((p) => p.id === a.phaseId)?.orderInPhases ?? 0;
    const pb = event.phases.find((p) => p.id === b.phaseId)?.orderInPhases ?? 0;
    return pa - pb || a.roundNumber - b.roundNumber;
  });

  const matches: Match[] = [];
  for (const round of rounds) {
    const roundMatches = (data.matches.get(round.id) ?? []).filter((m) => !m.isBye && m.player1Id && m.player2Id);
    // Swiss rounds are numbers and cut rounds labels, as in TopDeck's files: the app tells
    // the two apart that way. A cut round's label is the field it starts with.
    const label: number | string = swiss.has(round.phaseId) ? round.roundNumber : `Top ${2 * roundMatches.length}`;
    for (const m of roundMatches) matches.push(toMatch(label, m, add));
  }

  const cut = cutPhase(event);
  const firstCut = rounds.find((r) => r.phaseId === cut?.id);
  const cutSize = firstCut ? 2 * (data.matches.get(firstCut.id) ?? []).filter((m) => m.player1Id).length : 0;

  return {
    schema: SCHEMA,
    tid: boundRiftTid(event.id),
    name: event.nameEn || event.name,
    date: unixSeconds(event.startDatetime),
    swissRounds: rounds.filter((r) => swiss.has(r.phaseId)).length,
    topCut: cutSize,
    source: 'boundrift',
    url: event.externalUrl || `https://boundrift.com/events/${event.id}`,
    playerFields: PLAYER_FIELDS,
    matchFields: MATCH_FIELDS,
    legends,
    players,
    matches,
  };
}

/** BoundRift writes times as Postgres does, "2026-12-11 17:00:00+00", which Date.parse refuses. */
export function unixSeconds(time: string): number {
  const iso = time.trim().replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`unreadable time ${time}`);
  return Math.floor(ms / 1000);
}

function toMatch(round: number | string, m: BoundRiftMatch, add: (id: number, legend: string | null | undefined) => number): Match {
  const p1 = add(m.player1Id!, m.player1?.legendName);
  const p2 = add(m.player2Id!, m.player2?.legendName);
  if (m.winningPlayerId === m.player1Id || m.winningPlayerId === m.player2Id) {
    return [round, p1, p2, m.winningPlayerId === m.player1Id ? 1 : 2, m.gamesWonByWinner ?? null, m.gamesWonByLoser ?? null];
  }
  // No winner on a finished match is a draw, intentional or played out.
  return [round, p1, p2, m.status === 'COMPLETE' ? 0 : -1, null, null];
}

/**
 * BoundRift serves no decklists in bulk, so these events have none to read a set from and
 * are placed by date. That is right for them: UVS and PlayRiftbound events are Riot's own
 * organised play, which runs on the official release and ban dates.
 */
export function emptyCardSummary(tid: string): CardSummary {
  return { schema: SCHEMA, tid, decklists: 0, setDecks: {}, cards: {} };
}

/**
 * Where the event was, in the shape the region rules read. The country is the address's last
 * part, as TopDeck's events are placed by country name; one the config does not list, or an
 * address in another script ("대한민국 서울특별시 …"), is Other, as it is for TopDeck. The
 * venue's coordinates only decide when there is no address at all: the region boxes are
 * rough, and Korea and Hong Kong sit inside the one drawn round China.
 */
export function boundRiftLocation(event: BoundRiftEvent): TopDeckLocation {
  const parts = (event.location ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  return {
    city: cityOf(parts),
    country: parts.at(-1) ?? null,
    lat: event.latitude ?? null,
    lng: event.longitude ?? null,
  };
}

/** "…, Las Vegas, NV 89109, USA" → Las Vegas; "…, 70629 Stuttgart, Germany" → Stuttgart. */
function cityOf(parts: string[]): string | null {
  const clean = (part: string) =>
    part
      .replace(/\b[A-Z]{2,3}\b/g, '')
      .replace(/\b\d[\d-]*\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  for (const part of parts.slice(-3, -1).reverse()) {
    const city = clean(part);
    if (city && !/\d/.test(part.replace(/\b\d[\d-]*\b/g, ''))) return city;
  }
  return null;
}
