// Progressive Web App glue for Mushaf Hifz: registers the service worker (offline shell +
// installability) and drives the "install as app" affordance.
//
// Kept out of app.js deliberately - app.js is the reader; this is browser/platform plumbing with
// its own lifecycle (beforeinstallprompt / appinstalled / display-mode), and nothing here is
// allowed to be able to break reading. If the SW or the prompt is unavailable the reader simply
// behaves as it did before.
//
// Registration uses sw.js?v=<app-version>, where the version comes from the same meta tag that
// build/make-www.* stamps into index.html. Each deploy therefore registers a DIFFERENT script
// URL, which is what makes the browser pick up the new worker (and sw.js derives its cache name
// from that same version, so old caches get dropped on activate).
(function () {
  "use strict";

  var DISMISS_KEY = "mushafHifzInstallDismissed";

  function appVersion() {
    var meta = document.querySelector('meta[name="app-version"]');
    return meta && meta.content ? meta.content : "";
  }

  // True when the page is already running as an installed app (any display mode other than a
  // normal browser tab). navigator.standalone is the iOS-only legacy flag for the same thing.
  function isStandalone() {
    if (window.navigator.standalone === true) return true;
    if (!window.matchMedia) return false;
    return ["standalone", "fullscreen", "minimal-ui"].some(function (mode) {
      return window.matchMedia("(display-mode: " + mode + ")").matches;
    });
  }

  // iOS/iPadOS never fires beforeinstallprompt — installing is a manual Share-sheet action.
  // iPadOS 13+ reports itself as a Mac, hence the touch-points check.
  function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function isDismissed() {
    try { return localStorage.getItem(DISMISS_KEY) === "1"; } catch (e) { return false; }
  }

  function dismiss() {
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch (e) { /* private mode etc. */ }
  }

  // ---------------- service worker ----------------
  // Skipped on file:// (no secure context, and sw.js cannot be served) — the app is documented
  // as needing a static server anyway, but this keeps the console clean if someone tries.
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol !== "http:" && location.protocol !== "https:") return;
    var v = appVersion();
    var url = "sw.js" + (v ? "?v=" + encodeURIComponent(v) : "");
    window.addEventListener("load", function () {
      navigator.serviceWorker.register(url).catch(function (err) {
        // Not fatal: the app works exactly as before, it just won't open offline or offer
        // installation. Common causes are an insecure origin or a blocked third-party context.
        console.warn("Service worker registration failed:", err);
      });
    });
  }

  // ---------------- install prompt ----------------
  // The early listener in index.html's <head> has already called preventDefault() and stashed
  // the event (it can fire before this file runs, since it only needs the manifest + an active
  // worker). Anything captured there is picked up on boot; anything that fires later arrives via
  // the custom "pwainstallavailable" event that same snippet dispatches.
  function takePrompt() {
    var e = window.__pwaInstallPrompt;
    window.__pwaInstallPrompt = null;
    return e || null;
  }

  var deferredPrompt = takePrompt();
  var bannerEl = null;
  var settingsBtn = null;
  var settingsStatus = null;

  function setStatus(text) {
    if (settingsStatus) settingsStatus.textContent = text;
  }

  function syncSettingsUI() {
    if (!settingsBtn) return;
    if (isStandalone()) {
      settingsBtn.hidden = true;
      setStatus("Sudah terpasang sebagai aplikasi ✓");
      return;
    }
    settingsBtn.hidden = !deferredPrompt;
    if (deferredPrompt) {
      setStatus("Pasang Mushaf Hifz sebagai aplikasi.");
    } else if (isIOS()) {
      setStatus("iPhone/iPad: tombol Bagikan → \u201CTambahkan ke Layar Utama\u201D.");
    } else {
      setStatus("Belum tersedia dari browser ini — coba menu browser \u2192 \u201CInstall app\u201D.");
    }
  }

  function runInstall() {
    if (!deferredPrompt) {
      syncSettingsUI();
      return Promise.resolve();
    }
    var prompt = deferredPrompt;
    deferredPrompt = null; // a captured prompt can only be used once
    return prompt.prompt().then(function () {
      return prompt.userChoice;
    }).then(function (choice) {
      if (choice && choice.outcome === "accepted") {
        closeBanner();
        setStatus("Memasang aplikasi…");
      } else {
        // Declining the OS dialog is not the same as "never show me this again" - keep the
        // affordance in Settings so it is still reachable later.
        setStatus("Pemasangan dibatalkan. Bisa dicoba lagi kapan saja.");
        syncSettingsUI();
      }
    }).catch(function () {
      syncSettingsUI();
    });
  }

  // ---------------- banner ----------------
  function buildBanner() {
    var el = document.createElement("div");
    el.className = "pwa-banner";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Pasang aplikasi");
    el.innerHTML =
      '<img class="pwa-banner-icon" src="icons/icon-192.png" alt="" width="42" height="42">' +
      '<div class="pwa-banner-text">' +
      '<div class="pwa-banner-title">Pasang Mushaf Hifz</div>' +
      '<div class="pwa-banner-sub">' + (isIOS()
        ? 'Ketuk tombol Bagikan, lalu pilih "Tambahkan ke Layar Utama".'
        : "Buka sebagai aplikasi sendiri, langsung dari layar utama.") +
      '</div></div>' +
      '<div class="pwa-banner-actions">' +
      '<button type="button" class="pwa-btn ghost" data-pwa="later">Nanti</button>' +
      (isIOS() ? "" : '<button type="button" class="pwa-btn" data-pwa="install">Pasang</button>') +
      '</div>';
    el.querySelector('[data-pwa="later"]').addEventListener("click", function () {
      dismiss();
      closeBanner();
    });
    var installBtn = el.querySelector('[data-pwa="install"]');
    if (installBtn) installBtn.addEventListener("click", function () { runInstall(); });
    return el;
  }

  function showBanner() {
    if (isStandalone() || isDismissed()) return;
    if (!bannerEl) {
      bannerEl = buildBanner();
      document.body.appendChild(bannerEl);
    }
    // next frame, so the transition runs instead of the element appearing already-slid-in
    requestAnimationFrame(function () { bannerEl.classList.add("open"); });
  }

  function closeBanner() {
    if (bannerEl) bannerEl.classList.remove("open");
  }

  // ---------------- boot ----------------
  function boot() {
    settingsBtn = document.getElementById("pwaInstall");
    settingsStatus = document.getElementById("pwaStatus");
    if (settingsBtn) settingsBtn.addEventListener("click", function () { runInstall(); });

    registerServiceWorker();
    syncSettingsUI();

    // The banner is for the "landed on the page and the browser says this is installable" case,
    // which on iOS never happens — there the Settings row carries the instructions instead of a
    // pop-up nobody can act on.
    if (!isStandalone() && !isIOS() && deferredPrompt) showBanner();

    window.addEventListener("pwainstallavailable", function () {
      deferredPrompt = takePrompt();
      syncSettingsUI();
      showBanner();
    });

    window.addEventListener("appinstalled", function () {
      deferredPrompt = null;
      window.__pwaInstallPrompt = null;
      dismiss();
      closeBanner();
      setStatus("Sudah terpasang sebagai aplikasi ✓");
      if (settingsBtn) settingsBtn.hidden = true;
    });

    // Catches the user uninstalling / returning to a tab, and display-mode changing while open.
    if (window.matchMedia) {
      var mq = window.matchMedia("(display-mode: standalone)");
      var onChange = function () { syncSettingsUI(); if (isStandalone()) closeBanner(); };
      if (mq.addEventListener) mq.addEventListener("change", onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
