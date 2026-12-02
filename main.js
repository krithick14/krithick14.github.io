/* Krithick Kalyan T — portfolio interactions
   Vanilla JS, no dependencies. Progressive enhancement: the page is
   fully readable without this file. */

(function () {
  "use strict";

  const $ = (selector, context = document) => context.querySelector(selector);
  const $$ = (selector, context = document) => Array.from(context.querySelectorAll(selector));

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  let header;
  let progressBar;

  /* --- header state, reading progress and scrollspy ---------------------- */

  const navLinks = $$('.nav-desktop a[href^="#"], .nav-mobile a[href^="#"]');
  const sections = $$("main section[id]");
  let ticking = false;

  function setActiveSection(id) {
    navLinks.forEach((link) => {
      if (link.getAttribute("href") === "#" + id) {
        link.setAttribute("aria-current", "true");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  function updateScrollState() {
    const y = window.scrollY;

    if (header) {
      header.classList.toggle("is-scrolled", y > 8);
    }

    if (progressBar) {
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = scrollable > 0 ? Math.min(y / scrollable, 1) : 0;
      progressBar.style.transform = "scaleX(" + ratio + ")";
    }

    if (sections.length) {
      const marker = y + 96;
      let current = "";

      for (const section of sections) {
        if (section.offsetTop <= marker) {
          current = section.id;
        }
      }

      const atBottom =
        window.innerHeight + y >= document.documentElement.scrollHeight - 4;

      if (atBottom) {
        current = sections[sections.length - 1].id;
      }

      if (current) {
        setActiveSection(current);
      }
    }
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(() => {
      updateScrollState();
      ticking = false;
    });
  }

  /* --- mobile navigation ------------------------------------------------- */

  function setupMobileNav() {
    const toggle = $(".nav-toggle");
    const panel = $("#mobile-nav");
    if (!toggle || !panel) return;

    let lastFocused = null;
    const desktopQuery = window.matchMedia("(min-width: 981px)");

    const isOpen = () => panel.classList.contains("is-open");

    function focusables() {
      return $$("a[href]", panel);
    }

    function openMenu() {
      lastFocused = document.activeElement;
      panel.classList.add("is-open");
      panel.removeAttribute("inert");
      panel.setAttribute("aria-hidden", "false");
      toggle.setAttribute("aria-expanded", "true");
      toggle.setAttribute("aria-label", "Close menu");
      document.body.classList.add("menu-open");
      const first = focusables()[0];
      if (first) first.focus({ preventScroll: true });
    }

    function closeMenu(restoreFocus = true) {
      panel.classList.remove("is-open");
      panel.setAttribute("inert", "");
      panel.setAttribute("aria-hidden", "true");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", "Open menu");
      document.body.classList.remove("menu-open");
      if (restoreFocus) {
        const target =
          lastFocused && lastFocused !== document.body && lastFocused.isConnected
            ? lastFocused
            : toggle;
        target.focus({ preventScroll: true });
      }
    }

    toggle.addEventListener("click", () => {
      if (isOpen()) {
        closeMenu();
      } else {
        openMenu();
      }
    });

    panel.addEventListener("click", (event) => {
      if (event.target.closest("a")) {
        closeMenu(false);
      }
    });

    document.addEventListener("keydown", (event) => {
      if (!isOpen()) return;

      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu();
        return;
      }

      if (event.key !== "Tab") return;

      const items = focusables();
      if (!items.length) return;

      const first = items[0];
      const last = items[items.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    const handleDesktop = (event) => {
      if (event.matches && isOpen()) closeMenu(false);
    };

    if (typeof desktopQuery.addEventListener === "function") {
      desktopQuery.addEventListener("change", handleDesktop);
    } else if (typeof desktopQuery.addListener === "function") {
      desktopQuery.addListener(handleDesktop);
    }
  }

  /* --- reveal on scroll -------------------------------------------------- */

  function finalValue(el) {
    el.textContent = el.dataset.count + (el.dataset.suffix || "");
  }

  function runCounter(el) {
    if (el.dataset.counted === "true") return;
    el.dataset.counted = "true";

    const target = Number(el.dataset.count);
    if (!Number.isFinite(target) || reduceMotion.matches) {
      finalValue(el);
      return;
    }

    const suffix = el.dataset.suffix || "";
    const duration = 1100;
    const start = window.performance.now();
    const easeOut = (t) => 1 - Math.pow(1 - t, 3);

    function tick(now) {
      const progress = Math.min((now - start) / duration, 1);
      el.textContent = Math.round(target * easeOut(progress)) + suffix;
      if (progress < 1) {
        window.requestAnimationFrame(tick);
      } else {
        finalValue(el);
      }
    }

    window.requestAnimationFrame(tick);
  }

  function setupReveal() {
    const revealElements = $$(".reveal");
    const counters = $$("[data-count]");

    if (!revealElements.length) {
      counters.forEach(runCounter);
      return;
    }

    if (!("IntersectionObserver" in window) || reduceMotion.matches) {
      counters.forEach(runCounter);
      return;
    }

    revealElements.forEach((el) => el.classList.add("reveal-pending"));

    const observer = new IntersectionObserver(
      (entries, obs) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-visible");
          $$("[data-count]", entry.target).forEach(runCounter);
          obs.unobserve(entry.target);
        });
      },
      { threshold: 0.15, rootMargin: "0px 0px -50px 0px" }
    );

    revealElements.forEach((el) => observer.observe(el));
  }

  /* --- init -------------------------------------------------------------- */

  function init() {
    header = $(".site-header");
    progressBar = $("#progress-bar");

    updateScrollState();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });

    setupMobileNav();
    setupReveal();

    if (typeof reduceMotion.addEventListener === "function") {
      reduceMotion.addEventListener("change", () => {
        $$(".reveal-pending:not(.is-visible)").forEach((el) => {
          el.classList.add("is-visible");
          finalValue(el);
        });
      });
    }
  }

  try {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
      init();
    }
  } catch (error) {
    // Never let a script failure hide the content.
    document.documentElement.classList.remove("js");
    $$(".reveal-pending").forEach((el) => el.classList.remove("reveal-pending"));
    console.error("Portfolio init failed:", error);
  }
})();
