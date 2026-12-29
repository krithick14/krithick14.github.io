import * as db from "./db.js";
import * as scraper from "./scraper.js";
import { lookupTmdb, testTmdbDirect } from "./tmdb.js";

const INITIAL_SCRAPE_PAGES = 2;
const DEFAULT_WORKER_URL = "https://moviesflix-proxy.snn-chn-2026.workers.dev";

const state = {
  proxyMode: "worker",
  proxyUrl: DEFAULT_WORKER_URL,
  sourceBaseUrl: scraper.DEFAULT_SOURCE_URL,
  tmdbToken: "",
  movies: [],
  savedMap: new Map(),
  heroIndex: 0,
  scraping: false,
};

function getClientOpts() {
  return {
    proxyMode: state.proxyMode,
    proxyUrl: state.proxyUrl,
    sourceBaseUrl: state.sourceBaseUrl,
    tmdbToken: state.tmdbToken,
  };
}

const el = {
  main: document.getElementById("appMain"),
  searchBar: document.getElementById("searchBar"),
  searchInput: document.getElementById("searchInput"),
  searchForm: document.getElementById("searchForm"),
  searchClearBtn: document.getElementById("searchClearBtn"),
  searchToggleBtn: document.getElementById("searchToggleBtn"),
  scrapeQuickBtn: document.getElementById("scrapeQuickBtn"),
  scrapeBanner: document.getElementById("scrapeBanner"),
  scrapeBannerText: document.getElementById("scrapeBannerText"),
  toast: document.getElementById("toast"),
  watchModal: document.getElementById("watchModal"),
  watchModalTitle: document.getElementById("watchModalTitle"),
  watchModalVideo: document.getElementById("watchModalVideo"),
  watchModalFrame: document.getElementById("watchModalFrame"),
  watchModalLoading: document.getElementById("watchModalLoading"),
  watchModalLoadingText: document.getElementById("watchModalLoadingText"),
  watchModalError: document.getElementById("watchModalError"),
  watchModalCloseBtn: document.getElementById("watchModalCloseBtn"),
  sheetModal: document.getElementById("sheetModal"),
  sheetModalTitle: document.getElementById("sheetModalTitle"),
  sheetModalBody: document.getElementById("sheetModalBody"),
  sheetModalClose: document.getElementById("sheetModalClose"),
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toast(msg, type = "info") {
  el.toast.textContent = msg;
  el.toast.className = `ott-toast ${type === "error" ? "error" : ""}`;
  el.toast.style.display = "block";
  clearTimeout(el.toast._timer);
  el.toast._timer = setTimeout(() => {
    el.toast.style.display = "none";
  }, 3400);
}

function openSheet(title, htmlContent) {
  el.sheetModalTitle.textContent = title;
  el.sheetModalBody.innerHTML = htmlContent;
  el.sheetModal.classList.add("open");
}

function closeSheet() {
  el.sheetModal.classList.remove("open");
}

el.sheetModalClose.addEventListener("click", closeSheet);
el.sheetModal.addEventListener("click", (e) => {
  if (e.target === el.sheetModal) closeSheet();
});

let activeMovieId = null;
let lastProgressSaved = 0;

function closeWatchModal() {
  el.watchModal.classList.remove("open");
  el.watchModalVideo.pause();
  el.watchModalVideo.removeAttribute("src");
  el.watchModalVideo.load();
  el.watchModalVideo.hidden = true;
  el.watchModalFrame.src = "about:blank";
  el.watchModalFrame.hidden = true;
  activeMovieId = null;
  document.body.style.overflow = "";
}

el.watchModalCloseBtn.addEventListener("click", closeWatchModal);

el.watchModalVideo.addEventListener("timeupdate", () => {
  if (!activeMovieId) return;
  const now = Date.now();
  if (now - lastProgressSaved < 5000) return;
  lastProgressSaved = now;
  const pos = el.watchModalVideo.currentTime || 0;
  const dur = el.watchModalVideo.duration || 0;
  db.updateWatchProgress(activeMovieId, pos, dur).then(() => refreshMemoryState());
});

async function playWatchQuality(movieId, qualityIndex) {
  const movie = await db.getMovieById(movieId);
  if (!movie) return toast("Movie not found", "error");
  const qualities = movie.watchQualities || [];
  const q = qualities[qualityIndex];
  if (!q?.url) return toast("No stream URL available", "error");

  activeMovieId = movie.id;
  el.watchModalTitle.textContent = `${q.label} — ${movie.tmdb?.title || movie.name}`;
  el.watchModalVideo.hidden = true;
  el.watchModalFrame.hidden = true;
  el.watchModalError.hidden = true;
  el.watchModalLoading.hidden = false;
  el.watchModalLoadingText.textContent = "Resolving stream via proxy...";
  el.watchModal.classList.add("open");
  document.body.style.overflow = "hidden";

  try {
    const streamUrl = await scraper.resolveWatchStream(getClientOpts(), q.url);
    if (!streamUrl) throw new Error("Stream link could not be extracted.");

    if (!scraper.isIosPlayableUrl(streamUrl)) {
      throw new Error(
        `This stream (${streamUrl.split(".").pop()}) uses a container unsupported by iPhone Safari. Try another quality or download to VLC.`
      );
    }

    el.watchModalVideo.src = streamUrl;
    el.watchModalVideo.hidden = false;
    el.watchModalLoading.hidden = true;

    const saved = state.savedMap.get(movie.id);
    if (saved?.watchPosition > 10 && (!saved.duration || saved.watchPosition < saved.duration - 20)) {
      el.watchModalVideo.addEventListener(
        "loadedmetadata",
        () => {
          try {
            el.watchModalVideo.currentTime = saved.watchPosition;
          } catch {}
        },
        { once: true }
      );
    }
    el.watchModalVideo.play().catch(() => {});
  } catch (err) {
    el.watchModalLoading.hidden = true;
    el.watchModalError.textContent = err.message || "Unable to load stream.";
    el.watchModalError.hidden = false;
  }
}

function playTrailer(trailerKey, title) {
  if (!trailerKey) return;
  el.watchModalTitle.textContent = `${title} — Trailer`;
  el.watchModalVideo.pause();
  el.watchModalVideo.hidden = true;
  el.watchModalError.hidden = true;
  el.watchModalLoading.hidden = true;
  el.watchModalFrame.hidden = false;
  el.watchModalFrame.src = `https://www.youtube.com/embed/${encodeURIComponent(trailerKey)}?playsinline=1&rel=0`;
  el.watchModal.classList.add("open");
  document.body.style.overflow = "hidden";
}

function openDownloadSheet(movie) {
  const quals = movie.downloadQualities || [];
  if (!quals.length) {
    openSheet("Download", `<p class="ott-muted">No download links found for this title.</p>`);
    return;
  }
  const btns = quals
    .map(
      (q, i) => `
      <button type="button" class="btn-ott js-dl-btn" data-idx="${i}">
        <i class="fa-solid fa-download"></i>
        <span class="mono">${esc(q.label)}</span>
      </button>`
    )
    .join("");
  openSheet(
    "Download to iPhone Files",
    `<p class="ott-muted" style="margin:0;">Select quality to resolve a fresh link and save via Safari:</p>
     <div style="display:flex; flex-direction:column; gap:8px;">${btns}</div>`
  );

  el.sheetModalBody.querySelectorAll(".js-dl-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.idx);
      const q = quals[idx];
      btn.disabled = true;
      btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Resolving fresh link...</span>`;
      try {
        const freshUrl = await scraper.resolveFreshDownloadLink(
          getClientOpts(),
          movie.sourceUrl,
          q.label,
          movie.isSeries ? movie.name : null
        );
        const finalUrl = freshUrl || q.url;
        closeSheet();
        const a = document.createElement("a");
        a.href = finalUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.download = "";
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast("Opening download in Safari...");
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = `<i class="fa-solid fa-download"></i> <span class="mono">${esc(q.label)}</span>`;
        toast(err.message || "Download resolve failed", "error");
      }
    });
  });
}

async function refreshMemoryState() {
  const [movies, savedMap, proxyMode, proxyUrl, sourceBaseUrl, tmdbToken] = await Promise.all([
    db.getAllMovies(),
    db.getSavedMap(),
    db.getMeta("proxyMode", "worker"),
    db.getMeta("proxyUrl", DEFAULT_WORKER_URL),
    db.getMeta("sourceBaseUrl", scraper.DEFAULT_SOURCE_URL),
    db.getMeta("tmdbToken", ""),
  ]);
  state.movies = movies;
  state.savedMap = savedMap;
  state.proxyMode = proxyMode || "worker";
  state.proxyUrl = proxyUrl || DEFAULT_WORKER_URL;
  state.sourceBaseUrl = scraper.normalizeBaseUrl(sourceBaseUrl, scraper.DEFAULT_SOURCE_URL);
  state.tmdbToken = tmdbToken || "";
}

function buildDisplayCatalog() {
  const movies = [];
  const seriesMap = new Map();

  for (const m of state.movies) {
    if (m.isSeries && m.seriesName) {
      if (!seriesMap.has(m.seriesName)) {
        seriesMap.set(m.seriesName, {
          ...m,
          displayTitle: m.tmdb?.title || m.seriesName,
          cardUrl: `#/series/${encodeURIComponent(m.seriesName)}`,
          episodes: [],
        });
      }
      seriesMap.get(m.seriesName).episodes.push(m);
    } else if (!m.isSeries) {
      movies.push({
        ...m,
        displayTitle: m.tmdb?.title || m.name,
        cardUrl: `#/movie/${m.id}`,
      });
    }
  }

  const series = Array.from(seriesMap.values());
  return { movies, series, all: [...movies, ...series] };
}

