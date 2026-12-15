/**
 * The two TopDeck.gg calls this job makes. Docs: https://topdeck.gg/docs/tournaments-v2
 *
 * The completed-tournament search is limited to 5 requests a minute and the info endpoint to
 * 50, per key; one run makes one search and one info call per new event, spaced out.
 */

const BASE = 'https://topdeck.gg/api';

export type TopDeckPlayerRef = { name?: string; id?: string; leader?: string };

export type TopDeckTable = {
  table: number | string;
  players?: TopDeckPlayerRef[];
  winner?: string | null;
  winner_id?: string | null;
  winner_games?: number | null;
  loser_games?: number | null;
  status?: string;
};

export type TopDeckRound = { round: number | string; tables: TopDeckTable[] };

export type TopDeckCard = { id?: string; count?: number };

export type TopDeckStanding = {
  name?: string;
  id?: string;
  leader?: string;
  wins?: number;
  losses?: number;
  draws?: number;
  metrics?: Record<string, number>;
  deckObj?: Record<string, Record<string, TopDeckCard>>;
};

export type TopDeckEvent = {
  TID: string;
  tournamentName: string;
  swissNum?: number;
  topCut?: number;
  startDate: number;
  game: string;
  format: string;
  eventData?: { country?: string; city?: string; state?: string; lat?: number; lng?: number };
  standings: TopDeckStanding[];
  rounds: TopDeckRound[];
};

export type TopDeckLocation = {
  name?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  lat?: number | null;
  lng?: number | null;
};

export type TopDeckInfo = { tid: string; status?: string; endDate?: number | null; location?: TopDeckLocation | null };

async function call<T>(key: string, path: string, init: RequestInit = {}, attempt = 1): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: key, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  if (response.status === 429 && attempt <= 3) {
    const wait = Number(response.headers.get('retry-after') ?? 60);
    console.log(`TopDeck rate limit on ${path}; waiting ${wait}s`);
    await sleep(wait * 1000);
    return call(key, path, init, attempt + 1);
  }
  if (!response.ok) {
    throw new Error(`TopDeck ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return (await response.json()) as T;
}

/** Completed Riftbound Constructed events starting on or after `since` (unix seconds). */
export function searchEvents(key: string, since: number, minPlayers: number): Promise<TopDeckEvent[]> {
  return call<TopDeckEvent[]>(key, '/v2/tournaments', {
    method: 'POST',
    body: JSON.stringify({
      game: 'Riftbound',
      format: 'Constructed',
      start: since,
      participantMin: minPlayers,
      columns: ['name', 'id', 'decklist', 'wins', 'draws', 'losses', 'metrics'],
      rounds: true,
    }),
  });
}

export function eventInfo(key: string, tid: string): Promise<TopDeckInfo> {
  return call<TopDeckInfo>(key, `/v2/tournaments/${encodeURIComponent(tid)}/info`);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
