/* ==========================================================================
   発祥の地・歴史事件マップ（Rekishi & Hassho Atlas）— 来客数カウンターモジュール
   --------------------------------------------------------------------------
   3層耐障害リアルタイム共有カウンター：
     1. Primary  : Abacus (https://abacus.jasoncameron.dev)
     2. Fallback : CountAPI (https://countapi.mileshilliard.com)
     3. Offline  : localStorage キャッシュ／ローカル計測フォールバック

   特徴：
   - 累計来客数・本日の来客数（JST）・あなたの訪問回数（このブラウザ）を表示
   - 同一ブラウザセッション＆同日(JST)内のリロード重複加算を sessionStorage で防止
   - ローカル環境（localhost / 127.0.0.1 / file:）では /get のみ参照し本番値を水増ししない
   ========================================================================== */
(function (global) {
  "use strict";

  const CONFIG = {
    abacusBase: "https://abacus.jasoncameron.dev",
    abacusNamespace: "pg-darksan.github.io",
    abacusTotalKey: "japan-history-map-total-v1",
    abacusDailyPrefix: "japan-history-map-day-",
    countApiBase: "https://countapi.mileshilliard.com/api/v1",
    countApiTotalKey: "pg_darksan_japan_history_map_total_v1",
    countApiDailyPrefix: "pg_darksan_japan_history_map_day_",
    sessionKey: "history_map_visit_counted_jst_v1",
    personalKey: "history_map_personal_visits_v1",
    cacheTotalKey: "history_map_cache_total_v1",
    cacheDailyKey: "history_map_cache_daily_v1",
    timeoutMs: 6000
  };

  function getJstDateKey() {
    try {
      const now = new Date();
      const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
      const y = jst.getUTCFullYear();
      const m = String(jst.getUTCMonth() + 1).padStart(2, "0");
      const d = String(jst.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    } catch (_) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function safeGet(store, key) {
    try {
      return store.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function safeSet(store, key, value) {
    try {
      store.setItem(key, value);
    } catch (_) {
      // Ignore storage restrictions
    }
  }

  function fetchJsonWithTimeout(url, timeoutMs) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    return fetch(url, {
      method: "GET",
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      signal: controller ? controller.signal : undefined
    })
      .then((res) => {
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        return res.json();
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  }

  async function queryAbacus(key, shouldIncrement, isLocal) {
    const action = shouldIncrement ? "hit" : "get";
    const url = `${CONFIG.abacusBase}/${action}/${encodeURIComponent(CONFIG.abacusNamespace)}/${encodeURIComponent(key)}`;

    try {
      const data = await fetchJsonWithTimeout(url, CONFIG.timeoutMs);
      const raw = data && (data.value !== undefined ? data.value : data.count);
      const val = Number(raw);
      if (Number.isFinite(val) && val >= 0) return Math.floor(val);
      throw new Error("Invalid Abacus payload");
    } catch (err) {
      if (err && err.status === 404 && action === "get") {
        if (isLocal) return 0;
        return queryAbacus(key, true, false);
      }
      throw err;
    }
  }

  async function queryCountApi(key, shouldIncrement, isLocal) {
    const action = shouldIncrement ? "hit" : "get";
    const url = `${CONFIG.countApiBase}/${action}/${encodeURIComponent(key)}`;

    try {
      const data = await fetchJsonWithTimeout(url, CONFIG.timeoutMs);
      const raw = data && (data.value !== undefined ? data.value : data.count);
      const val = Number(raw);
      if (Number.isFinite(val) && val >= 0) return Math.floor(val);
      throw new Error("Invalid CountAPI payload");
    } catch (err) {
      if (err && err.status === 404 && action === "get") {
        if (isLocal) return 0;
        return queryCountApi(key, true, false);
      }
      throw err;
    }
  }

  function animateValue(el, target, padDigits) {
    if (!el || !Number.isFinite(target)) return;
    const finalVal = Math.max(0, Math.floor(target));

    const format = (n) => {
      const v = Math.max(0, Math.round(n));
      if (padDigits && v < Math.pow(10, padDigits - 1)) {
        return String(v).padStart(padDigits, "0");
      }
      return v.toLocaleString("ja-JP");
    };

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduceMotion || finalVal <= 1) {
      el.textContent = format(finalVal);
      return;
    }

    const duration = 680;
    const startTime = performance.now();

    function tick(now) {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = format(finalVal * eased);
      if (progress < 1) {
        requestAnimationFrame(tick);
      } else {
        el.textContent = format(finalVal);
      }
    }

    requestAnimationFrame(tick);
  }

  async function initVisitorCounter() {
    const headerTotalEl = document.getElementById("header-visitor-count");
    const headerDotEl = document.getElementById("header-vc-dot");
    const footerTotalEl = document.getElementById("footer-visitor-total");
    const footerTodayEl = document.getElementById("footer-visitor-today");
    const footerPersonalEl = document.getElementById("footer-visitor-personal");
    const statusDotEl = document.getElementById("vc-status-dot");
    const statusTextEl = document.getElementById("vc-status-text");

    const jstDay = getJstDateKey();
    const jstCompact = jstDay.replace(/-/g, "");
    const alreadyCountedSession = safeGet(window.sessionStorage, CONFIG.sessionKey) === jstDay;

    // 1. Personal browser visit count
    let personalVisits = parseInt(safeGet(window.localStorage, CONFIG.personalKey) || "0", 10);
    if (!Number.isFinite(personalVisits) || personalVisits < 0) personalVisits = 0;
    if (!alreadyCountedSession || personalVisits === 0) {
      personalVisits += 1;
      safeSet(window.localStorage, CONFIG.personalKey, String(personalVisits));
    }
    if (footerPersonalEl) {
      footerPersonalEl.textContent = `${personalVisits.toLocaleString("ja-JP")} 回目`;
    }

    const isLocalHost =
      !/^https?:$/.test(window.location.protocol) ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "::1";

    const cachedTotal = parseInt(safeGet(window.localStorage, CONFIG.cacheTotalKey) || "0", 10);
    let cachedToday = 1;
    try {
      const parsed = JSON.parse(safeGet(window.localStorage, CONFIG.cacheDailyKey) || "null");
      if (parsed && parsed.day === jstDay && Number.isFinite(parsed.val)) {
        cachedToday = parsed.val;
      }
    } catch (_) {}

    function render(totalVal, todayVal, isLive, noteText) {
      const safeTotal = Math.max(isLocalHost ? 0 : 1, Math.floor(totalVal));
      const safeToday = Math.max(isLocalHost ? 0 : 1, Math.floor(todayVal));

      if (headerTotalEl) animateValue(headerTotalEl, safeTotal, 5);
      if (footerTotalEl) animateValue(footerTotalEl, safeTotal, 6);
      if (footerTodayEl) animateValue(footerTodayEl, safeToday, 0);

      if (headerDotEl) {
        headerDotEl.classList.toggle("is-live", isLive);
        headerDotEl.classList.toggle("is-fallback", !isLive);
      }
      if (statusDotEl) {
        statusDotEl.classList.toggle("is-live", isLive);
        statusDotEl.classList.toggle("is-fallback", !isLive);
      }
      if (statusTextEl) {
        statusTextEl.textContent = noteText;
      }
    }

    function applyFallback() {
      const fallbackTotal = Math.max(cachedTotal || 0, personalVisits, 1);
      const fallbackToday = Math.max(cachedToday || 1, 1);
      render(
        fallbackTotal,
        fallbackToday,
        false,
        isLocalHost ? "ローカル計測モード（公開後に全体集計）" : "オフライン／キャッシュ表示"
      );
    }

    if (typeof window.fetch !== "function" || !/^https?:$/.test(window.location.protocol)) {
      applyFallback();
      return;
    }

    const shouldIncrement = !isLocalHost && !alreadyCountedSession;
    const abacusDailyKey = `${CONFIG.abacusDailyPrefix}${jstDay}`;
    const countApiDailyKey = `${CONFIG.countApiDailyPrefix}${jstCompact}`;

    let totalCount = null;
    let todayCount = null;
    let isLive = false;

    try {
      const [tVal, dVal] = await Promise.all([
        queryAbacus(CONFIG.abacusTotalKey, shouldIncrement, isLocalHost),
        queryAbacus(abacusDailyKey, shouldIncrement, isLocalHost)
      ]);
      totalCount = tVal;
      todayCount = dVal;
      isLive = true;
    } catch (_) {
      try {
        const [tVal, dVal] = await Promise.all([
          queryCountApi(CONFIG.countApiTotalKey, shouldIncrement, isLocalHost),
          queryCountApi(countApiDailyKey, shouldIncrement, isLocalHost)
        ]);
        totalCount = tVal;
        todayCount = dVal;
        isLive = true;
      } catch (_) {
        applyFallback();
        return;
      }
    }

    if (shouldIncrement) {
      safeSet(window.sessionStorage, CONFIG.sessionKey, jstDay);
    }

    const displayTotal = Math.max(isLocalHost ? 0 : 1, totalCount);
    const displayToday = Math.max(isLocalHost ? 0 : 1, todayCount);
    safeSet(window.localStorage, CONFIG.cacheTotalKey, String(displayTotal));
    safeSet(window.localStorage, CONFIG.cacheDailyKey, JSON.stringify({ day: jstDay, val: displayToday }));

    render(
      displayTotal,
      displayToday,
      isLive,
      isLocalHost ? "全体集計参照中（ローカル非加算）" : "全訪問者リアルタイム共有集計"
    );
  }

  global.initHistoryVisitorCounter = initVisitorCounter;
})(window);