async function enrichMissingTmdb(items) {
  const seenSeries = new Set();
  for (const m of items) {
    if (m.tmdb) continue;
    const kind = m.isSeries ? "tv" : "movie";
    const lookupName = m.isSeries && m.seriesName ? m.seriesName : m.name;
    if (m.isSeries && seenSeries.has(lookupName)) continue;
    if (m.isSeries) seenSeries.add(lookupName);

    const tmdb = await lookupTmdb(getClientOpts(), lookupName, kind);
    if (!tmdb) continue;

    if (m.isSeries && m.seriesName) {
      const eps = await db.getSeriesEpisodes(m.seriesName);
      for (const ep of eps) await db.updateMovieTmdb(ep.id, tmdb);
    } else {
      await db.updateMovieTmdb(m.id, tmdb);
    }
  }
}

async function runScrape(pages = INITIAL_SCRAPE_PAGES) {
  if (state.scraping) return;
  if (state.proxyMode !== "allorigins" && !state.proxyUrl) {
    toast("Add your Proxy URL in Settings or switch to AllOrigins", "error");
    location.hash = "#/settings";
    return;
  }

  state.scraping = true;
  el.scrapeQuickBtn.classList.add("spinning");
  el.scrapeBanner.hidden = false;
  el.scrapeBannerText.textContent = "Fetching catalog pages...";

  try {
    const stored = [];
    for (let p = 1; p <= pages; p++) {
      el.scrapeBannerText.textContent = `Scraping page ${p} of ${pages}...`;
      const scraped = await scraper.fetchLatestMovies(getClientOpts(), p, (done, total) => {
        el.scrapeBannerText.textContent = `Page ${p}/${pages}: parsed ${done}/${total} titles...`;
      });
      for (const item of scraped) {
        stored.push(await db.upsertMovie(item));
      }
    }

    el.scrapeBannerText.textContent = "Fetching TMDB posters & metadata...";
    await enrichMissingTmdb(stored);
    await db.setMeta("lastScrapeAt", new Date().toISOString());
    await refreshMemoryState();
    toast(`Synced ${stored.length} items`);
    renderRoute();
  } catch (err) {
    toast(err.message || "Sync failed", "error");
  } finally {
    state.scraping = false;
    el.scrapeQuickBtn.classList.remove("spinning");
    el.scrapeBanner.hidden = true;
  }
}

