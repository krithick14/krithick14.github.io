/**
 * Frontend HTML Scraper (Browser DOMParser + Public/Worker CORS Proxy)
 * Mirrors movie_scraper.py + watch/download link resolution.
 */

export const DEFAULT_SOURCE_URL = "https://moviesda37.com/";
const ALLORIGINS_ENDPOINT = "https://api.allorigins.win/get?url=";
const MAX_CONCURRENCY = 4;

const domParser = new DOMParser();

export function normalizeBaseUrl(url, fallback = DEFAULT_SOURCE_URL) {
  const raw = (url || fallback).trim();
  if (!raw) return fallback;
  return raw.endsWith("/") ? raw : raw + "/";
}

export function normalizeProxyUrl(proxyUrl) {
  return (proxyUrl || "").trim().replace(/\/+$/, "");
}

function buildProxyRequestUrl(opts, targetUrl) {
  const mode = opts?.proxyMode || "allorigins";
  const enc = encodeURIComponent(targetUrl);

  if (mode === "allorigins") {
    return { url: `${ALLORIGINS_ENDPOINT}${enc}`, format: "allorigins" };
  }

  const base = normalizeProxyUrl(opts?.proxyUrl);
  if (!base) {
    throw new Error("Proxy URL is empty. Switch to AllOrigins or enter a proxy URL in Settings.");
  }

  if (mode === "worker") {
    return { url: `${base}/proxy?url=${enc}`, format: "worker" };
  }

  // Custom proxy template: supports `{url}` placeholder or appends `?url=`
  if (base.includes("{url}")) {
    return { url: base.replace("{url}", enc), format: "raw" };
  }
  const sep = base.includes("?") ? "&" : "?";
  return { url: `${base}${sep}url=${enc}`, format: "raw" };
}

async function fetchDocument(opts, targetUrl) {
  const { url: endpoint, format } = buildProxyRequestUrl(opts, targetUrl);
  let resp;
  try {
    resp = await fetch(endpoint);
  } catch (err) {
    if (format === "allorigins") {
      throw new Error("Public AllOrigins proxy blocked/timed out (CORS/500). Switch to Cloudflare Worker in Settings.");
    }
    throw err;
  }

  if (format === "worker") {
    let data;
    try {
      data = await resp.json();
    } catch {
      throw new Error(`Worker returned HTTP ${resp.status}`);
    }
    if (!resp.ok || !data?.html) {
      throw new Error(data?.error || `Failed to fetch ${targetUrl} (HTTP ${resp.status})`);
    }
    const finalUrl = data.finalUrl || targetUrl;
    return { doc: domParser.parseFromString(data.html, "text/html"), finalUrl };
  }

  if (format === "allorigins") {
    let data;
    try {
      data = await resp.json();
    } catch {
      throw new Error(`AllOrigins returned HTTP ${resp.status}`);
    }
    const html = data?.contents;
    const statusCode = data?.status?.http_code;
    if (!resp.ok || !html) {
      throw new Error(
        `Public proxy could not load ${new URL(targetUrl).hostname}${statusCode ? ` (HTTP ${statusCode})` : ""}`
      );
    }
    const finalUrl = data?.status?.url || targetUrl;
    return { doc: domParser.parseFromString(html, "text/html"), finalUrl };
  }

  const html = await resp.text();
  if (!resp.ok || !html) {
    throw new Error(`Custom proxy failed for ${targetUrl} (HTTP ${resp.status})`);
  }
  return { doc: domParser.parseFromString(html, "text/html"), finalUrl: targetUrl };
}

