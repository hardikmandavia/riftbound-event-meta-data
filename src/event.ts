/**
 * Turns one TopDeck event into what this repo publishes: a qualifying check, the anonymised
 * event file, and a summary of which cards its decklists used (for format periods).
 *
 * Pure: no I/O.
 */

import type { TopDeckEvent, TopDeckStanding } from './topdeck.ts';

export const SCHEMA = 1;

export const MIN_PLAYERS = 50;

/** Fewest Swiss rounds an event with no top cut may have. */
export const MIN_SWISS_ROUNDS = 5;

/** Fewest Swiss rounds an event with a top cut may have. */
export const MIN_SWISS_ROUNDS_WITH_CUT = 3;

/**
 * Why an event's rounds rule it out, or null: it needs 5+ Swiss rounds, or 3+ and a top cut.
 * Both sources use this.
 */
export function structureReason(swissRounds: number, hasTopCut: boolean): string | null {
  if (swissRounds >= MIN_SWISS_ROUNDS) return null;
  if (hasTopCut && swissRounds >= MIN_SWISS_ROUNDS_WITH_CUT) return null;
  return hasTopCut ? `${swissRounds} Swiss rounds` : `${swissRounds} Swiss rounds and no top cut`;
}

/** Share of decided matches that must have gone to 2 game wins for an event to count as Bo3. */
export const BO3_SHARE = 0.8;

export type Rejection = { tid: string; name: string; reason: string };

/** Why an event is left out, or null when it qualifies. */
export function rejectReason(event: TopDeckEvent): string | null {
  if (event.format !== 'Constructed') return `format is ${event.format}`;
  const players = playerIds(event).size;
  if (players < MIN_PLAYERS) return `${players} players`;
  const structure = structureReason(event.swissNum ?? 0, (event.topCut ?? 0) > 0);
  if (structure) return structure;
  const tables = event.rounds.flatMap((round) => round.tables).filter((t) => t.players?.length === 2);
  if (tables.some((t) => t.status && t.status !== 'Completed' && t.status !== 'Bye')) return 'not finished';
  const scored = tables.filter((t) => t.winner_id && t.winner_id !== 'Draw' && t.winner_games != null);
  if (scored.length === 0) return 'no game scores';
  const twoWins = scored.filter((t) => t.winner_games === 2).length;
  if (twoWins / scored.length < BO3_SHARE) {
    return `not best-of-3 (${Math.round((100 * twoWins) / scored.length)}% of matches won 2 games)`;
  }
  return null;
}

function playerIds(event: TopDeckEvent): Set<string> {
  const ids = new Set<string>();
  for (const s of event.standings) if (s.id) ids.add(s.id);
  for (const round of event.rounds) for (const t of round.tables) for (const p of t.players ?? []) if (p.id) ids.add(p.id);
  return ids;
}

/** A match: round (a number in Swiss, TopDeck's label such as "Top 8" in the cut), both player indexes, result, game score. */
export type Match = [round: number | string, p1: number, p2: number, result: 0 | 1 | 2 | -1, winnerGames: number | null, loserGames: number | null];

/** A player: Legend index (-1 when unknown), final standing (null if TopDeck left them out), match record, tiebreakers in percent. */
export type Player = [
  legend: number,
  standing: number | null,
  wins: number | null,
  losses: number | null,
  draws: number | null,
  opponentWinRate: number | null,
  gameWinRate: number | null,
  opponentGameWinRate: number | null,
];

export type EventFile = {
  schema: number;
  tid: string;
  name: string;
  date: number;
  swissRounds: number;
  topCut: number;
  /** Where the results came from. Absent on TopDeck's files, which predate the second source. */
  source?: 'topdeck' | 'boundrift';
  /** The event's own page. Absent on TopDeck's files: their page is built from the ID. */
  url?: string;
  /**
   * 'standings': the event published final standings with each player's Legend and nothing
   * else — no matches, records or top cut (China's official events). Absent when there are
   * matches. Good for who played what and who finished where, not for win rates.
   */
  results?: 'standings';
  playerFields: string[];
  matchFields: string[];
  legends: string[];
  players: Player[];
  matches: Match[];
};