function posterCardHtml(item) {
  const title = item.displayTitle || item.tmdb?.title || item.name;
  const poster = item.poster || item.tmdb?.poster_url;
  const rating = item.tmdb?.rating;
  const year = item.tmdb?.year || (item.releaseDate || "").slice(0, 4);
  const href = item.cardUrl || (item.isSeries && item.seriesName ? `#/series/${encodeURIComponent(item.seriesName)}` : `#/movie/${item.id}`);

  return `
    <a class="poster-card" href="${href}">
      <div class="poster-thumb">
        ${
          poster
            ? `<img src="${esc(poster)}" alt="${esc(title)}" loading="lazy">`
            : `<div class="poster-placeholder"><i class="fa-solid fa-film"></i></div>`
        }
        ${item.isSeries ? `<span class="poster-type-badge">SERIES</span>` : ""}
        ${
          rating > 0
            ? `<span class="poster-rating-badge mono"><i class="fa-solid fa-star"></i> ${Number(rating).toFixed(1)}</span>`
            : ""
        }
      </div>
      <h3 class="poster-title">${esc(title)}</h3>
      ${year ? `<div class="poster-sub mono">${esc(year)}</div>` : ""}
    </a>
  `;
}

function renderRail(title, items) {
  if (!items.length) return "";
  return `
    <section class="rail-section">
      <div class="rail-header">
        <h2 class="rail-title">${esc(title)}</h2>
      </div>
      <div class="rail-scroll">
        ${items.map(posterCardHtml).join("")}
      </div>
    </section>
  `;
}