function absUrl(href, base = DEFAULT_SOURCE_URL) {
  if (!href) return null;
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

function firstHref(el, base = DEFAULT_SOURCE_URL) {
  const a = el?.querySelector("a[href]");
  return a ? absUrl(a.getAttribute("href"), base) : null;
}

function parseDlinkGroups(doc, baseUrl) {
  const groups = { download: [], watch: [] };
  let active = null;
  for (const div of doc.querySelectorAll("div")) {
    const cls = div.classList;
    if (cls.contains("dline")) {
      const heading = (div.textContent || "").trim().toLowerCase();
      if (heading.includes("file download links")) active = "download";
      else if (heading.includes("watch online links")) active = "watch";
      else active = null;
    } else if (cls.contains("dlink") && active) {
      const a = div.querySelector("a[href]");
      if (a) {
        const u = absUrl(a.getAttribute("href"), baseUrl);
        if (u) groups[active].push(u);
      }
    }
  }
  return groups;
}

function isIntermediateLink(urlStr, sourceHost = "moviesda37.com") {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    return (
      path.includes("/download/file/") ||
      path.includes("/download/page/") ||
      host.endsWith("moviespage.xyz") ||
      host.endsWith("downloadpage.xyz") ||
      host.endsWith(sourceHost) ||
      host.endsWith("moviesda37.com")
    );
  } catch {
    return false;
  }
}

async function collectFinalLinks(opts, startUrl, visited = new Set(), depth = 0, maxDepth = 4) {
  const downloads = [];
  const watches = [];
  if (!startUrl || depth > maxDepth || visited.has(startUrl)) {
    return { downloads, watches };
  }
  visited.add(startUrl);

  let fetched;
  try {
    fetched = await fetchDocument(opts, startUrl);
  } catch {
    return { downloads, watches };
  }

  const sourceHost = new URL(normalizeBaseUrl(opts?.sourceBaseUrl)).hostname.toLowerCase();
  const { doc, finalUrl } = fetched;
  const groups = parseDlinkGroups(doc, finalUrl);
  if (groups.download.length || groups.watch.length) {
    for (const [kind, rawLinks] of Object.entries(groups)) {
      for (const link of [...new Set(rawLinks)]) {
        if (isIntermediateLink(link, sourceHost)) {
          const sub = await collectFinalLinks(opts, link, visited, depth + 1, maxDepth);
          downloads.push(...sub.downloads);
          watches.push(...sub.watches);
        } else if (kind === "download") {
          downloads.push(link);
        } else {
          watches.push(link);
        }
      }
    }
    return { downloads, watches };
  }

  const rawLinks = [];
  for (const div of doc.querySelectorAll("div.dlink")) {
    const a = div.querySelector("a[href]");
    if (a) {
      const u = absUrl(a.getAttribute("href"), finalUrl);
      if (u) rawLinks.push(u);
    }
  }
  for (const link of [...new Set(rawLinks)]) {
    const sub = await collectFinalLinks(opts, link, visited, depth + 1, maxDepth);
    downloads.push(...sub.downloads);
    watches.push(...sub.watches);
  }
  return { downloads, watches };
}

function qualityLabel(raw) {
  const m = (raw || "").match(/\(([^()]*)\)\s*$/);
  return m && m[1].trim() ? m[1].trim() : (raw || "").trim();
}

export function qualityRank(q) {
  const low = (q || "").toLowerCase();
  const m = low.match(/\b(\d{3,4})\s*p\b/);
  if (m) return parseInt(m[1], 10);
  if (low.includes("4k") || low.includes("2160")) return 2160;
  for (const [key, rank] of [["low", 300], ["lq", 300], ["sd", 480], ["hd", 720]]) {
    if (low.includes(key)) return rank;
  }
  return 9999;
}

function flattenQualities(linksDict) {
  const list = [];
  const seen = new Set();
  for (const [q, urls] of Object.entries(linksDict || {})) {
    if (seen.has(q) || !urls?.length) continue;
    seen.add(q);
    list.push({ label: qualityLabel(q), quality: q, url: urls[0] });
  }
  return list.sort((a, b) => qualityRank(a.label) - qualityRank(b.label));
}

function isSeriesMain(doc) {
  const divF = doc.querySelector("div.f");
  if (!divF) return false;
  return (divF.textContent || "").toLowerCase().includes("season");
}

function parseSeasonEpisode(rawName, url) {
  let season = 0;
  let episode = null;
  let m = (rawName || "").match(/season\s*(\d+)/i) || (url || "").match(/season[-_](\d+)/i);
  if (m) season = parseInt(m[1], 10);

  m = (rawName || "").match(/(?:epi|episode)[-_ ]?(\d+)/i) || (url || "").match(/(?:epi|episode)[-_](\d+)/i);
  if (m) episode = parseInt(m[1], 10);

  return { season, episode };
}

