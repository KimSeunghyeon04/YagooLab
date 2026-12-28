import { type PitchPool, type PitchClient } from "./pitch-source.js";

// Values are derived hashes, not player rows. Each pool retains at most five training periods.
const caches = new WeakMap<
  PitchPool,
  Map<number, { fingerprint: string; hashes: Map<number, string> }>
>();
export async function pitchQualityHeightCache(
  client: PitchClient,
  pool: PitchPool,
  through: number,
) {
  const fingerprint = client.snapshot.hash;
  const cache = caches.get(pool) ?? new Map();
  caches.set(pool, cache);
  const previous = cache.get(through);
  return {
    hashes: previous?.fingerprint === fingerprint ? previous.hashes : null,
    save(hashes: Map<number, string>) {
      cache.delete(through);
      cache.set(through, { fingerprint, hashes });
      if (cache.size > 5) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    },
  };
}