function renderHome() {
  const { movies, series, all } = buildDisplayCatalog();

  if (!all.length) {
    el.main.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-clapperboard"></i>
        <h2 style="margin:0; font-family:var(--font-display);">Ready to Sync</h2>
        <p>Using <strong>${state.proxyMode === "allorigins" ? "AllOrigins Public Proxy" : state.proxyMode === "worker" ? "Cloudflare Worker" : "Custom Proxy"}</strong> with <code>${esc(state.sourceBaseUrl)}</code>. Tap below to scrape titles into your iPhone's IndexedDB, or add a TMDB token in Settings for posters &amp; ratings.</p>
        <div style="display:flex; flex-wrap:wrap; gap:10px; justify-content:center;">
          <button type="button" id="emptySyncBtn" class="btn-ott btn-ott-primary">
            <i class="fa-solid fa-arrows-rotate"></i>
            <span>Sync Catalog Now</span>
          </button>
          <a href="#/settings" class="btn-ott">
            <i class="fa-solid fa-gear"></i>
            <span>Settings</span>
          </a>
        </div>
      </div>
    `;
    document.getElementById("emptySyncBtn")?.addEventListener("click", () => runScrape());
    return;
  }

  const heroPool = all
    .filter((i) => i.backdrop || i.poster)
    .sort((a, b) => (b.tmdb?.rating || 0) - (a.tmdb?.rating || 0))
    .slice(0, 6);
  const slides = heroPool.length ? heroPool : all.slice(0, 4);
  if (state.heroIndex >= slides.length) state.heroIndex = 0;
  const hero = slides[state.heroIndex];
  const heroBg = hero.backdrop || hero.poster || "";

  const continueItems = [];
  for (const [mid, saved] of state.savedMap.entries()) {
    if (saved.watchPosition > 10) {
      const m = state.movies.find((x) => x.id === mid);
      if (m) continueItems.push({ ...m, displayTitle: m.tmdb?.title || m.name, cardUrl: `#/movie/${m.id}` });
    }
  }

  const latest = [...all].sort((a, b) => (b.releaseDate || "").localeCompare(a.releaseDate || "")).slice(0, 18);
  const topRated = [...all].filter((i) => (i.tmdb?.rating || 0) >= 6.5).sort((a, b) => (b.tmdb?.rating || 0) - (a.tmdb?.rating || 0)).slice(0, 18);

  const genresMap = new Map();
  for (const item of all) {
    for (const g of item.tmdb?.genres || []) {
      if (!genresMap.has(g)) genresMap.set(g, []);
      genresMap.get(g).push(item);
    }
  }
  const genreRails = Array.from(genresMap.entries())
    .filter(([, list]) => list.length >= 3)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 6)
    .map(([gName, list]) => renderRail(gName, list.slice(0, 16)))
    .join("");

  el.main.innerHTML = `
    <section class="hero-section">
      ${heroBg ? `<img class="hero-bg" src="${esc(heroBg)}" alt="${esc(hero.displayTitle)}">` : ""}
      <div class="hero-scrim"></div>
      <div class="hero-content">
        <div class="hero-badges">
          ${hero.tmdb?.rating ? `<span class="badge-pill badge-gold mono"><i class="fa-solid fa-star"></i> ${Number(hero.tmdb.rating).toFixed(1)}</span>` : ""}
          ${hero.tmdb?.year ? `<span class="badge-pill mono">${esc(hero.tmdb.year)}</span>` : ""}
          ${hero.isSeries ? `<span class="badge-pill">Series</span>` : ""}
        </div>
        <h1 class="hero-title">${esc(hero.displayTitle)}</h1>
        ${hero.tmdb?.overview ? `<p class="hero-overview">${esc(hero.tmdb.overview)}</p>` : ""}
        <div class="hero-actions">
          <a href="${hero.cardUrl}" class="btn-ott btn-ott-primary">
            <i class="fa-solid fa-play"></i>
            <span>Watch Now</span>
          </a>
          ${
            hero.tmdb?.trailer_key
              ? `<button type="button" class="btn-ott btn-ott-frosted" id="heroTrailerBtn">
                   <i class="fa-solid fa-circle-play"></i>
                   <span>Trailer</span>
                 </button>`
              : ""
          }
        </div>
        <div class="hero-dots">
          ${slides
            .map(
              (_, i) => `<button type="button" class="hero-dot ${i === state.heroIndex ? "active" : ""}" data-hero-idx="${i}" aria-label="Slide ${i + 1}"></button>`
            )
            .join("")}
        </div>
      </div>
    </section>

    ${renderRail("Continue Watching", continueItems)}
    ${renderRail("Latest Releases", latest)}
    ${renderRail("Top Rated", topRated)}
    ${renderRail("TV Series", series.slice(0, 18))}
    ${renderRail("Movies", movies.slice(0, 18))}
    ${genreRails}
  `;

  document.getElementById("heroTrailerBtn")?.addEventListener("click", () => {
    playTrailer(hero.tmdb.trailer_key, hero.displayTitle);
  });
  el.main.querySelectorAll(".hero-dot").forEach((dot) => {
    dot.addEventListener("click", () => {
      state.heroIndex = Number(dot.dataset.heroIdx);
      renderHome();
    });
  });
}

function renderCatalogGrid(title, items) {
  el.main.innerHTML = `
    <div class="container-pad">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:14px;">
        <h1 style="margin:0; font-family:var(--font-display); font-size:24px;">${esc(title)}</h1>
        <span class="badge-pill mono">${items.length}</span>
      </div>
      ${
        items.length
          ? `<div class="poster-grid">${items.map(posterCardHtml).join("")}</div>`
          : `<div class="empty-state"><i class="fa-solid fa-film"></i><p>Nothing here yet. Try syncing the catalog.</p></div>`
      }
    </div>
  `;
}