function extractEpisodeName(rawText) {
  let text = rawText || "";
  if (text.startsWith("Moviesda.Mobi - ")) {
    text = text.slice("Moviesda.Mobi - ".length);
  }
  text = text.replace(/\s+File Size:.*$/i, "");
  text = text.replace(/\.mp4\s*$/i, "");
  text = text.replace(/\s+\d+p\s*(HD)?\s*$/i, "");
  return text.trim();
}

async function fetchSeries(opts, base, movieDoc, movieFinalUrl) {
  const seasonUrl = firstHref(movieDoc.querySelector("div.f"), movieFinalUrl);
  if (!seasonUrl) return [{ ...base, error: "no season link found" }];

  let seasonFetched;
  try {
    seasonFetched = await fetchDocument(opts, seasonUrl);
  } catch (err) {
    return [{ ...base, error: err.message }];
  }

  const qualityPages = [];
  for (const div of seasonFetched.doc.querySelectorAll("div.f")) {
    const a = div.querySelector("a[href]");
    const link = a ? absUrl(a.getAttribute("href"), seasonFetched.finalUrl) : null;
    if (link && a) {
      qualityPages.push([qualityLabel(a.textContent || ""), link]);
    }
  }
  if (!qualityPages.length) return [{ ...base, error: "no quality pages found" }];

  const episodeMap = new Map();
  for (const [qLabel, qUrl] of qualityPages) {
    let qFetched;
    try {
      qFetched = await fetchDocument(opts, qUrl);
    } catch {
      continue;
    }

    for (const div of qFetched.doc.querySelectorAll("div.mv-content")) {
      const epLink = firstHref(div, qFetched.finalUrl);
      if (!epLink) continue;
      const epName = extractEpisodeName((div.textContent || "").trim()) || base.name;
      const { downloads, watches } = await collectFinalLinks(opts, epLink);

      if (!episodeMap.has(epName)) {
        episodeMap.set(epName, { epUrl: epLink, downloads: {}, watches: {} });
      }
      const entry = episodeMap.get(epName);
      if (downloads.length) entry.downloads[qLabel] = downloads;
      if (watches.length) entry.watches[qLabel] = watches;
    }
  }

  if (!episodeMap.size) return [{ ...base, error: "no episodes found" }];

  const episodes = [];
  for (const [epName, data] of episodeMap.entries()) {
    const { season, episode } = parseSeasonEpisode(epName, data.epUrl);
    episodes.push({
      name: epName,
      sourceUrl: base.sourceUrl,
      episodeUrl: data.epUrl,
      downloadQualities: flattenQualities(data.downloads),
      watchQualities: flattenQualities(data.watches),
      isSeries: true,
      seriesName: base.name,
      season,
      episodeNumber: episode,
      error: null,
    });
  }
  return episodes;
}

