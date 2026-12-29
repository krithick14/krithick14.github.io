/**
 * IndexedDB Persistence Layer for MoviesFlix PWA
 */

const DB_NAME = "moviesflix_pwa";
const DB_VERSION = 1;

let _dbPromise = null;

function openDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("movies")) {
        const movies = db.createObjectStore("movies", { keyPath: "id", autoIncrement: true });
        movies.createIndex("dedupeKey", "dedupeKey", { unique: true });
        movies.createIndex("seriesName", "seriesName", { unique: false });
      }
      if (!db.objectStoreNames.contains("saved")) {
        db.createObjectStore("saved", { keyPath: "movieId" });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getMeta(key, fallback = null) {
  const db = await openDb();
  const tx = db.transaction("meta", "readonly");
  const row = await reqPromise(tx.objectStore("meta").get(key));
  return row ? row.value : fallback;
}

export async function setMeta(key, value) {
  const db = await openDb();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put({ key, value });
  await txDone(tx);
}

export async function upsertMovie(item) {
  const db = await openDb();
  const dedupeKey = `${(item.name || "").trim()}::${(item.sourceUrl || "").trim()}`;
  const tx = db.transaction("movies", "readwrite");
  const store = tx.objectStore("movies");
  const idx = store.index("dedupeKey");
  const existing = await reqPromise(idx.get(dedupeKey));

  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    name: item.name || existing?.name || "Untitled",
    sourceUrl: item.sourceUrl || existing?.sourceUrl || "",
    episodeUrl: item.episodeUrl ?? existing?.episodeUrl ?? null,
    dedupeKey,
    downloadQualities: item.downloadQualities?.length
      ? item.downloadQualities
      : existing?.downloadQualities || [],
    watchQualities: item.watchQualities?.length
      ? item.watchQualities
      : existing?.watchQualities || [],
    isSeries: Boolean(item.isSeries ?? existing?.isSeries),
    seriesName: item.seriesName ?? existing?.seriesName ?? null,
    season: item.season ?? existing?.season ?? 0,
    episodeNumber: item.episodeNumber ?? existing?.episodeNumber ?? null,
    tmdb: item.tmdb ?? existing?.tmdb ?? null,
    poster: item.tmdb?.poster_url || item.poster || existing?.poster || null,
    backdrop: item.tmdb?.backdrop_url || item.backdrop || existing?.backdrop || null,
    releaseDate: item.tmdb?.release_date || item.releaseDate || existing?.releaseDate || null,
    scrapedAt: existing?.scrapedAt || now,
    updatedAt: now,
  };

  const id = await reqPromise(store.put(record));
  await txDone(tx);
  return { ...record, id };
}

export async function updateMovieTmdb(id, tmdb) {
  const db = await openDb();
  const tx = db.transaction("movies", "readwrite");
  const store = tx.objectStore("movies");
  const existing = await reqPromise(store.get(Number(id)));
  if (!existing) return null;
  existing.tmdb = tmdb;
  existing.poster = tmdb?.poster_url || existing.poster;
  existing.backdrop = tmdb?.backdrop_url || existing.backdrop;
  existing.releaseDate = tmdb?.release_date || existing.releaseDate;
  existing.updatedAt = new Date().toISOString();
  await reqPromise(store.put(existing));
  await txDone(tx);
  return existing;
}

export async function getAllMovies() {
  const db = await openDb();
  const tx = db.transaction("movies", "readonly");
  const rows = await reqPromise(tx.objectStore("movies").getAll());
  return rows.sort((a, b) => (b.id || 0) - (a.id || 0));
}

export async function getMovieById(id) {
  const db = await openDb();
  const tx = db.transaction("movies", "readonly");
  return reqPromise(tx.objectStore("movies").get(Number(id)));
}

export async function getSeriesEpisodes(seriesName) {
  const db = await openDb();
  const tx = db.transaction("movies", "readonly");
  const idx = tx.objectStore("movies").index("seriesName");
  const rows = await reqPromise(idx.getAll(seriesName));
  return rows.sort((a, b) => (a.season - b.season) || ((a.episodeNumber || 0) - (b.episodeNumber || 0)));
}

export async function getSavedMap() {
  const db = await openDb();
  const tx = db.transaction("saved", "readonly");
  const rows = await reqPromise(tx.objectStore("saved").getAll());
  const map = new Map();
  for (const r of rows) map.set(r.movieId, r);
  return map;
}

export async function getSavedEntry(movieId) {
  const db = await openDb();
  const tx = db.transaction("saved", "readonly");
  return reqPromise(tx.objectStore("saved").get(Number(movieId)));
}

export async function toggleBookmark(movieId) {
  const db = await openDb();
  const tx = db.transaction("saved", "readwrite");
  const store = tx.objectStore("saved");
  const existing = (await reqPromise(store.get(Number(movieId)))) || {
    movieId: Number(movieId),
    bookmarked: false,
    watchPosition: 0,
    duration: 0,
  };
  existing.bookmarked = !existing.bookmarked;
  existing.updatedAt = new Date().toISOString();
  await reqPromise(store.put(existing));
  await txDone(tx);
  return existing.bookmarked;
}

export async function updateWatchProgress(movieId, watchPosition, duration) {
  const db = await openDb();
  const tx = db.transaction("saved", "readwrite");
  const store = tx.objectStore("saved");
  const existing = (await reqPromise(store.get(Number(movieId)))) || {
    movieId: Number(movieId),
    bookmarked: false,
  };
  existing.watchPosition = Math.floor(watchPosition || 0);
  existing.duration = Math.floor(duration || 0);
  existing.updatedAt = new Date().toISOString();
  await reqPromise(store.put(existing));
  await txDone(tx);
}

export async function clearCatalog() {
  const db = await openDb();
  const tx = db.transaction(["movies", "saved"], "readwrite");
  tx.objectStore("movies").clear();
  tx.objectStore("saved").clear();
  await txDone(tx);
  await setMeta("scrapedPages", []);
  await setMeta("lastScrapeAt", null);
}

export async function exportBackup() {
  const [movies, savedMap, proxyMode, proxyUrl, sourceBaseUrl, lastScrapeAt] = await Promise.all([
    getAllMovies(),
    getSavedMap(),
    getMeta("proxyMode", "worker"),
    getMeta("proxyUrl", "https://moviesflix-proxy.snn-chn-2026.workers.dev"),
    getMeta("sourceBaseUrl", "https://moviesda37.com/"),
    getMeta("lastScrapeAt", null),
  ]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    proxyMode,
    proxyUrl,
    sourceBaseUrl,
    lastScrapeAt,
    movies,
    saved: Array.from(savedMap.values()),
  };
}

export async function importBackup(payload) {
  if (!payload || !Array.isArray(payload.movies)) {
    throw new Error("Invalid backup file");
  }
  const db = await openDb();
  const tx = db.transaction(["movies", "saved"], "readwrite");
  const movieStore = tx.objectStore("movies");
  const savedStore = tx.objectStore("saved");
  movieStore.clear();
  savedStore.clear();
  for (const m of payload.movies) movieStore.put(m);
  for (const s of payload.saved || []) savedStore.put(s);
  await txDone(tx);
  if (payload.proxyMode) await setMeta("proxyMode", payload.proxyMode);
  if (payload.proxyUrl !== undefined) await setMeta("proxyUrl", payload.proxyUrl);
  if (payload.sourceBaseUrl) await setMeta("sourceBaseUrl", payload.sourceBaseUrl);
  if (payload.lastScrapeAt) await setMeta("lastScrapeAt", payload.lastScrapeAt);
}