async function renderMovieDetail(movieId) {
  const movie = await db.getMovieById(movieId);
  if (!movie) {
    el.main.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><p>Title not found.</p><a href="#/" class="btn-ott">Back Home</a></div>`;
    return;
  }

  const t = movie.tmdb || {};
  const title = t.title || movie.name;
  const bg = t.backdrop_url || movie.backdrop || movie.poster || "";
  const isSaved = Boolean(state.savedMap.get(movie.id)?.bookmarked);
  const wQuals = movie.watchQualities || [];
  const dQuals = movie.downloadQualities || [];

  el.main.innerHTML = `
    <section class="detail-hero">
      ${bg ? `<img class="hero-bg" src="${esc(bg)}" alt="${esc(title)}">` : ""}
      <div class="hero-scrim"></div>
      <div class="detail-top-bar">
        <button type="button" id="detailBackBtn" class="btn-ott btn-ott-frosted btn-sm">
          <i class="fa-solid fa-arrow-left"></i> <span>Back</span>
        </button>
        <button type="button" id="bookmarkBtn" class="btn-ott btn-ott-frosted btn-sm">
          <i class="fa-${isSaved ? "solid" : "regular"} fa-bookmark"></i>
          <span>${isSaved ? "Saved" : "Save"}</span>
        </button>
      </div>
      <div style="position:relative; z-index:2; display:flex; flex-direction:column; gap:10px; margin-top:40px;">
        <h1 class="hero-title">${esc(title)}</h1>
        <div class="hero-actions">
          ${
            wQuals.length
              ? `<button type="button" id="primaryPlayBtn" class="btn-ott btn-ott-primary">
                   <i class="fa-solid fa-play"></i> <span>Play</span>
                 </button>`
              : ""
          }
          ${
            dQuals.length
              ? `<button type="button" id="primaryDownloadBtn" class="btn-ott btn-ott-frosted">
                   <i class="fa-solid fa-download"></i> <span>Download</span>
                 </button>`
              : ""
          }
          ${
            t.trailer_key
              ? `<button type="button" id="detailTrailerBtn" class="btn-ott btn-ott-frosted">
                   <i class="fa-solid fa-circle-play"></i> <span>Trailer</span>
                 </button>`
              : ""
          }
        </div>
      </div>
    </section>

    <div class="detail-body">
      <div class="meta-row mono">
        ${t.rating ? `<span style="color:var(--accent-gold);"><i class="fa-solid fa-star"></i> ${Number(t.rating).toFixed(1)}</span>` : ""}
        ${t.release_date ? `<span class="ott-muted">${esc(t.release_date.slice(0, 4))}</span>` : ""}
        ${t.runtime ? `<span class="ott-muted">${t.runtime}m</span>` : ""}
        <span class="badge-pill">HD</span>
      </div>

      ${t.tagline ? `<p style="margin:0; font-style:italic; color:var(--on-surface-variant);">"${esc(t.tagline)}"</p>` : ""}
      ${t.overview ? `<p style="margin:0; line-height:1.55;">${esc(t.overview)}</p>` : ""}

      <div style="display:flex; flex-direction:column; gap:6px; font-size:13px; color:var(--on-surface-variant);">
        ${t.genres?.length ? `<div><strong style="color:var(--on-surface);">Genres:</strong> ${esc(t.genres.join(", "))}</div>` : ""}
        ${t.director ? `<div><strong style="color:var(--on-surface);">Director:</strong> ${esc(t.director)}</div>` : ""}
        ${
          t.cast?.length
            ? `<div>
                 <strong style="color:var(--on-surface);">Cast:</strong>
                 ${esc(t.cast.slice(0, 4).map((c) => c.name).join(", "))}
                 <button type="button" id="moreCastBtn" style="background:none; border:0; color:var(--primary); font-weight:600; cursor:pointer; padding:0 4px;">More</button>
               </div>`
            : ""
        }
      </div>

      <section class="quality-strip">
        <div style="font-weight:700; font-size:15px;"><i class="fa-solid fa-circle-play"></i> Watch Online</div>
        <div class="quality-pills">
          ${
            wQuals.length
              ? wQuals
                  .map(
                    (q, idx) => `<button type="button" class="btn-ott js-watch-q" data-idx="${idx}">
                                   <i class="fa-solid fa-play"></i> <span class="mono">${esc(q.label)}</span>
                                 </button>`
                  )
                  .join("")
              : `<span class="ott-muted">No online watch streams found.</span>`
          }
        </div>
      </section>
    </div>
  `;

  document.getElementById("detailBackBtn")?.addEventListener("click", () => history.back());
  document.getElementById("bookmarkBtn")?.addEventListener("click", async () => {
    const saved = await db.toggleBookmark(movie.id);
    await refreshMemoryState();
    toast(saved ? "Saved to your list" : "Removed from Saved");
    renderMovieDetail(movie.id);
  });
  document.getElementById("primaryPlayBtn")?.addEventListener("click", () => playWatchQuality(movie.id, 0));
  document.getElementById("primaryDownloadBtn")?.addEventListener("click", () => openDownloadSheet(movie));
  document.getElementById("detailTrailerBtn")?.addEventListener("click", () => playTrailer(t.trailer_key, title));
  document.getElementById("moreCastBtn")?.addEventListener("click", () => {
    const rows = (t.cast || [])
      .map((c) => `<div style="display:flex; justify-content:space-between; gap:10px; padding:6px 0; border-bottom:1px solid var(--outline-variant);"><span>${esc(c.name)}</span><span class="ott-muted">${esc(c.role || "")}</span></div>`)
      .join("");
    openSheet(`${title} — Cast`, rows);
  });
  el.main.querySelectorAll(".js-watch-q").forEach((btn) => {
    btn.addEventListener("click", () => playWatchQuality(movie.id, Number(btn.dataset.idx)));
  });
}

async function renderSeriesDetail(seriesName) {
  const episodes = await db.getSeriesEpisodes(seriesName);
  if (!episodes.length) {
    el.main.innerHTML = `<div class="empty-state"><i class="fa-solid fa-tv"></i><p>Series not found.</p><a href="#/" class="btn-ott">Back Home</a></div>`;
    return;
  }

  const first = episodes[0];
  const t = first.tmdb || {};
  const title = t.title || seriesName;
  const bg = t.backdrop_url || first.backdrop || first.poster || "";

  const seasonsMap = new Map();
  for (const ep of episodes) {
    const sNum = ep.season || 1;
    if (!seasonsMap.has(sNum)) seasonsMap.set(sNum, []);
    seasonsMap.get(sNum).push(ep);
  }
  const seasons = Array.from(seasonsMap.entries()).sort((a, b) => a[0] - b[0]);
  let activeSeason = seasons[0][0];

  const draw = () => {
    const eps = seasonsMap.get(activeSeason) || [];
    el.main.innerHTML = `
      <section class="detail-hero">
        ${bg ? `<img class="hero-bg" src="${esc(bg)}" alt="${esc(title)}">` : ""}
        <div class="hero-scrim"></div>
        <div class="detail-top-bar">
          <button type="button" id="seriesBackBtn" class="btn-ott btn-ott-frosted btn-sm">
            <i class="fa-solid fa-arrow-left"></i> <span>Back</span>
          </button>
        </div>
        <div style="position:relative; z-index:2; display:flex; flex-direction:column; gap:10px; margin-top:40px;">
          <h1 class="hero-title">${esc(title)}</h1>
          <div class="hero-actions">
            ${
              first.watchQualities?.length
                ? `<button type="button" id="playFirstEpBtn" class="btn-ott btn-ott-primary">
                     <i class="fa-solid fa-play"></i> <span>Play S${activeSeason} E${first.episodeNumber || 1}</span>
                   </button>`
                : ""
            }
            ${
              t.trailer_key
                ? `<button type="button" id="seriesTrailerBtn" class="btn-ott btn-ott-frosted">
                     <i class="fa-solid fa-circle-play"></i> <span>Trailer</span>
                   </button>`
                : ""
            }
          </div>
        </div>
      </section>

      <div class="detail-body">
        ${t.overview ? `<p style="margin:0; line-height:1.55;">${esc(t.overview)}</p>` : ""}

        <div class="season-tabs">
          ${seasons
            .map(
              ([sNum]) => `<button type="button" class="season-tab ${sNum === activeSeason ? "active" : ""}" data-season="${sNum}">Season ${sNum}</button>`
            )
            .join("")}
        </div>

        <div class="ep-list">
          ${eps
            .map(
              (ep, idx) => `
              <div class="ep-card">
                <a href="#/movie/${ep.id}" class="ep-info">
                  <div class="ep-title">${esc(ep.name)}</div>
                  <div class="poster-sub mono">S${ep.season || 1} · E${String(ep.episodeNumber || idx + 1).padStart(2, "0")}</div>
                </a>
                <div class="ep-actions">
                  ${
                    ep.downloadQualities?.length
                      ? `<button type="button" class="btn-ott btn-sm js-ep-dl" data-id="${ep.id}" aria-label="Download">
                           <i class="fa-solid fa-download"></i>
                         </button>`
                      : ""
                  }
                  ${
                    ep.watchQualities?.length
                      ? `<button type="button" class="btn-ott btn-ott-primary btn-sm js-ep-play" data-id="${ep.id}">
                           <i class="fa-solid fa-play"></i> <span>Play</span>
                         </button>`
                      : ""
                  }
                </div>
              </div>`
            )
            .join("")}
        </div>
      </div>
    `;

    document.getElementById("seriesBackBtn")?.addEventListener("click", () => history.back());
    document.getElementById("playFirstEpBtn")?.addEventListener("click", () => playWatchQuality(first.id, 0));
    document.getElementById("seriesTrailerBtn")?.addEventListener("click", () => playTrailer(t.trailer_key, title));
    el.main.querySelectorAll(".season-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeSeason = Number(btn.dataset.season);
        draw();
      });
    });
    el.main.querySelectorAll(".js-ep-play").forEach((btn) => {
      btn.addEventListener("click", () => playWatchQuality(Number(btn.dataset.id), 0));
    });
    el.main.querySelectorAll(".js-ep-dl").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ep = await db.getMovieById(Number(btn.dataset.id));
        if (ep) openDownloadSheet(ep);
      });
    });
  };
  draw();
}

function renderSaved() {
  const savedItems = [];
  for (const [mid, s] of state.savedMap.entries()) {
    if (s.bookmarked || s.watchPosition > 10) {
      const m = state.movies.find((x) => x.id === mid);
      if (m) {
        savedItems.push({
          ...m,
          displayTitle: m.tmdb?.title || m.name,
          cardUrl: `#/movie/${m.id}`,
        });
      }
    }
  }
  renderCatalogGrid("Saved & Resume Watching", savedItems);
}