async function fetchMovieElement(opts, el, listingBase) {
  const a = el.querySelector("a[href]");
  const name = a ? (a.textContent || "").trim() : null;
  const sourceUrl = a ? absUrl(a.getAttribute("href"), listingBase) : null;

  const base = {
    name: name || "Untitled",
    sourceUrl,
    episodeUrl: null,
    downloadQualities: [],
    watchQualities: [],
    isSeries: false,
    seriesName: null,
    season: 0,
    episodeNumber: null,
    error: null,
  };

  if (!sourceUrl) return [{ ...base, error: "no movie link found" }];

  try {
    const movieFetched = await fetchDocument(opts, sourceUrl);
    if (isSeriesMain(movieFetched.doc)) {
      return await fetchSeries(opts, base, movieFetched.doc, movieFetched.finalUrl);
    }

    const innerUrl = firstHref(movieFetched.doc.querySelector("div.f"), movieFetched.finalUrl);
    if (!innerUrl) return [{ ...base, error: "no inner link found" }];

    const innerFetched = await fetchDocument(opts, innerUrl);
    const qualityLinks = [];
    for (const div of innerFetched.doc.querySelectorAll("div.f")) {
      const qa = div.querySelector("a[href]");
      const link = qa ? absUrl(qa.getAttribute("href"), innerFetched.finalUrl) : null;
      if (link && qa) {
        qualityLinks.push([(qa.textContent || "").trim() || "unknown", link]);
      }
    }

    const dlDict = {};
    const watchDict = {};

    for (const [quality, qLink] of qualityLinks) {
      let qFetched;
      try {
        qFetched = await fetchDocument(opts, qLink);
      } catch {
        continue;
      }
      const visited = new Set();
      for (const mvDiv of qFetched.doc.querySelectorAll("div.mv-content")) {
        const nextUrl = firstHref(mvDiv, qFetched.finalUrl);
        if (!nextUrl) continue;
        const { downloads, watches } = await collectFinalLinks(opts, nextUrl, visited);
        if (downloads.length) {
          dlDict[quality] = dlDict[quality] || [];
          for (const u of downloads) if (!dlDict[quality].includes(u)) dlDict[quality].push(u);
        }
        if (watches.length) {
          watchDict[quality] = watchDict[quality] || [];
          for (const u of watches) if (!watchDict[quality].includes(u)) watchDict[quality].push(u);
        }
      }
    }

    base.downloadQualities = flattenQualities(dlDict);
    base.watchQualities = flattenQualities(watchDict);
  } catch (err) {
    base.error = err.message;
  }
  return [base];
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await fn(items[cur], cur);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function getLatestListingUrl(opts, page) {
  const base = normalizeBaseUrl(opts?.sourceBaseUrl);
  const path = new URL("/tamil-2026-movies/", base).toString();
  return `${path}?page=${page}`;
}

export async function fetchLatestMovies(opts, page = 1, onProgress = null) {
  const listingUrl = getLatestListingUrl(opts, page);
  const { doc, finalUrl } = await fetchDocument(opts, listingUrl);
  const elements = Array.from(doc.querySelectorAll("div.f")).slice(0, 16);

  let completed = 0;
  const nested = await mapPool(elements, MAX_CONCURRENCY, async (el) => {
    const res = await fetchMovieElement(opts, el, finalUrl);
    completed++;
    if (onProgress) onProgress(completed, elements.length);
    return res;
  });

  return nested.flat().filter((m) => !m.error);
}

export async function searchRemoteMovies(opts, query, maxPages = 3) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return [];
  const results = [];
  const seen = new Set();

  for (let page = 1; page <= maxPages; page++) {
    let fetched;
    try {
      fetched = await fetchDocument(opts, getLatestListingUrl(opts, page));
    } catch {
      break;
    }
    const elements = Array.from(fetched.doc.querySelectorAll("div.f")).slice(0, 16);
    if (!elements.length) break;

    const matches = elements.filter((el) => (el.textContent || "").toLowerCase().includes(q));
    if (!matches.length) continue;

    const nested = await mapPool(matches, MAX_CONCURRENCY, (el) =>
      fetchMovieElement(opts, el, fetched.finalUrl)
    );
    for (const m of nested.flat()) {
      if (!m.error && m.name && !seen.has(m.name)) {
        seen.add(m.name);
        results.push(m);
      }
    }
    if (results.length >= 16) break;
  }
  return results;
}

export async function resolveWatchStream(opts, pageUrl) {
  if (!pageUrl) return null;
  const { doc, finalUrl } = await fetchDocument(opts, pageUrl);
  const video = doc.querySelector("video");
  if (video) {
    const src = video.getAttribute("src");
    if (src) return absUrl(src, finalUrl);
    const source = video.querySelector("source[src]");
    if (source) return absUrl(source.getAttribute("src"), finalUrl);
  }
  const anySource = doc.querySelector("source[src]");
  return anySource ? absUrl(anySource.getAttribute("src"), finalUrl) : null;
}

