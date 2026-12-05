/* ==========================================================================
   発祥の地・歴史事件マップ（Rekishi & Hassho Atlas）— メインアプリケーション
   ========================================================================== */
(function (global) {
  "use strict";

  const DATA = global.HISTORY_ATLAS_DATA;
  const WIKI = global.NEARBY_WIKI;

  const STORAGE_KEYS = {
    stamps: "japan_history_map_stamps_v1",
    theme: "japan_history_map_theme_v1"
  };

  /* ------------------------------------------------------------------------
     State
     ------------------------------------------------------------------------ */
  const state = {
    type: "all",           // all | event | origin
    category: "all",       // all | incident | bakumatsu | food | infra | culture | sports | industry
    era: "all",            // all | ancient | sengoku | edo | bakumatsu | meiji | modern
    query: "",
    sort: "featured",      // featured | nearest | oldest | newest
    refPoint: null,        // { lat, lng, label, isGps }
    radiusKm: null,        // null (all distances) | 2 | 5 | 15 | 50
    pinMode: false,
    wikiSpots: [],
    selectedSpotId: null,
    activeCourseId: null,
    timelineEra: "bakumatsu",
    tileMode: "gsi-pale",  // gsi-pale | osm | gsi-photo
    stamps: new Set()
  };

  /* ------------------------------------------------------------------------
     Map & Layer Handles
     ------------------------------------------------------------------------ */
  let map = null;
  let tileLayer = null;
  let clusterGroup = null;
  let markerById = new Map();
  let refMarker = null;
  let refCircle = null;
  let courseLayer = null;
  let toastTimer = null;

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDistance(km) {
    if (km == null || !Number.isFinite(km)) return "";
    if (km < 1) return `${Math.round(km * 1000)}m`;
    if (km < 10) return `${km.toFixed(1)}km`;
    return `${Math.round(km).toLocaleString("ja-JP")}km`;
  }

  function formatTravelHint(km) {
    if (km == null || !Number.isFinite(km)) return "";
    if (km <= 3.5) {
      const mins = Math.max(1, Math.round((km / 4.5) * 60));
      return `徒歩約 ${mins} 分`;
    }
    if (km <= 30) {
      const mins = Math.max(5, Math.round((km / 28) * 60));
      return `電車・車 約 ${mins} 分`;
    }
    return `直線距離 ${formatDistance(km)}`;
  }

  function formatYearShort(spot) {
    if (spot.year < 0) return `紀元前${Math.abs(spot.year)}年頃`;
    return `${spot.year}年`;
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("is-visible");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("is-visible");
    }, 3200);
  }

  function getAllSpots() {
    return state.wikiSpots.length > 0
      ? DATA.SPOTS.concat(state.wikiSpots)
      : DATA.SPOTS;
  }

  function getSpotById(id) {
    return getAllSpots().find((s) => s.id === id) || null;
  }

  /* ------------------------------------------------------------------------
     Persistence (Stamps & Theme)
     ------------------------------------------------------------------------ */
  function loadStamps() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEYS.stamps);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        state.stamps = new Set(arr.filter((v) => typeof v === "string"));
      }
    } catch (_) {}
  }

  function saveStamps() {
    try {
      window.localStorage.setItem(
        STORAGE_KEYS.stamps,
        JSON.stringify(Array.from(state.stamps))
      );
    } catch (_) {}
  }

  function applyTheme(theme) {
    const t = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", t);
    const sun = document.getElementById("theme-icon-sun");
    const moon = document.getElementById("theme-icon-moon");
    if (sun) sun.hidden = t === "dark";
    if (moon) moon.hidden = t === "light";
    try {
      window.localStorage.setItem(STORAGE_KEYS.theme, t);
    } catch (_) {}
  }

  function initTheme() {
    let saved = null;
    try {
      saved = window.localStorage.getItem(STORAGE_KEYS.theme);
    } catch (_) {}
    applyTheme(saved === "dark" ? "dark" : "light");
  }

  /* ------------------------------------------------------------------------
     Leaflet Map & Basemap Layers
     ------------------------------------------------------------------------ */
  const TILE_CONFIGS = {
    "gsi-pale": {
      label: "淡色地図",
      darkable: true,
      url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
      options: {
        maxZoom: 18,
        minZoom: 5,
        attribution: '&copy; <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>'
      }
    },
    "gsi-std": {
      label: "標準地図",
      darkable: true,
      url: "https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png",
      options: {
        maxZoom: 18,
        minZoom: 5,
        attribution: '&copy; <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>'
      }
    },
    carto: {
      label: "CARTO地図",
      darkable: true,
      url: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
      options: {
        maxZoom: 19,
        minZoom: 4,
        subdomains: "abcd",
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>'
      }
    },
    "gsi-photo": {
      label: "航空写真",
      darkable: false,
      url: "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg",
      options: {
        maxZoom: 18,
        minZoom: 5,
        attribution: '&copy; <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>'
      }
    }
  };

  function setTileLayer(mode) {
    if (!map || !TILE_CONFIGS[mode]) return;
    state.tileMode = mode;
    if (tileLayer) map.removeLayer(tileLayer);
    const cfg = TILE_CONFIGS[mode];
    const mapEl = document.getElementById("history-map");
    if (mapEl) mapEl.classList.toggle("map-tiles-darkable", !!cfg.darkable);

    let tileErrors = 0;
    const layer = L.tileLayer(cfg.url, cfg.options);
    if (mode === "gsi-pale") {
      layer.on("tileerror", () => {
        tileErrors += 1;
        if (tileErrors === 8 && state.tileMode === "gsi-pale") {
          setTileLayer("carto");
        }
      });
    }
    tileLayer = layer.addTo(map);

    const btn = document.getElementById("map-tile-toggle-btn");
    if (btn) {
      const nextMap = {
        "gsi-pale": "標準地図へ",
        "gsi-std": "航空写真へ",
        "gsi-photo": "CARTOへ",
        carto: "淡色地図へ"
      };
      btn.querySelector("span").textContent = `${cfg.label}（${nextMap[mode]}）`;
    }
  }

  function createSpotMarkerIcon(spot, isSelected) {
    const kindClass = spot.isWiki
      ? "is-wiki"
      : spot.type === "event"
        ? "is-event"
        : "is-origin";
    const symbol = spot.isWiki ? "W" : spot.type === "event" ? "史" : "発";
    const stampedClass = state.stamps.has(spot.id) ? " is-stamped" : "";
    const selectedClass = isSelected ? " is-selected" : "";

    return L.divIcon({
      className: "custom-pin",
      html: `<div class="pin-body ${kindClass}${stampedClass}${selectedClass}"><span>${symbol}</span></div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 32],
      popupAnchor: [0, -28]
    });
  }

  function initMap() {
    map = L.map("history-map", {
      center: [35.65, 137.45],
      zoom: 6,
      zoomControl: false,
      preferCanvas: true
    });

    L.control.zoom({ position: "bottomright" }).addTo(map);
    setTileLayer("gsi-pale");

    clusterGroup = L.markerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 46,
      spiderfyOnMaxZoom: true,
      disableClusteringAtZoom: 14
    });
    map.addLayer(clusterGroup);

    courseLayer = L.layerGroup().addTo(map);

    map.on("click", (ev) => {
      if (!state.pinMode) return;
      setPinMode(false);
      const { lat, lng } = ev.latlng;
      setReferencePoint(lat, lng, `指定地点 (${lat.toFixed(3)}, ${lng.toFixed(3)})`, false, 15);
      showToast("指定地点を中心に近い順へ並び替えました");
    });
  }

  /* ------------------------------------------------------------------------
     Filtering & Sorting
     ------------------------------------------------------------------------ */
  function getFilteredSpots() {
    const q = state.query.trim().toLowerCase();
    const all = getAllSpots();

    const enriched = all.map((spot) => {
      const distKm = state.refPoint
        ? haversineKm(state.refPoint.lat, state.refPoint.lng, spot.lat, spot.lng)
        : null;
      return { spot, distKm };
    });

    const filtered = enriched.filter(({ spot, distKm }) => {
      if (state.type !== "all" && spot.type !== state.type) return false;
      if (state.category !== "all" && !spot.isWiki && spot.category !== state.category) return false;
      if (state.era !== "all" && spot.era !== state.era) return false;
      if (state.refPoint && state.radiusKm != null && distKm != null && distKm > state.radiusKm) {
        return false;
      }
      if (q) {
        const hay = [
          spot.name,
          spot.pref,
          spot.city,
          spot.access,
          spot.summary,
          spot.story,
          spot.wareki,
          String(spot.year),
          (spot.tags || []).join(" ")
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (state.sort === "nearest" && state.refPoint) {
        return (a.distKm || 99999) - (b.distKm || 99999);
      }
      if (state.sort === "oldest") {
        return a.spot.year - b.spot.year;
      }
      if (state.sort === "newest") {
        return b.spot.year - a.spot.year;
      }
      // featured default
      if (b.spot.featured !== a.spot.featured) return b.spot.featured - a.spot.featured;
      return a.spot.year - b.spot.year;
    });

    return filtered;
  }

  /* ------------------------------------------------------------------------
     Reference Point & Nearby Mode
     ------------------------------------------------------------------------ */
  function setReferencePoint(lat, lng, label, isGps, defaultRadiusKm) {
    state.refPoint = { lat, lng, label, isGps: !!isGps };
    if (defaultRadiusKm !== undefined) {
      state.radiusKm = defaultRadiusKm;
    }
    state.sort = "nearest";
    const sortEl = document.getElementById("sort-select");
    if (sortEl) sortEl.value = "nearest";

    updateReferenceOverlay();
    updateNearbyBarUI();
    renderAll();

    // If radius filter yields 0 curated spots, gently widen to all (distance-sorted) so user always sees nearest spots!
    const visible = getFilteredSpots();
    if (visible.length === 0 && state.radiusKm != null) {
      state.radiusKm = null;
      updateReferenceOverlay();
      updateNearbyBarUI();
      renderAll();
      showToast(`指定範囲内に定番スポットが少ないため全国距離順で表示しました。「Wikipedia周辺史跡を検索」もお試しください。`);
    }

    const zoom = state.radiusKm ? (state.radiusKm <= 2 ? 14 : state.radiusKm <= 5 ? 13 : state.radiusKm <= 15 ? 11 : 9) : 11;
    map.flyTo([lat, lng], zoom, { duration: 0.85 });
  }

  function clearReferencePoint() {
    state.refPoint = null;
    state.radiusKm = null;
    if (state.sort === "nearest") {
      state.sort = "featured";
      const sortEl = document.getElementById("sort-select");
      if (sortEl) sortEl.value = "featured";
    }
    updateReferenceOverlay();
    updateNearbyBarUI();
    renderAll();
  }

  function updateReferenceOverlay() {
    if (!map) return;
    if (refMarker) {
      map.removeLayer(refMarker);
      refMarker = null;
    }
    if (refCircle) {
      map.removeLayer(refCircle);
      refCircle = null;
    }
    if (!state.refPoint) return;

    refMarker = L.marker([state.refPoint.lat, state.refPoint.lng], {
      icon: L.divIcon({
        className: "custom-pin",
        html: '<div class="ref-pin-dot"></div>',
        iconSize: [18, 18],
        iconAnchor: [9, 9]
      }),
      zIndexOffset: 900
    })
      .bindTooltip(`基準点：${escapeHtml(state.refPoint.label)}`, { direction: "top" })
      .addTo(map);

    if (state.radiusKm != null) {
      refCircle = L.circle([state.refPoint.lat, state.refPoint.lng], {
        radius: state.radiusKm * 1000,
        color: "#1f4e79",
        weight: 1.5,
        dashArray: "6 6",
        fillColor: "#1f4e79",
        fillOpacity: 0.08,
        interactive: false
      }).addTo(map);
    }
  }

  function updateNearbyBarUI() {
    const bar = document.getElementById("nearby-active-bar");
    const labelEl = document.getElementById("nearby-ref-label");
    if (!bar || !labelEl) return;

    if (!state.refPoint) {
      bar.hidden = true;
      return;
    }

    bar.hidden = false;
    labelEl.textContent = state.refPoint.label;

    document.querySelectorAll(".radius-pill").forEach((btn) => {
      const val = btn.dataset.radius === "all" ? null : Number(btn.dataset.radius);
      btn.classList.toggle("is-active", val === state.radiusKm);
    });
  }

  function setPinMode(active) {
    state.pinMode = !!active;
    const mapEl = document.getElementById("history-map");
    if (mapEl) mapEl.classList.toggle("is-pin-mode", state.pinMode);
    document.querySelectorAll(".pin-mode-btn").forEach((btn) => {
      btn.classList.toggle("is-active", state.pinMode);
    });
    if (state.pinMode) {
      showToast("地図上の好きな場所をクリックすると、その近場から探せます");
    }
  }

  function locateMe() {
    if (!navigator.geolocation) {
      showToast("お使いのブラウザは現在地取得に対応していません。地名検索をご利用ください。");
      return;
    }
    showToast("現在地を取得しています…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        setReferencePoint(latitude, longitude, "現在地（GPS）", true, 15);
        showToast("現在地を取得しました！近い順に歴史スポットを表示しています");
      },
      (err) => {
        if (err && err.code === 1) {
          showToast("位置情報の許可がオフです。上の地名・駅名検索や地図クリックをご利用ください。");
        } else {
          showToast("現在地を取得できませんでした。地名検索やエリアボタンをご利用ください。");
        }
      },
      { enableHighAccuracy: false, timeout: 9000, maximumAge: 120000 }
    );
  }

  async function runWikipediaNearbyScan() {
    if (!WIKI || !map) return;
    const btn = document.getElementById("wiki-radar-btn");
    const mapBtn = document.getElementById("map-wiki-radar-btn");
    const center = state.refPoint || map.getCenter();
    const radiusMeters = state.radiusKm ? Math.min(10000, state.radiusKm * 1000) : 5000;

    if (btn) {
      btn.classList.add("is-loading");
      btn.querySelector("span").textContent = "Wikipedia検索中…";
    }
    if (mapBtn) mapBtn.disabled = true;

    try {
      const discovered = await WIKI.fetchNearbyWikipediaHistory(
        center.lat,
        center.lng,
        radiusMeters,
        DATA.SPOTS
      );
      state.wikiSpots = discovered;

      if (!state.refPoint) {
        state.refPoint = {
          lat: center.lat,
          lng: center.lng,
          label: "現在の地図中心",
          isGps: false
        };
        state.sort = "nearest";
        const sortEl = document.getElementById("sort-select");
        if (sortEl) sortEl.value = "nearest";
        updateReferenceOverlay();
        updateNearbyBarUI();
      }

      renderAll();

      if (discovered.length > 0) {
        showToast(`周辺から Wikipedia 史跡・発祥スポットを ${discovered.length} 件追加しました！`);
      } else {
        showToast("この周辺では新規の Wikipedia 史跡記事が見つかりませんでした（定番スポットは表示中）。");
      }
    } catch (_) {
      showToast("Wikipedia 周辺検索に接続できませんでした。ネットワーク状況をご確認ください。");
    } finally {
      if (btn) {
        btn.classList.remove("is-loading");
        btn.querySelector("span").textContent =
          state.wikiSpots.length > 0
            ? `Wikipedia周辺再検索（+${state.wikiSpots.length}件）`
            : "この周辺のWikipedia史跡も探す";
      }
      if (mapBtn) mapBtn.disabled = false;
    }
  }

  /* ------------------------------------------------------------------------
     Render: Map Markers + Sidebar List + Counters
     ------------------------------------------------------------------------ */
  function renderAll() {
    const items = getFilteredSpots();
    renderHeaderCounts(items);
    renderMapMarkers(items);
    renderSpotList(items);
    updateResetLink();
  }

  function renderHeaderCounts(items) {
    const allCount = getAllSpots().length;
    const visEl = document.getElementById("header-visible-count");
    const totEl = document.getElementById("header-total-count");
    const listVisEl = document.getElementById("list-visible-count");
    const listEventEl = document.getElementById("list-event-count");
    const listOriginEl = document.getElementById("list-origin-count");
    const tabListBadge = document.getElementById("mobile-list-count");

    const eventCount = items.filter((x) => x.spot.type === "event").length;
    const originCount = items.filter((x) => x.spot.type === "origin").length;

    if (visEl) visEl.textContent = String(items.length);
    if (totEl) totEl.textContent = String(allCount);
    if (listVisEl) listVisEl.textContent = String(items.length);
    if (listEventEl) listEventEl.textContent = String(eventCount);
    if (listOriginEl) listOriginEl.textContent = String(originCount);
    if (tabListBadge) tabListBadge.textContent = String(items.length);
  }

  function renderMapMarkers(items) {
    if (!clusterGroup) return;
    clusterGroup.clearLayers();
    markerById.clear();

    const markers = items.map(({ spot, distKm }) => {
      const isSelected = spot.id === state.selectedSpotId;
      const m = L.marker([spot.lat, spot.lng], {
        icon: createSpotMarkerIcon(spot, isSelected),
        zIndexOffset: isSelected ? 700 : spot.isWiki ? 50 : 100
      });

      const distText = distKm != null ? `（${formatDistance(distKm)}）` : "";
      m.bindTooltip(
        `<strong>${escapeHtml(spot.name)}</strong><br/>${escapeHtml(spot.wareki)}${escapeHtml(distText)}`,
        { direction: "top", offset: [0, -24] }
      );

      m.on("click", () => {
        selectSpot(spot.id, { fly: false });
      });

      markerById.set(spot.id, m);
      return m;
    });

    clusterGroup.addLayers(markers);
  }

  function renderSpotList(items) {
    const listEl = document.getElementById("spot-list");
    if (!listEl) return;

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <p>条件に一致するスポットが見つかりませんでした。</p>
          <button type="button" class="btn btn-sm" id="empty-reset-btn">絞り込み条件をリセット</button>
          <button type="button" class="btn btn-sm btn-tokiwa" id="empty-wiki-btn">周辺のWikipedia史跡を検索する</button>
        </div>
      `;
      const resetBtn = document.getElementById("empty-reset-btn");
      if (resetBtn) resetBtn.addEventListener("click", resetFilters);
      const wikiBtn = document.getElementById("empty-wiki-btn");
      if (wikiBtn) wikiBtn.addEventListener("click", runWikipediaNearbyScan);
      return;
    }

    const html = items
      .map(({ spot, distKm }) => {
        const isSelected = spot.id === state.selectedSpotId;
        const isStamped = state.stamps.has(spot.id);
        const kind = spot.isWiki ? "wiki" : spot.type;
        const badgeClass = spot.isWiki
          ? "badge-wiki"
          : spot.type === "event"
            ? "badge-event"
            : "badge-origin";
        const badgeText = spot.isWiki
          ? spot.wikiBadge
          : spot.type === "event"
            ? "歴史的事件"
            : "発祥の地";
        const catLabel = DATA.CATEGORIES[spot.category]
          ? DATA.CATEGORIES[spot.category].short
          : "";

        return `
          <button
            type="button"
            class="spot-card${isSelected ? " is-selected" : ""}"
            data-spot-id="${escapeHtml(spot.id)}"
            data-kind="${kind}"
            role="listitem"
          >
            <div class="spot-card-top">
              <span class="badge ${badgeClass}">${escapeHtml(badgeText)}</span>
              <span class="badge-year">${escapeHtml(formatYearShort(spot))}・${escapeHtml(spot.wareki)}</span>
              ${isStamped ? '<span class="badge-stamped">済</span>' : ""}
              ${distKm != null ? `<span class="badge-dist">${escapeHtml(formatDistance(distKm))}</span>` : ""}
            </div>
            <h3 class="spot-card-title">${escapeHtml(spot.name)}</h3>
            <div class="spot-card-loc">
              <span>${escapeHtml(spot.pref)} ${escapeHtml(spot.city)}</span>
              ${catLabel && !spot.isWiki ? `<span>· ${escapeHtml(catLabel)}</span>` : ""}
            </div>
            <p class="spot-card-summary">${escapeHtml(spot.summary)}</p>
          </button>
        `;
      })
      .join("");

    listEl.innerHTML = html;
  }

  function updateResetLink() {
    const btn = document.getElementById("reset-filters-btn");
    if (!btn) return;
    const isDirty =
      state.type !== "all" ||
      state.category !== "all" ||
      state.era !== "all" ||
      state.query.trim() !== "" ||
      state.radiusKm != null;
    btn.hidden = !isDirty;
  }

  function resetFilters() {
    state.type = "all";
    state.category = "all";
    state.era = "all";
    state.query = "";
    state.radiusKm = null;

    const searchInput = document.getElementById("spot-search-input");
    const clearBtn = document.getElementById("search-clear-btn");
    const eraSelect = document.getElementById("era-select");
    if (searchInput) searchInput.value = "";
    if (clearBtn) clearBtn.hidden = true;
    if (eraSelect) eraSelect.value = "all";

    document.querySelectorAll(".type-tab").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.type === "all");
    });
    document.querySelectorAll(".cat-chip").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.cat === "all");
    });

    updateReferenceOverlay();
    updateNearbyBarUI();
    renderAll();
  }

  /* ------------------------------------------------------------------------
     Detail Sheet (Slide-Over Panel)
     ------------------------------------------------------------------------ */
  function selectSpot(id, opts) {
    const spot = getSpotById(id);
    if (!spot) return;
    const options = opts || {};

    state.selectedSpotId = spot.id;
    renderAll();
    renderDetailSheet(spot);

    if (options.fly !== false && map) {
      const targetZoom = Math.max(map.getZoom(), 14);
      map.flyTo([spot.lat, spot.lng], targetZoom, { duration: 0.75 });
    }

    // On mobile, switch to map view so detail sheet overlays map smoothly
    if (window.innerWidth <= 860 && options.switchToMap !== false) {
      setMobileView("map");
    }

    // Update URL hash cleanly without jumping scroll
    try {
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, "", `#spot=${encodeURIComponent(spot.id)}`);
      }
    } catch (_) {}
  }

  function closeDetailSheet() {
    state.selectedSpotId = null;
    const sheet = document.getElementById("detail-sheet");
    if (sheet) sheet.classList.remove("is-open");
    renderAll();
  }

  function renderDetailSheet(spot) {
    const sheet = document.getElementById("detail-sheet");
    const contentEl = document.getElementById("detail-sheet-content");
    if (!sheet || !contentEl) return;

    const isStamped = state.stamps.has(spot.id);
    const badgeClass = spot.isWiki
      ? "badge-wiki"
      : spot.type === "event"
        ? "badge-event"
        : "badge-origin";
    const badgeText = spot.isWiki
      ? spot.wikiBadge
      : spot.type === "event"
        ? "歴史的事件・出来事"
        : "物事の発祥の地";
    const eraLabel = DATA.ERAS[spot.era] ? DATA.ERAS[spot.era].short : "";
    const catLabel = DATA.CATEGORIES[spot.category] ? DATA.CATEGORIES[spot.category].label : "";

    const distKm = state.refPoint
      ? haversineKm(state.refPoint.lat, state.refPoint.lng, spot.lat, spot.lng)
      : null;

    // Top 3 closest curated spots to this spot
    const nearbyOthers = DATA.SPOTS
      .filter((s) => s.id !== spot.id)
      .map((s) => ({
        s,
        km: haversineKm(spot.lat, spot.lng, s.lat, s.lng)
      }))
      .sort((a, b) => a.km - b.km)
      .slice(0, 3);

    const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${spot.lat},${spot.lng}`)}`;

    contentEl.innerHTML = `
      <div class="detail-header">
        <div>
          <div class="detail-header-meta">
            <span class="badge ${badgeClass}">${escapeHtml(badgeText)}</span>
            ${eraLabel ? `<span class="badge-year">${escapeHtml(eraLabel)}</span>` : ""}
            ${catLabel && !spot.isWiki ? `<span class="badge-year">· ${escapeHtml(catLabel)}</span>` : ""}
          </div>
          <h2 class="detail-title">${escapeHtml(spot.name)}</h2>
          <p class="detail-subtitle">${escapeHtml(spot.pref)} ${escapeHtml(spot.city)}</p>
        </div>
        <button type="button" class="btn-icon detail-close-btn" id="detail-close-btn" aria-label="詳細パネルを閉じる">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>

      <div class="detail-body">
        ${distKm != null ? `
          <div class="detail-distance-banner">
            <span>${escapeHtml(state.refPoint.label)}から <strong class="mono">${escapeHtml(formatDistance(distKm))}</strong></span>
            <span>${escapeHtml(formatTravelHint(distKm))}</span>
          </div>
        ` : ""}

        <div class="detail-info-grid">
          <div class="detail-info-cell">
            <span class="detail-info-label">発生・発祥時期</span>
            <span class="detail-info-val">${escapeHtml(spot.dateStr)}</span>
          </div>
          <div class="detail-info-cell">
            <span class="detail-info-label">アクセス目安</span>
            <span class="detail-info-val">${escapeHtml(spot.access)}</span>
          </div>
        </div>

        <div class="detail-block">
          <h3>${spot.type === "event" ? "ここで何が起きたのか" : "発祥のストーリー"}</h3>
          <p class="detail-story">${escapeHtml(spot.story)}</p>
        </div>

        <div class="detail-block">
          <h3>現地チェックポイント・見どころ</h3>
          <div class="detail-checkpoint">${escapeHtml(spot.checkpoint)}</div>
        </div>

        ${spot.tags && spot.tags.length > 0 ? `
          <div class="detail-block">
            <h3>関連キーワード</h3>
            <div class="detail-tags">
              ${spot.tags.map((t) => `<button type="button" class="detail-tag-btn" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`).join("")}
            </div>
          </div>
        ` : ""}

        <div class="detail-block">
          <h3>この現場から近い他のスポット</h3>
          <div class="detail-nearby-list">
            ${nearbyOthers.map(({ s, km }) => `
              <button type="button" class="detail-nearby-item" data-jump-spot="${escapeHtml(s.id)}">
                <span>
                  <span class="badge ${s.type === "event" ? "badge-event" : "badge-origin"}" style="margin-right: 5px;">${s.type === "event" ? "史" : "発"}</span>
                  ${escapeHtml(s.name)}
                </span>
                <span class="mono" style="color: var(--ai); font-weight: 700; flex-shrink: 0;">${escapeHtml(formatDistance(km))}</span>
              </button>
            `).join("")}
          </div>
        </div>
      </div>

      <div class="detail-actions">
        <button type="button" class="btn detail-stamp-btn${isStamped ? " is-stamped" : ""}" id="detail-stamp-btn">
          <span>${isStamped ? "✓ 訪問スタンプ押印済" : "訪問スタンプを押す"}</span>
        </button>
        <a href="${gmapsUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-ai">
          Google マップで行く ↗
        </a>
        <a href="${escapeHtml(spot.wiki)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">
          Wikipedia で詳しく ↗
        </a>
        <button type="button" class="btn btn-sm" id="detail-share-btn">
          共有リンクをコピー
        </button>
      </div>
    `;

    sheet.classList.add("is-open");

    // Wire events inside detail sheet
    const closeBtn = document.getElementById("detail-close-btn");
    if (closeBtn) closeBtn.addEventListener("click", closeDetailSheet);

    const stampBtn = document.getElementById("detail-stamp-btn");
    if (stampBtn) {
      stampBtn.addEventListener("click", () => toggleStamp(spot.id));
    }

    const shareBtn = document.getElementById("detail-share-btn");
    if (shareBtn) {
      shareBtn.addEventListener("click", () => {
        const url = `${window.location.origin}${window.location.pathname}#spot=${encodeURIComponent(spot.id)}`;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(
            () => showToast("スポットの共有URLをコピーしました"),
            () => showToast(url)
          );
        } else {
          showToast("URLバーのアドレスをコピーして共有できます");
        }
      });
    }

    contentEl.querySelectorAll("[data-jump-spot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectSpot(btn.dataset.jumpSpot, { fly: true });
      });
    });

    contentEl.querySelectorAll("[data-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tag = btn.dataset.tag;
        state.query = tag;
        const input = document.getElementById("spot-search-input");
        const clear = document.getElementById("search-clear-btn");
        if (input) input.value = tag;
        if (clear) clear.hidden = false;
        renderAll();
        showToast(`「${tag}」で絞り込みました`);
      });
    });
  }

  /* ------------------------------------------------------------------------
     Stampbook (訪問スタンプ帳)
     ------------------------------------------------------------------------ */
  function toggleStamp(spotId) {
    const spot = getSpotById(spotId);
    if (!spot) return;

    if (state.stamps.has(spotId)) {
      state.stamps.delete(spotId);
      showToast(`「${spot.name}」のスタンプを取り消しました`);
    } else {
      state.stamps.add(spotId);
      showToast(`「${spot.name}」に訪問スタンプを押印しました！`);
    }
    saveStamps();
    renderStampbook();
    renderAll();
    if (state.selectedSpotId === spotId) {
      renderDetailSheet(spot);
    }
  }

  function renderStampbook() {
    const totalCurated = DATA.SPOTS.length;
    const totalEvents = DATA.SPOTS.filter((s) => s.type === "event").length;
    const totalOrigins = DATA.SPOTS.filter((s) => s.type === "origin").length;

    const stampedSpots = DATA.SPOTS.filter((s) => state.stamps.has(s.id));
    const stampedEvents = stampedSpots.filter((s) => s.type === "event").length;
    const stampedOrigins = stampedSpots.filter((s) => s.type === "origin").length;
    const count = state.stamps.size;

    const headerCount = document.getElementById("header-visited-count");
    if (headerCount) headerCount.textContent = String(count);

    let rank = { seal: "初", title: "歴史見習い" };
    if (count >= 30) rank = { seal: "極", title: "日本史マスター" };
    else if (count >= 15) rank = { seal: "達", title: "幕末・文明開化通" };
    else if (count >= 5) rank = { seal: "歩", title: "街角の史家" };
    else if (count >= 1) rank = { seal: "旅", title: "歴史探訪ビギナー" };

    const rankSealEl = document.getElementById("stamp-rank-seal");
    const rankTitleEl = document.getElementById("stamp-rank-title");
    if (rankSealEl) rankSealEl.textContent = rank.seal;
    if (rankTitleEl) rankTitleEl.textContent = rank.title;

    const totalText = document.getElementById("stamp-total-text");
    const totalBar = document.getElementById("stamp-total-bar");
    const eventText = document.getElementById("stamp-event-text");
    const eventBar = document.getElementById("stamp-event-bar");
    const originText = document.getElementById("stamp-origin-text");
    const originBar = document.getElementById("stamp-origin-bar");

    if (totalText) totalText.textContent = `${stampedSpots.length} / ${totalCurated}`;
    if (totalBar) totalBar.style.width = `${Math.round((stampedSpots.length / totalCurated) * 100)}%`;
    if (eventText) eventText.textContent = `${stampedEvents} / ${totalEvents}`;
    if (eventBar) eventBar.style.width = `${Math.round((stampedEvents / totalEvents) * 100)}%`;
    if (originText) originText.textContent = `${stampedOrigins} / ${totalOrigins}`;
    if (originBar) originBar.style.width = `${Math.round((stampedOrigins / totalOrigins) * 100)}%`;

    const listEl = document.getElementById("stampbook-list");
    if (!listEl) return;

    if (stampedSpots.length === 0) {
      listEl.innerHTML = `
        <div class="stamp-empty-card">
          まだ訪問スタンプが押されていません。地図上の歴史事件・発祥の地をクリックして「訪問スタンプを押す」で記録を始めましょう。
        </div>
      `;
      return;
    }

    listEl.innerHTML = stampedSpots
      .map(
        (s) => `
          <button type="button" class="stamped-spot-card" data-stamp-jump="${escapeHtml(s.id)}">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
              <span class="badge ${s.type === "event" ? "badge-event" : "badge-origin"}">${s.type === "event" ? "歴史的事件" : "発祥の地"}</span>
              <span class="badge-stamped">踏破済</span>
            </div>
            <strong style="font-family:var(--font-serif); font-size:14.5px;">${escapeHtml(s.name)}</strong>
            <span style="font-size:11.5px; color:var(--ink-muted);">${escapeHtml(s.pref)} ${escapeHtml(s.city)}</span>
          </button>
        `
      )
      .join("");

    listEl.querySelectorAll("[data-stamp-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById("map-section").scrollIntoView({ behavior: "smooth" });
        selectSpot(btn.dataset.stampJump, { fly: true });
      });
    });
  }

  /* ------------------------------------------------------------------------
     Curated Walking Courses
     ------------------------------------------------------------------------ */
  function renderCourses() {
    const grid = document.getElementById("courses-grid");
    if (!grid) return;

    grid.innerHTML = DATA.WALKING_COURSES.map((course) => {
      const stops = course.spotIds
        .map((id) => DATA.SPOTS.find((s) => s.id === id))
        .filter(Boolean);

      return `
        <article class="course-card">
          <div>
            <div class="course-meta-top">
              <span class="course-area-tag">${escapeHtml(course.area)}</span>
              <span>${escapeHtml(course.duration)}</span>
            </div>
            <h3 class="course-title">${escapeHtml(course.title)}</h3>
            <p class="course-desc">${escapeHtml(course.desc)}</p>
            <div class="course-stops-preview">
              ${stops
                .map(
                  (s, idx) =>
                    `<span class="course-stop-pill">${idx + 1}. ${escapeHtml(s.name.split("（")[0])}</span>`
                )
                .join("")}
            </div>
          </div>
          <button type="button" class="btn btn-primary" data-course-id="${escapeHtml(course.id)}">
            地図にコースを表示する
          </button>
        </article>
      `;
    }).join("");

    grid.querySelectorAll("[data-course-id]").forEach((btn) => {
      btn.addEventListener("click", () => activateCourse(btn.dataset.courseId));
    });
  }

  function activateCourse(courseId) {
    const course = DATA.WALKING_COURSES.find((c) => c.id === courseId);
    if (!course || !map || !courseLayer) return;

    courseLayer.clearLayers();
    state.activeCourseId = course.id;

    const stops = course.spotIds
      .map((id) => DATA.SPOTS.find((s) => s.id === id))
      .filter(Boolean);

    if (stops.length === 0) return;

    const latlngs = stops.map((s) => [s.lat, s.lng]);
    L.polyline(latlngs, {
      color: "#b93829",
      weight: 3.5,
      opacity: 0.85,
      dashArray: "8 8"
    }).addTo(courseLayer);

    stops.forEach((s, idx) => {
      L.marker([s.lat, s.lng], {
        icon: L.divIcon({
          className: "custom-pin",
          html: `<div class="course-step-pin">${idx + 1}</div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        }),
        zIndexOffset: 800
      })
        .bindTooltip(`${idx + 1}. ${escapeHtml(s.name)}`, { direction: "top" })
        .on("click", () => selectSpot(s.id, { fly: false }))
        .addTo(courseLayer);
    });

    const banner = document.getElementById("active-course-banner");
    const bannerText = document.getElementById("active-course-text");
    if (banner && bannerText) {
      bannerText.textContent = `コース表示中：${course.title}（全${stops.length}地点）`;
      banner.hidden = false;
    }

    document.getElementById("map-section").scrollIntoView({ behavior: "smooth" });
    setMobileView("map");
    map.fitBounds(L.latLngBounds(latlngs).pad(0.22), { maxZoom: 14 });
    selectSpot(stops[0].id, { fly: false });
    showToast(`「${course.title}」を地図に表示しました`);
  }

  function clearCourse() {
    state.activeCourseId = null;
    if (courseLayer) courseLayer.clearLayers();
    const banner = document.getElementById("active-course-banner");
    if (banner) banner.hidden = true;
  }

  /* ------------------------------------------------------------------------
     Interactive Chronological Timeline
     ------------------------------------------------------------------------ */
  function renderTimeline() {
    const tabsEl = document.getElementById("timeline-tabs");
    const listEl = document.getElementById("timeline-list");
    if (!tabsEl || !listEl) return;

    tabsEl.innerHTML = Object.entries(DATA.ERAS)
      .map(
        ([key, info]) => `
          <button
            type="button"
            class="timeline-tab${state.timelineEra === key ? " is-active" : ""}"
            data-era-tab="${key}"
          >
            ${escapeHtml(info.short)}
          </button>
        `
      )
      .join("");

    tabsEl.querySelectorAll("[data-era-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.timelineEra = btn.dataset.eraTab;
        renderTimeline();
      });
    });

    const eraSpots = DATA.SPOTS
      .filter((s) => s.era === state.timelineEra)
      .sort((a, b) => a.year - b.year);

    listEl.innerHTML = eraSpots
      .map(
        (s) => `
          <button type="button" class="timeline-item" data-timeline-spot="${escapeHtml(s.id)}">
            <div class="timeline-year-col">
              <span class="timeline-year">${s.year < 0 ? `BC${Math.abs(s.year)}` : s.year}</span>
              <span class="timeline-wareki">${escapeHtml(s.wareki)}</span>
            </div>
            <div class="timeline-content">
              <span class="badge ${s.type === "event" ? "badge-event" : "badge-origin"}">
                ${s.type === "event" ? "歴史的事件" : "発祥の地"}
              </span>
              <h3 class="timeline-item-title">${escapeHtml(s.name)}</h3>
              <div class="timeline-item-loc">${escapeHtml(s.pref)} ${escapeHtml(s.city)}</div>
            </div>
          </button>
        `
      )
      .join("");

    listEl.querySelectorAll("[data-timeline-spot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById("map-section").scrollIntoView({ behavior: "smooth" });
        selectSpot(btn.dataset.timelineSpot, { fly: true });
      });
    });
  }

  /* ------------------------------------------------------------------------
     Area Quick-Jump Chips
     ------------------------------------------------------------------------ */
  function renderAreaPresets() {
    const bar = document.getElementById("map-area-bar");
    if (!bar) return;

    bar.innerHTML = DATA.AREA_PRESETS.map(
      (a) => `
        <button
          type="button"
          class="area-pill${a.featured ? " is-featured" : ""}"
          data-area-id="${escapeHtml(a.id)}"
        >
          ${escapeHtml(a.label)}
        </button>
      `
    ).join("");

    bar.querySelectorAll("[data-area-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const area = DATA.AREA_PRESETS.find((a) => a.id === btn.dataset.areaId);
        if (!area || !map) return;
        if (area.setRef) {
          setReferencePoint(area.lat, area.lng, area.label, false, 15);
          showToast(`${area.label}の近場スポットを近い順で表示中`);
        } else {
          clearReferencePoint();
          map.flyTo([area.lat, area.lng], area.zoom, { duration: 0.75 });
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
     Mobile View Switcher
     ------------------------------------------------------------------------ */
  function setMobileView(view) {
    const section = document.getElementById("map-section");
    const mapTab = document.getElementById("mobile-tab-map");
    const listTab = document.getElementById("mobile-tab-list");
    if (!section) return;

    section.setAttribute("data-mobile-view", view);
    if (mapTab) {
      mapTab.classList.toggle("is-active", view === "map");
      mapTab.setAttribute("aria-selected", String(view === "map"));
    }
    if (listTab) {
      listTab.classList.toggle("is-active", view === "list");
      listTab.setAttribute("aria-selected", String(view === "list"));
    }
    if (view === "map" && map) {
      setTimeout(() => map.invalidateSize(), 60);
    }
  }

  /* ------------------------------------------------------------------------
     Event Wiring
     ------------------------------------------------------------------------ */
  function bindEvents() {
    // Theme toggle
    const themeBtn = document.getElementById("theme-toggle-btn");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        const cur = document.documentElement.getAttribute("data-theme");
        applyTheme(cur === "dark" ? "light" : "dark");
      });
    }

    // GPS locate buttons
    const locateHeader = document.getElementById("locate-me-header-btn");
    const locateSidebar = document.getElementById("locate-me-sidebar-btn");
    if (locateHeader) locateHeader.addEventListener("click", locateMe);
    if (locateSidebar) locateSidebar.addEventListener("click", locateMe);

    // Place / Station Search Form (GSI + Nominatim)
    const placeForm = document.getElementById("place-search-form");
    const placeInput = document.getElementById("place-search-input");
    if (placeForm && placeInput) {
      placeForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const q = placeInput.value.trim();
        if (!q) return;
        showToast(`「${q}」の位置を検索しています…`);
        const hit = await WIKI.searchPlaceJapan(q);
        if (!hit) {
          showToast(`「${q}」の位置が見つかりませんでした。市区町村名や駅名でお試しください。`);
          return;
        }
        setReferencePoint(hit.lat, hit.lng, hit.label, false, 15);
        showToast(`「${hit.label}」周辺の歴史スポットを表示中`);
      });
    }

    // Clear reference point
    const refClearBtn = document.getElementById("nearby-clear-btn");
    if (refClearBtn) refClearBtn.addEventListener("click", clearReferencePoint);

    // Radius selector pills
    document.querySelectorAll(".radius-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.radiusKm = btn.dataset.radius === "all" ? null : Number(btn.dataset.radius);
        updateReferenceOverlay();
        updateNearbyBarUI();
        renderAll();
        if (state.refPoint && state.radiusKm && map) {
          const z = state.radiusKm <= 2 ? 14 : state.radiusKm <= 5 ? 13 : state.radiusKm <= 15 ? 11 : 9;
          map.flyTo([state.refPoint.lat, state.refPoint.lng], z, { duration: 0.6 });
        }
      });
    });

    // Pin mode buttons
    document.querySelectorAll(".pin-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => setPinMode(!state.pinMode));
    });

    // Wikipedia live nearby radar buttons
    const wikiBtn = document.getElementById("wiki-radar-btn");
    const mapWikiBtn = document.getElementById("map-wiki-radar-btn");
    if (wikiBtn) wikiBtn.addEventListener("click", runWikipediaNearbyScan);
    if (mapWikiBtn) mapWikiBtn.addEventListener("click", runWikipediaNearbyScan);

    // Map tile switcher & fit Japan
    const tileBtn = document.getElementById("map-tile-toggle-btn");
    if (tileBtn) {
      tileBtn.addEventListener("click", () => {
        const order = ["gsi-pale", "gsi-std", "gsi-photo", "carto"];
        const next = order[(order.indexOf(state.tileMode) + 1) % order.length];
        setTileLayer(next);
      });
    }

    const fitJapanBtn = document.getElementById("map-fit-japan-btn");
    if (fitJapanBtn) {
      fitJapanBtn.addEventListener("click", () => {
        clearCourse();
        if (map) map.flyTo([36.2, 137.8], 5, { duration: 0.7 });
      });
    }

    // Active course close button
    const courseClose = document.getElementById("active-course-close");
    if (courseClose) courseClose.addEventListener("click", clearCourse);

    // Keyword Search
    const searchInput = document.getElementById("spot-search-input");
    const searchClear = document.getElementById("search-clear-btn");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        state.query = searchInput.value;
        if (searchClear) searchClear.hidden = state.query.length === 0;
        renderAll();
      });
    }
    if (searchClear && searchInput) {
      searchClear.addEventListener("click", () => {
        state.query = "";
        searchInput.value = "";
        searchClear.hidden = true;
        renderAll();
        searchInput.focus();
      });
    }

    // Type switcher tabs
    document.querySelectorAll(".type-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.type = tab.dataset.type || "all";
        document.querySelectorAll(".type-tab").forEach((t) => {
          t.classList.toggle("is-active", t === tab);
        });
        renderAll();
      });
    });

    // Category chips
    document.querySelectorAll(".cat-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.category = chip.dataset.cat || "all";
        document.querySelectorAll(".cat-chip").forEach((c) => {
          c.classList.toggle("is-active", c === chip);
        });
        renderAll();
      });
    });

    // Era & Sort dropdowns
    const eraSelect = document.getElementById("era-select");
    if (eraSelect) {
      eraSelect.addEventListener("change", () => {
        state.era = eraSelect.value;
        renderAll();
      });
    }

    const sortSelect = document.getElementById("sort-select");
    if (sortSelect) {
      sortSelect.addEventListener("change", () => {
        state.sort = sortSelect.value;
        if (state.sort === "nearest" && !state.refPoint && map) {
          const c = map.getCenter();
          state.refPoint = { lat: c.lat, lng: c.lng, label: "現在の地図中心", isGps: false };
          updateReferenceOverlay();
          updateNearbyBarUI();
        }
        renderAll();
      });
    }

    const resetBtn = document.getElementById("reset-filters-btn");
    if (resetBtn) resetBtn.addEventListener("click", resetFilters);

    // Spot list delegation
    const spotList = document.getElementById("spot-list");
    if (spotList) {
      spotList.addEventListener("click", (e) => {
        const card = e.target.closest("[data-spot-id]");
        if (!card) return;
        selectSpot(card.dataset.spotId, { fly: true });
      });
    }

    // Mobile view tabs
    const mMap = document.getElementById("mobile-tab-map");
    const mList = document.getElementById("mobile-tab-list");
    if (mMap) mMap.addEventListener("click", () => setMobileView("map"));
    if (mList) mList.addEventListener("click", () => setMobileView("list"));

    // Reset stamps button
    const resetStampsBtn = document.getElementById("reset-stamps-btn");
    if (resetStampsBtn) {
      resetStampsBtn.addEventListener("click", () => {
        if (state.stamps.size === 0) return;
        if (!window.confirm("記録されている訪問スタンプをすべてリセットしますか？")) return;
        state.stamps.clear();
        saveStamps();
        renderStampbook();
        renderAll();
        if (state.selectedSpotId) {
          const s = getSpotById(state.selectedSpotId);
          if (s) renderDetailSheet(s);
        }
        showToast("訪問スタンプをリセットしました");
      });
    }

    // Keyboard Escape closes detail sheet or pin mode
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (state.pinMode) setPinMode(false);
        else if (state.selectedSpotId) closeDetailSheet();
      }
    });
  }

  /* ------------------------------------------------------------------------
     Deep Link Handler (#spot=...)
     ------------------------------------------------------------------------ */
  function handleInitialHash() {
    const hash = window.location.hash || "";
    const m = hash.match(/^#spot=([^&]+)/);
    if (!m) return;
    const spotId = decodeURIComponent(m[1]);
    if (getSpotById(spotId)) {
      setTimeout(() => selectSpot(spotId, { fly: true }), 250);
    }
  }

  /* ------------------------------------------------------------------------
     Bootstrap
     ------------------------------------------------------------------------ */
  function init() {
    initTheme();
    loadStamps();
    initMap();
    renderAreaPresets();
    renderCourses();
    renderTimeline();
    renderStampbook();
    bindEvents();
    renderAll();
    handleInitialHash();

    if (typeof global.initHistoryVisitorCounter === "function") {
      global.initHistoryVisitorCounter();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(window);
