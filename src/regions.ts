/**
 * An event's region from TopDeck's location: by country, then by coordinates, else Online
 * when there is no physical location at all, else Other.
 *
 * Pure: no I/O.
 */

import type { TopDeckLocation } from './topdeck.ts';

export type Region = 'NA' | 'EU' | 'CN' | 'Online' | 'Other';

export type RegionsConfig = {
  countries: Record<string, string[]>;
  boxes: Record<string, [number, number, number, number]>;
};

export function regionOf(location: TopDeckLocation | null | undefined, config: RegionsConfig): Region {
  const country = location?.country?.trim();
  if (country) {
    for (const [region, names] of Object.entries(config.countries)) {
      if (names.some((n) => n.toLowerCase() === country.toLowerCase())) return region as Region;
    }
    return 'Other';
  }
  const { lat, lng } = location ?? {};
  if (typeof lat === 'number' && typeof lng === 'number') {
    for (const [region, [minLat, maxLat, minLng, maxLng]] of Object.entries(config.boxes)) {
      if (lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng) return region as Region;
    }
    return 'Other';
  }
  return 'Online';
}