export async function resolveFreshDownloadLink(opts, sourceUrl, qualityLabelTarget = null, episodeName = null) {
  if (!sourceUrl) return null;
  const movieFetched = await fetchDocument(opts, sourceUrl);
  const doc = movieFetched.doc;
  const finalUrl = movieFetched.finalUrl;

  if (isSeriesMain(doc)) {
    const seasonUrl = firstHref(doc.querySelector("div.f"), finalUrl);
    if (!seasonUrl) return null;
    const seasonFetched = await fetchDocument(opts, seasonUrl);
    const want = (qualityLabelTarget || "").trim().toLowerCase();
    const wantEp = (episodeName || "").trim().toLowerCase();

    const tryQuality = async (qUrl, requireEp) => {
      const qFetched = await fetchDocument(opts, qUrl);
      for (const div2 of qFetched.doc.querySelectorAll("div.mv-content")) {
        const epLink = firstHref(div2, qFetched.finalUrl);
        if (!epLink) continue;
        if (requireEp && wantEp) {
          const epLabel = extractEpisodeName((div2.textContent || "").trim()).toLowerCase();
          if (epLabel !== wantEp) continue;
        }
        const { downloads } = await collectFinalLinks(opts, epLink);
        if (downloads.length) return downloads[0];
      }
      return null;
    };

    const qEls = Array.from(seasonFetched.doc.querySelectorAll("div.f"));
    for (const div of qEls) {
      const qLink = firstHref(div, seasonFetched.finalUrl);
      const a = div.querySelector("a[href]");
      const ql = a ? qualityLabel(a.textContent || "").toLowerCase() : "";
      if (want && ql !== want) continue;
      if (qLink) {
        const found = await tryQuality(qLink, true);
        if (found) return found;
      }
    }
    for (const div of qEls) {
      const qLink = firstHref(div, seasonFetched.finalUrl);
      if (qLink) {
        const found = await tryQuality(qLink, Boolean(wantEp));
        if (found) return found;
      }
    }
    return null;
  }

  if (!doc.querySelector("div.f")) {
    const { downloads } = await collectFinalLinks(opts, sourceUrl);
    return downloads[0] || null;
  }

  const innerUrl = firstHref(doc.querySelector("div.f"), finalUrl);
  if (!innerUrl) return null;
  const innerFetched = await fetchDocument(opts, innerUrl);
  const candidates = [];
  for (const div of innerFetched.doc.querySelectorAll("div.f")) {
    const a = div.querySelector("a[href]");
    const link = a ? absUrl(a.getAttribute("href"), innerFetched.finalUrl) : null;
    if (link && a) candidates.push([qualityLabel(a.textContent || ""), link]);
  }
  if (!candidates.length) return null;

  let chosen = null;
  if (qualityLabelTarget) {
    const want = qualityLabelTarget.trim().toLowerCase();
    chosen = candidates.find(([l]) => l.toLowerCase() === want)?.[1]
      || candidates.find(([l]) => want.includes(l.toLowerCase()) || l.toLowerCase().includes(want))?.[1];
  }
  chosen = chosen || candidates[0][1];

  const qFetched = await fetchDocument(opts, chosen);
  const visited = new Set();
  for (const div of qFetched.doc.querySelectorAll("div.mv-content")) {
    const qLink = firstHref(div, qFetched.finalUrl);
    if (!qLink || visited.has(qLink)) continue;
    visited.add(qLink);
    const { downloads } = await collectFinalLinks(opts, qLink);
    if (downloads.length) return downloads[0];
  }
  return null;
}

export function isIosPlayableUrl(urlStr) {
  try {
    const path = new URL(urlStr).pathname.toLowerCase();
    if (path.endsWith(".mkv") || path.endsWith(".avi") || path.endsWith(".webm")) {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export async function testProxyConnection(opts) {
  const mode = opts?.proxyMode || "allorigins";
  if (mode === "worker") {
    const base = normalizeProxyUrl(opts?.proxyUrl);
    if (!base) throw new Error("Enter your Worker URL");
    const res = await fetch(`${base}/health`).then((r) => r.json());
    if (!res?.ok) throw new Error("Worker /health failed");
    return res.tmdbConfigured ? "Worker connected (TMDB secret active)" : "Worker connected";
  }
  const listingUrl = getLatestListingUrl(opts, 1);
  const { doc } = await fetchDocument(opts, listingUrl);
  const count = doc.querySelectorAll("div.f").length;
  return `Proxy connected (${count} listing items found)`;
}