async function renderSearch(query) {
  const q = (query || "").trim();
  const ql = q.toLowerCase();
  const { all } = buildDisplayCatalog();
  const localMatches = ql
    ? all.filter(
        (m) =>
          (m.displayTitle || "").toLowerCase().includes(ql) ||
          (m.name || "").toLowerCase().includes(ql) ||
          (m.tmdb?.genres || []).some((g) => g.toLowerCase().includes(ql))
      )
    : [];

  el.main.innerHTML = `
    <div class="container-pad">
      <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin-bottom:14px;">
        <h1 style="margin:0; font-family:var(--font-display); font-size:22px;">Search: "${esc(q)}"</h1>
        <button type="button" id="remoteSearchBtn" class="btn-ott btn-ott-primary btn-sm">
          <i class="fa-solid fa-globe"></i> <span>Search Site Live</span>
        </button>
      </div>
      <div id="searchGridWrap">
        ${
          localMatches.length
            ? `<div class="poster-grid">${localMatches.map(posterCardHtml).join("")}</div>`
            : `<div class="empty-state"><i class="fa-solid fa-magnifying-glass"></i><p>No cached matches. Tap "Search Site Live" to scrape directly through your proxy.</p></div>`
        }
      </div>
    </div>
  `;

  document.getElementById("remoteSearchBtn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (state.proxyMode !== "allorigins" && !state.proxyUrl) {
      return toast("Configure Proxy URL in Settings first", "error");
    }
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Searching...</span>`;
    try {
      const found = await scraper.searchRemoteMovies(getClientOpts(), q, 3);
      const saved = [];
      for (const item of found) saved.push(await db.upsertMovie(item));
      await enrichMissingTmdb(saved);
      await refreshMemoryState();
      toast(`Found ${saved.length} title(s)`);
      renderSearch(q);
    } catch (err) {
      toast(err.message || "Live search failed", "error");
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-globe"></i> <span>Search Site Live</span>`;
    }
  });
}