export const PLAYER_FIELDS = ['legend', 'standing', 'wins', 'losses', 'draws', 'opponentWinRate', 'gameWinRate', 'opponentGameWinRate'];
export const MATCH_FIELDS = ['round', 'player1', 'player2', 'result', 'winnerGames', 'loserGames'];

/**
 * The published event, with players reduced to indexes: no names, no TopDeck IDs, no
 * decklists. Players are ordered by final standing, then those standings omit.
 */
export function buildEventFile(event: TopDeckEvent): EventFile {
  const legends: string[] = [];
  const legendIndex = (name: string | undefined): number => {
    if (!name) return -1;
    let i = legends.indexOf(name);
    if (i < 0) i = legends.push(name) - 1;
    return i;
  };

  const index = new Map<string, number>();
  const players: Player[] = [];
  const add = (id: string, standing: TopDeckStanding | null, leader: string | undefined): number => {
    const known = index.get(id);
    if (known !== undefined) return known;
    const m = standing?.metrics;
    players.push([
      legendIndex(standing?.leader ?? leader),
      standing ? event.standings.indexOf(standing) + 1 : null,
      standing?.wins ?? null,
      standing?.losses ?? null,
      standing?.draws ?? null,
      m?.OWR ?? null,
      m?.GWR ?? null,
      m?.OGWR ?? null,
    ]);
    index.set(id, players.length - 1);
    return players.length - 1;
  };

  event.standings.forEach((s, i) => add(s.id ?? `standing:${i}`, s, s.leader));

  const matches: Match[] = [];
  for (const round of event.rounds) {
    for (const t of round.tables) {
      if (t.players?.length !== 2 || t.status === 'Bye') continue;
      const [a, b] = t.players;
      if (!a.id || !b.id) continue;
      const p1 = add(a.id, null, a.leader);
      const p2 = add(b.id, null, b.leader);
      const result =
        t.winner_id === 'Draw' || t.winner === 'Draw' ? 0 : t.winner_id === a.id ? 1 : t.winner_id === b.id ? 2 : -1;
      matches.push([round.round, p1, p2, result, t.winner_games ?? null, t.loser_games ?? null]);
    }
  }

  return {
    schema: SCHEMA,
    tid: event.TID,
    name: event.tournamentName,
    date: event.startDate,
    swissRounds: event.swissNum ?? 0,
    topCut: event.topCut ?? 0,
    playerFields: PLAYER_FIELDS,
    matchFields: MATCH_FIELDS,
    legends,
    players,
    matches,
  };
}

/**
 * Which cards the event's decklists used. `setDecks` counts decklists holding at least one
 * card of each set code; `cards` counts decklists holding each card. TopDeck's late-2025
 * events give cards opaque IDs with no set code, so their `setDecks` is empty.
 */
export type CardSummary = {
  schema: number;
  tid: string;
  decklists: number;
  setDecks: Record<string, number>;
  cards: Record<string, number>;
};

const SET_CODE = /^([A-Z]{2,4})-/;

export function buildCardSummary(event: TopDeckEvent): CardSummary {
  let decklists = 0;
  const setDecks: Record<string, number> = {};
  const cards: Record<string, number> = {};
  for (const s of event.standings) {
    if (!s.deckObj) continue;
    decklists++;
    const sets = new Set<string>();
    const names = new Set<string>();
    if (s.leader) names.add(s.leader);
    for (const [section, entries] of Object.entries(s.deckObj)) {
      if (section === 'metadata' || !entries || typeof entries !== 'object') continue;
      for (const [name, card] of Object.entries(entries)) {
        names.add(name);
        const code = typeof card?.id === 'string' ? SET_CODE.exec(card.id)?.[1] : undefined;
        if (code) sets.add(code);
      }
    }
    for (const code of sets) setDecks[code] = (setDecks[code] ?? 0) + 1;
    for (const name of names) cards[name] = (cards[name] ?? 0) + 1;
  }
  return { schema: SCHEMA, tid: event.TID, decklists, setDecks: sortKeys(setDecks), cards: sortKeys(cards) };
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}
