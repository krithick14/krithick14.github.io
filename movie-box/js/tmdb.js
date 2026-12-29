/**
 * Frontend TMDB Client (mirrors tmdb.py)
 * Calls https://api.themoviedb.org/3 directly in the browser (CORS supported)
 * or via Cloudflare Worker /tmdb/... when proxyMode === "worker".
 */

const IMAGE_BASE = "https://image.tmdb.org/t/p";
const POSTER_SIZE = "w342";
const BACKDROP_SIZE = "w1280";
const PREFERRED_LANGUAGE = "ta";

const SEARCH_CONFIG = {
  movie: { path: "/search/movie", yearParam: "year", dateKey: "release_date", titleKeys: ["title", "original_title"] },
  tv: { path: "/search/tv", yearParam: "first_air_date_year", dateKey: "first_air_date", titleKeys: ["name", "original_name"] },
};

function normalize(text) {
  return (text || "").toLowerCase().replace(/\W/g, "");
}

export function cleanTitle(name) {
  if (!name) return { title: null, year: null };
  let text = name.trim();
  let year = null;
  const m = text.match(/\((\d{4})\)/);
  if (m) {
    year = parseInt(m[1], 10);
    text = text.replace(m[0], "");
  }
  text = text.replace(
    /\b(tamil|telugu|malayalam|hindi|english|dubbed|hq|hd|1080p|720p|480p|240p|lq|360p|webrip|bluray|dvdrip|web-dl|original|full movie)\b/gi,
    ""
  );
  text = text.replace(/[^\w\s-]/g, " ").replace(/\s+/g, " ").replace(/^[ -_]+|[ -_]+$/g, "");
  return { title: text || null, year };
}

async function tmdbGet(opts, path, params = {}) {
  const mode = opts?.proxyMode || "allorigins";
  const workerBase = (opts?.proxyUrl || "").trim().replace(/\/+$/, "");
  const clientToken = (opts?.tmdbToken || "").trim();
  const qs = new URLSearchParams(params).toString();
  const suffix = qs ? `${path}?${qs}` : path;

  const useWorker = mode === "worker" && Boolean(workerBase);
  if (!useWorker && !clientToken) {
    return null;
  }

  const url = useWorker ? `${workerBase}/tmdb${suffix}` : `https://api.themoviedb.org/3${suffix}`;
  const headers = { Accept: "application/json" };
  if (clientToken) {
    if (useWorker) headers["X-TMDB-Token"] = clientToken;
    else headers["Authorization"] = `Bearer ${clientToken}`;
  }

  try {
    const resp = await fetch(url, { headers });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

function bestMatch(results, title, year, dateKey, titleKeys) {
  const wanted = normalize(title);
  const score = (r) => {
    const langOk = r.original_language === PREFERRED_LANGUAGE ? 1 : 0;
    const yearOk = year && (r[dateKey] || "").slice(0, 4) === String(year) ? 1 : 0;
    const exactOk = titleKeys.some((k) => normalize(r[k]) === wanted) ? 1 : 0;
    return langOk * 4 + yearOk * 2 + exactOk;
  };
  let best = results[0];
  let bestScore = score(best);
  for (let i = 1; i < results.length; i++) {
    const s = score(results[i]);
    if (s > bestScore) {
      bestScore = s;
      best = results[i];
    }
  }
  return best;
}

export async function lookupTmdb(opts, name, kind = "movie") {
  const { title, year } = cleanTitle(name);
  if (!title) return null;
  const cfg = SEARCH_CONFIG[kind] || SEARCH_CONFIG.movie;
  const baseParams = { query: title, include_adult: "false" };

  let data = year ? await tmdbGet(opts, cfg.path, { ...baseParams, [cfg.yearParam]: String(year) }) : null;
  if (!data?.results?.length) {
    data = await tmdbGet(opts, cfg.path, baseParams);
  }
  if (!data?.results?.length) return null;

  const match = bestMatch(data.results, title, year, cfg.dateKey, cfg.titleKeys);
  if (!match?.id) return null;

  const d = await tmdbGet(opts, `/${kind}/${match.id}`, { append_to_response: "credits,videos" });
  if (!d) return null;

  const cast = (d.credits?.cast || []).slice(0, 8).map((c) => ({
    name: c.name,
    role: c.character,
  }));

  let tTitle, origTitle, relDate, runtime, director;
  if (kind === "tv") {
    tTitle = d.name;
    origTitle = d.original_name;
    relDate = d.first_air_date;
    runtime = (d.episode_run_time || [])[0] || d.last_episode_to_air?.runtime || null;
    director = (d.created_by || []).map((c) => c.name).filter(Boolean).join(", ") || null;
  } else {
    tTitle = d.title;
    origTitle = d.original_title;
    relDate = d.release_date;
    runtime = d.runtime || null;
    const crew = d.credits?.crew || [];
    director = crew.find((c) => c.job === "Director")?.name || null;
  }

  const trailer = (d.videos?.results || []).find((v) => v.site === "YouTube" && v.type === "Trailer");

  return {
    tmdb_id: d.id,
    media_type: kind,
    title: tTitle,
    original_title: origTitle,
    overview: d.overview || "",
    release_date: relDate || null,
    year: relDate ? relDate.slice(0, 4) : null,
    runtime,
    rating: d.vote_average || null,
    genres: (d.genres || []).map((g) => g.name).filter(Boolean),
    tagline: d.tagline || "",
    cast,
    director,
    trailer_key: trailer?.key || null,
    poster_url: d.poster_path ? `${IMAGE_BASE}/${POSTER_SIZE}${d.poster_path}` : null,
    backdrop_url: d.backdrop_path ? `${IMAGE_BASE}/${BACKDROP_SIZE}${d.backdrop_path}` : null,
  };
}

export async function testTmdbDirect(token) {
  const tok = (token || "").trim();
  if (!tok) return false;
  const resp = await fetch("https://api.themoviedb.org/3/configuration", {
    headers: { Authorization: `Bearer ${tok}`, Accept: "application/json" },
  });
  return resp.ok;
}