async function renderSettings() {
  const lastScrape = await db.getMeta("lastScrapeAt", null);
  el.main.innerHTML = `
    <div class="container-pad" style="display:flex; flex-direction:column; gap:16px; max-width:720px;">
      <h1 style="margin:0; font-family:var(--font-display); font-size:24px;">Settings</h1>

      <section class="card-panel">
        <h2>Proxy &amp; Direct TMDB</h2>
        <label class="field-label">
          <span>HTML Proxy Mode</span>
          <select id="proxyModeSelect" class="input-ott">
            <option value="allorigins" ${state.proxyMode === "allorigins" ? "selected" : ""}>AllOrigins Public Proxy (No Account Needed)</option>
            <option value="worker" ${state.proxyMode === "worker" ? "selected" : ""}>Cloudflare Worker Proxy</option>
            <option value="custom" ${state.proxyMode === "custom" ? "selected" : ""}>Custom CORS Proxy URL</option>
          </select>
        </label>
        <label class="field-label" id="proxyUrlField" ${state.proxyMode === "allorigins" ? "hidden" : ""}>
          <span>Proxy Base URL (Worker URL or custom URL with optional {url})</span>
          <input id="proxyUrlInput" class="input-ott" type="url" value="${esc(state.proxyUrl)}" placeholder="https://your-proxy.example.com/?url={url}">
        </label>
        <label class="field-label">
          <span>Source Site Base URL</span>
          <input id="sourceBaseUrlInput" class="input-ott" type="url" value="${esc(state.sourceBaseUrl)}" placeholder="https://moviesda37.com/">
        </label>
        <label class="field-label">
          <span>TMDB Read Access Token (called directly from iPhone for posters &amp; ratings)</span>
          <input id="tmdbTokenInput" class="input-ott" type="password" value="${esc(state.tmdbToken)}" placeholder="eyJ...">
        </label>
        <div style="display:flex; flex-wrap:wrap; gap:10px;">
          <button type="button" id="saveProxyBtn" class="btn-ott btn-ott-primary">
            <i class="fa-solid fa-check"></i> <span>Save &amp; Test</span>
          </button>
          <button type="button" id="syncCatalogBtn" class="btn-ott">
            <i class="fa-solid fa-arrows-rotate"></i> <span>Sync Catalog (2 Pages)</span>
          </button>
        </div>
      </section>

      <section class="card-panel">
        <h2>On-Device IndexedDB Storage</h2>
        <div class="stat-grid">
          <div class="stat-box">
            <div class="stat-val mono">${state.movies.length}</div>
            <div class="stat-lbl">Stored Movies / Episodes</div>
          </div>
          <div class="stat-box">
            <div class="stat-val mono" style="font-size:14px;">${lastScrape ? new Date(lastScrape).toLocaleString() : "Never"}</div>
            <div class="stat-lbl">Last Synced</div>
          </div>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:10px;">
          <button type="button" id="exportBackupBtn" class="btn-ott">
            <i class="fa-solid fa-file-export"></i> <span>Export JSON Backup</span>
          </button>
          <label class="btn-ott" style="cursor:pointer;">
            <i class="fa-solid fa-file-import"></i> <span>Import Backup</span>
            <input id="importBackupInput" type="file" accept="application/json" hidden>
          </label>
          <button type="button" id="clearDbBtn" class="btn-ott btn-ott-danger">
            <i class="fa-solid fa-trash"></i> <span>Clear Catalog</span>
          </button>
        </div>
      </section>

      <section class="card-panel">
        <h2>Add to iPhone Home Screen</h2>
        <p class="ott-muted" style="margin:0; font-size:13px;">
          Open this site in <strong>Safari</strong> on iPhone, tap the <strong>Share</strong> icon, and select
          <strong>Add to Home Screen</strong> to run full-screen with persistent IndexedDB storage.
        </p>
      </section>
    </div>
  `;

  const modeEl = document.getElementById("proxyModeSelect");
  const urlFieldEl = document.getElementById("proxyUrlField");
  modeEl?.addEventListener("change", () => {
    if (urlFieldEl) urlFieldEl.hidden = modeEl.value === "allorigins";
  });

  document.getElementById("saveProxyBtn")?.addEventListener("click", async () => {
    const pMode = modeEl?.value || "allorigins";
    const pUrl = scraper.normalizeProxyUrl(document.getElementById("proxyUrlInput").value);
    const sUrl = scraper.normalizeBaseUrl(document.getElementById("sourceBaseUrlInput").value);
    const tTok = document.getElementById("tmdbTokenInput").value.trim();

    await db.setMeta("proxyMode", pMode);
    await db.setMeta("proxyUrl", pUrl);
    await db.setMeta("sourceBaseUrl", sUrl);
    await db.setMeta("tmdbToken", tTok);
    await refreshMemoryState();

    try {
      const msg = await scraper.testProxyConnection(getClientOpts());
      if (tTok && pMode !== "worker") {
        const tmdbOk = await testTmdbDirect(tTok);
        toast(tmdbOk ? `${msg} · Direct TMDB OK` : `${msg} · TMDB token invalid`, tmdbOk ? "info" : "error");
      } else {
        toast(msg);
      }
    } catch (err) {
      toast(`Saved, but proxy test failed: ${err.message}`, "error");
    }
  });

  document.getElementById("syncCatalogBtn")?.addEventListener("click", () => runScrape(2));

  document.getElementById("exportBackupBtn")?.addEventListener("click", async () => {
    const data = await db.exportBackup();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `moviesflix-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  document.getElementById("importBackupInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      await db.importBackup(json);
      await refreshMemoryState();
      toast("Backup restored");
      renderSettings();
    } catch (err) {
      toast(err.message || "Invalid backup file", "error");
    }
  });

  document.getElementById("clearDbBtn")?.addEventListener("click", async () => {
    await db.clearCatalog();
    await refreshMemoryState();
    toast("Catalog cleared");
    renderSettings();
  });
}

function updateActiveNav(routeKey) {
  document.querySelectorAll("[data-route]").forEach((node) => {
    node.classList.toggle("active", node.dataset.route === routeKey);
  });
}

async function renderRoute() {
  const hash = location.hash || "#/";
  window.scrollTo({ top: 0, behavior: "instant" });

  if (hash === "#/" || hash === "") {
    updateActiveNav("home");
    renderHome();
  } else if (hash === "#/movies") {
    updateActiveNav("movies");
    renderCatalogGrid("Movies", buildDisplayCatalog().movies);
  } else if (hash === "#/series") {
    updateActiveNav("series");
    renderCatalogGrid("TV Series", buildDisplayCatalog().series);
  } else if (hash === "#/saved") {
    updateActiveNav("saved");
    renderSaved();
  } else if (hash === "#/settings") {
    updateActiveNav("settings");
    await renderSettings();
  } else if (hash.startsWith("#/search")) {
    updateActiveNav("");
    const q = new URLSearchParams(hash.split("?")[1] || "").get("q") || "";
    await renderSearch(q);
  } else if (hash.startsWith("#/movie/")) {
    updateActiveNav("movies");
    const id = Number(hash.slice("#/movie/".length));
    await renderMovieDetail(id);
  } else if (hash.startsWith("#/series/")) {
    updateActiveNav("series");
    const name = decodeURIComponent(hash.slice("#/series/".length));
    await renderSeriesDetail(name);
  } else {
    updateActiveNav("home");
    renderHome();
  }
}

el.searchToggleBtn.addEventListener("click", () => {
  el.searchBar.hidden = !el.searchBar.hidden;
  if (!el.searchBar.hidden) el.searchInput.focus();
});

el.searchInput.addEventListener("input", () => {
  el.searchClearBtn.hidden = !el.searchInput.value;
});

el.searchClearBtn.addEventListener("click", () => {
  el.searchInput.value = "";
  el.searchClearBtn.hidden = true;
  el.searchInput.focus();
});

el.searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = el.searchInput.value.trim();
  if (!q) return;
  el.searchBar.hidden = true;
  location.hash = `#/search?q=${encodeURIComponent(q)}`;
});

el.scrapeQuickBtn.addEventListener("click", () => runScrape(INITIAL_SCRAPE_PAGES));
window.addEventListener("hashchange", renderRoute);

async function bootstrap() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
  await refreshMemoryState();
  await renderRoute();
}

bootstrap();
