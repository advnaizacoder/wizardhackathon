/**
 * Entity media resolver — photos for players/teams, flags for countries.
 *
 * resolveMedia(entities) -> [{ name, type, imageUrl|null }]
 *   - country with iso2  -> https://flagcdn.com/w160/<iso2>.png  (reliable, no API)
 *   - player / team      -> You.com image/web search, first result's thumbnail_url
 *   - anything else / no hit / no key -> imageUrl: null  (frontend shows a monogram)
 *
 * Results are cached in-memory (~10 min). Each lookup is bounded (~2s) and runs
 * in parallel so the resolver never blocks the response. Never throws.
 */
import { config, has } from "../config.js";

const CACHE_TTL_MS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 2000;
const cache = new Map(); // key -> { imageUrl, ts }

function cacheGet(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit;
  if (hit) cache.delete(key);
  return null;
}
function cacheSet(key, imageUrl) {
  cache.set(key, { imageUrl, ts: Date.now() });
}

function withTimeout(promise, ms = LOOKUP_TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error("media timeout")), ms)),
  ]);
}

function flagUrl(iso2) {
  return `https://flagcdn.com/w160/${iso2.toLowerCase()}.png`;
}

/** Pull the first usable thumbnail URL out of a You.com search payload. */
function firstThumbnail(data) {
  const buckets = [data?.results?.web, data?.results?.news, data?.results?.images, data?.images];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      const url =
        item?.thumbnail_url || item?.thumbnailUrl || item?.image_url || item?.imageUrl || item?.thumbnail;
      if (typeof url === "string" && /^https?:\/\//.test(url)) return url;
    }
  }
  return null;
}

async function youcomImage(query) {
  const url =
    `https://ydc-index.io/v1/search?query=${encodeURIComponent(query)}&count=3&freshness=year`;
  const res = await withTimeout(fetch(url, { headers: { "X-API-Key": config.keys.youcom } }));
  if (!res.ok) throw new Error(`You.com ${res.status}`);
  return firstThumbnail(await res.json());
}

async function resolveOne(entity) {
  const name = (entity?.name || "").trim();
  const type = entity?.type || "team";
  const base = { name, type, imageUrl: null };
  if (!name) return base;

  // 1) Country flag — deterministic, cached, no network needed for the URL.
  if (type === "country" && /^[a-z]{2}$/i.test(entity?.iso2 || "")) {
    return { ...base, imageUrl: flagUrl(entity.iso2) };
  }

  const key = `${type}:${name.toLowerCase()}`;
  const cached = cacheGet(key);
  if (cached) return { ...base, imageUrl: cached.imageUrl };

  // 2) Player / team headshot or logo via You.com (best-effort).
  if ((type === "player" || type === "team") && has("youcom")) {
    const query = type === "player" ? `${name} headshot photo` : `${name} team logo`;
    try {
      const imageUrl = await youcomImage(query);
      cacheSet(key, imageUrl); // cache misses (null) too, to avoid re-hammering
      return { ...base, imageUrl };
    } catch {
      return base; // null -> frontend monogram
    }
  }

  return base;
}

/**
 * Resolve media for a list of entities. Deduplicates by name+type, runs lookups
 * in parallel, and always resolves (failed lookups yield imageUrl:null).
 */
export async function resolveMedia(entities) {
  if (!Array.isArray(entities) || entities.length === 0) return [];
  const seen = new Map(); // dedupe key -> entity
  for (const e of entities) {
    const name = (e?.name || "").trim();
    if (!name) continue;
    const k = `${e?.type || "team"}:${name.toLowerCase()}`;
    if (!seen.has(k)) seen.set(k, e);
  }
  const unique = [...seen.values()];
  return Promise.all(
    unique.map((e) => resolveOne(e).catch(() => ({ name: e?.name || "", type: e?.type || "team", imageUrl: null })))
  );
}
