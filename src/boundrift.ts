/**
 * A thin client for BoundRift's public, read-only API (https://boundrift.com/llms.txt), which
 * aggregates Riftbound organised play from UVS Games and from Riot's own platform,
 * PlayRiftbound. No key. It is rate-limited per IP, so calls are spaced out and a 429 waits
 * for its Retry-After.
 */

import { sleep } from './topdeck.ts';

const BASE = 'https://boundrift.com/api';
/** Between calls. The full backfill is a few thousand of them; nobody is waiting on it. */
const SPACING_MS = 1100;

export type BoundRiftSource = 'uvs' | 'playriftbound' | 'topdeck' | 'loltcg';

/** An event as `/api/stats/aggregate` lists it. */
export type BoundRiftListedEvent = {
  id: number;
  name: string;
  startDatetime: string;
  eventCategory?: string | null;
  source: BoundRiftSource | string;
  lifecycleStatus?: string | null;
  playerCount?: number | null;
  matchesWithLegends?: number | null;
};

export type BoundRiftPhase = {
  id: number;
  phaseName?: string | null;
  orderInPhases: number;
  status?: string | null;
  roundType: string;
  numberOfRounds?: number | null;
};

export type BoundRiftRound = {
  id: number;
  phaseId: number;
  roundNumber: number;
  status?: string | null;
  roundType: string;
};

export type BoundRiftEvent = {
  id: number;
  name: string;
  nameEn?: string | null;
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  startDatetime: string;
  lifecycleStatus?: string | null;
  eventCategory?: string | null;
  gameplayFormatName?: string | null;
  source: string;
  externalUrl?: string | null;
  phases: BoundRiftPhase[];
  rounds: BoundRiftRound[];
};

export type BoundRiftPlayerRef = { playerId: number; legendName?: string | null };

export type BoundRiftMatch = {
  matchId: number;
  status?: string | null;
  winningPlayerId?: number | null;
  gamesWonByWinner?: number | null;
  gamesWonByLoser?: number | null;
  gamesDrawn?: number | null;
  isBye?: boolean | null;
  player1Id?: number | null;
  player2Id?: number | null;
  player1?: BoundRiftPlayerRef | null;
  player2?: BoundRiftPlayerRef | null;
};

export type BoundRiftStanding = {
  rank: number;
  wins?: number | null;
  losses?: number | null;
  draws?: number | null;
  omwPct?: number | null;
  gwPct?: number | null;
  ogwPct?: number | null;
  playerId: number;
  legendName?: string | null;
  countryCode?: string | null;
};

let last = 0;

async function call<T>(path: string, attempt = 1): Promise<T> {
  const wait = last + SPACING_MS - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const response = await fetch(`${BASE}${path}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'riftbound-event-meta-data' },
  });
  if (response.status === 429 && attempt <= 4) {
    const retry = Number(response.headers.get('retry-after') ?? 60);
    console.log(`BoundRift rate limit on ${path}; waiting ${retry}s`);
    await sleep(retry * 1000);
    return call(path, attempt + 1);
  }
  if (!response.ok) {
    throw new Error(`BoundRift ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return (await response.json()) as T;
}

/** The aggregate endpoint lists at most this many events, the largest first. */
const LIST_CAP = 100;

/**
 * Every event of `minPlayers`+ that started in [from, to), any source. The aggregate
 * endpoint is the only listing that reaches back to release, and it names only the largest
 * hundred of a window, so a window that overflows is split until none does.
 */
export async function listEvents(from: Date, to: Date, minPlayers: number): Promise<BoundRiftListedEvent[]> {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const query = `min_players=${minPlayers}&start_date_after=${day(from)}&start_date_before=${day(to)}`;
  const result = await call<{ events?: BoundRiftListedEvent[]; totalResolved?: number }>(`/stats/aggregate?${query}`);
  const events = result.events ?? [];
  const total = result.totalResolved ?? events.length;
  const span = to.getTime() - from.getTime();
  if (total > events.length && events.length >= LIST_CAP && span > 2 * 86400_000) {
    const middle = new Date(from.getTime() + Math.floor(span / 2 / 86400_000) * 86400_000);
    return [...(await listEvents(from, middle, minPlayers)), ...(await listEvents(middle, to, minPlayers))];
  }
  if (total > events.length) console.log(`BoundRift lists ${events.length} of ${total} events from ${day(from)}; the rest are missed`);
  return events;
}

export function eventDetail(id: number): Promise<BoundRiftEvent> {
  return call<BoundRiftEvent>(`/events/${id}`);
}

export async function eventStandings(id: number): Promise<{ standings: BoundRiftStanding[]; provisional: boolean }> {
  const result = await call<{ standings?: BoundRiftStanding[]; provisional?: boolean }>(`/events/${id}/standings`);
  return { standings: result.standings ?? [], provisional: !!result.provisional };
}

export async function roundMatches(id: number, roundId: number): Promise<BoundRiftMatch[]> {
  const result = await call<{ matches?: BoundRiftMatch[] }>(`/events/${id}/matches?round_id=${roundId}`);
  return result.matches ?? [];
}

/** An event with every round's matches: what the converter needs. */
export type BoundRiftEventData = {
  event: BoundRiftEvent;
  standings: BoundRiftStanding[];
  provisional: boolean;
  matches: Map<number, BoundRiftMatch[]>;
};

export async function fetchEventData(id: number): Promise<BoundRiftEventData> {
  const event = await eventDetail(id);
  const { standings, provisional } = await eventStandings(id);
  const matches = new Map<number, BoundRiftMatch[]>();
  for (const round of event.rounds ?? []) matches.set(round.id, await roundMatches(id, round.id));
  return { event, standings, provisional, matches };
}
