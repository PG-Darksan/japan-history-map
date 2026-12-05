/* ==========================================================================
   発祥の地・歴史事件マップ — 地名検索（国土地理院＋Nominatim）＆
   Wikipedia 周辺史跡・発祥の地 リアルタイム検索モジュール
   ========================================================================== */
(function (global) {
  "use strict";

  const GSI_SEARCH_URL = "https://msearch.gsi.go.jp/address-search/AddressSearch";
  const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
  const WIKI_API_URL = "https://ja.wikipedia.org/w/api.php";

  const ORIGIN_RE = /発祥|日本初|日本最古|世界初|東洋初|初めて|最初の|起源|元祖|誕生の地|創業の地|開祖|草創/;
  const EVENT_RE = /事件|の変|の戦い|合戦|の乱|戦争|騒動|襲撃|暗殺|一揆|古戦場|討ち入り|来航|条約|蜂起|開城|遭難|焼打|挙兵|決闘/;
  const HISTORY_RE = /史跡|遺跡|古墳|城跡|城址|旧跡|記念碑|石碑|宿場|本陣|関所|陣屋|居留地|幕末|江戸時代|明治|戦国|平安|鎌倉|室町|藩|重要文化財|国宝|世界遺産|屋敷跡|公園.*跡|碑/;
  const NOISE_TITLE_RE = /(ジャンクション|インターチェンジ|パーキングエリア|サービスエリア|小学校|中学校|高等学校|幼稚園|保育園|マンション|団地|商業施設|ショッピング|放送局|インター|出入口|料金所|バイパス|トンネル|運河)$/;

  function fetchJsonTimeout(url, timeoutMs) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || 7000) : null;
    return fetch(url, {
      method: "GET",
      mode: "cors",
      signal: controller ? controller.signal : undefined
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  }

  /**
   * 地名・駅名から緯度経度を検索（国土地理院 API 優先、必要に応じ Nominatim フォールバック）
   */
  async function searchPlaceJapan(rawQuery) {
    const query = String(rawQuery || "").trim();
    if (!query) return null;

    // 1. Try Geospatial Information Authority of Japan (GSI) Address Search
    try {
      const gsiRes = await fetchJsonTimeout(
        `${GSI_SEARCH_URL}?q=${encodeURIComponent(query)}`,
        6500
      );
      if (Array.isArray(gsiRes) && gsiRes.length > 0) {
        const hit = gsiRes[0];
        const coords = hit && hit.geometry && hit.geometry.coordinates;
        if (Array.isArray(coords) && coords.length >= 2) {
          return {
            lat: Number(coords[1]),
            lng: Number(coords[0]),
            label: (hit.properties && hit.properties.title) || query,
            source: "gsi"
          };
        }
      }
    } catch (_) {
      // Fallback to Nominatim
    }

    // 2. Fallback: OpenStreetMap Nominatim (great for stations & landmarks)
    try {
      const nomRes = await fetchJsonTimeout(
        `${NOMINATIM_URL}?format=json&limit=1&countrycodes=jp&accept-language=ja&q=${encodeURIComponent(query)}`,
        7000
      );
      if (Array.isArray(nomRes) && nomRes.length > 0) {
        const item = nomRes[0];
        return {
          lat: Number(item.lat),
          lng: Number(item.lon),
          label: item.display_name ? item.display_name.split(",")[0] : query,
          source: "nominatim"
        };
      }
    } catch (_) {
      // Both failed
    }

    return null;
  }

  function extractYearFromText(text) {
    if (!text) return null;
    const m = text.match(/(1[0-9]{3}|20[0-2][0-9]|[5-9][0-9]{2})年/);
    if (!m) return null;
    const y = parseInt(m[1], 10);
    return Number.isFinite(y) ? y : null;
  }

  function guessEraFromYear(year) {
    if (!Number.isFinite(year)) return "edo";
    if (year < 1467) return "ancient";
    if (year <= 1602) return "sengoku";
    if (year <= 1852) return "edo";
    if (year <= 1868) return "bakumatsu";
    if (year <= 1912) return "meiji";
    return "modern";
  }

  function normalizeTitle(s) {
    return String(s || "")
      .replace(/[\s　・（）()「」『』]/g, "")
      .toLowerCase();
  }

  /**
   * 指定座標の周辺（最大10km）から日本語 Wikipedia の歴史的事件・発祥の地・史跡を取得
   */
  async function fetchNearbyWikipediaHistory(lat, lng, radiusMeters, curatedSpots) {
    const safeRadius = Math.min(10000, Math.max(1000, Math.round(radiusMeters || 5000)));
    const geoUrl =
      `${WIKI_API_URL}?action=query&list=geosearch` +
      `&gscoord=${encodeURIComponent(`${lat}|${lng}`)}` +
      `&gsradius=${safeRadius}&gslimit=50&format=json&origin=*`;

    const geoData = await fetchJsonTimeout(geoUrl, 8000);
    const hits = (geoData && geoData.query && geoData.query.geosearch) || [];
    if (hits.length === 0) return [];

    // Pre-filter obvious non-historical infrastructure titles unless they mention key words
    const candidates = hits.filter((h) => {
      const t = h.title || "";
      if (EVENT_RE.test(t) || ORIGIN_RE.test(t)) return true;
      if (NOISE_TITLE_RE.test(t)) return false;
      return true;
    }).slice(0, 40);

    if (candidates.length === 0) return [];

    // Fetch extracts + fullurl in batches of 20 (MediaWiki exlimit max is 20)
    const pageMap = new Map();
    for (let i = 0; i < candidates.length; i += 20) {
      const batch = candidates.slice(i, i + 20);
      const ids = batch.map((b) => b.pageid).join("|");
      const detailUrl =
        `${WIKI_API_URL}?action=query&pageids=${ids}` +
        `&prop=extracts|info&exintro=1&explaintext=1&exchars=240&inprop=url&format=json&origin=*`;
      try {
        const dJson = await fetchJsonTimeout(detailUrl, 8000);
        const pages = (dJson && dJson.query && dJson.query.pages) || {};
        Object.values(pages).forEach((p) => {
          if (p && p.pageid) pageMap.set(p.pageid, p);
        });
      } catch (_) {
        // Continue with whatever batches succeeded
      }
    }

    const curatedWikiUrls = new Set(
      (curatedSpots || []).map((s) => decodeURIComponent(s.wiki || ""))
    );
    const curatedNames = (curatedSpots || []).map((s) => normalizeTitle(s.name));

    const results = [];

    for (const h of candidates) {
      const page = pageMap.get(h.pageid);
      if (!page) continue;

      const title = page.title || h.title || "";
      const extract = String(page.extract || "").replace(/\s+/g, " ").trim();
      const combined = `${title} ${extract}`;

      const isEvent = EVENT_RE.test(title) || EVENT_RE.test(extract);
      const isOrigin = ORIGIN_RE.test(title) || ORIGIN_RE.test(extract);
      const isHistory = HISTORY_RE.test(title) || HISTORY_RE.test(extract);

      if (!isEvent && !isOrigin && !isHistory) continue;

      const fullurl =
        page.fullurl || `https://ja.wikipedia.org/wiki/${encodeURIComponent(title)}`;
      if (curatedWikiUrls.has(decodeURIComponent(fullurl))) continue;

      const normTitle = normalizeTitle(title);
      const dupCurated = curatedNames.some(
        (cn) => cn && normTitle.length >= 3 && (cn.includes(normTitle) || normTitle.includes(cn))
      );
      if (dupCurated) continue;

      const year = extractYearFromText(extract);
      const spotType = isOrigin && !EVENT_RE.test(title) ? "origin" : "event";
      const spotCat = isEvent
        ? "incident"
        : isOrigin
          ? "culture"
          : "culture";

      results.push({
        id: `wiki-${h.pageid}`,
        name: title,
        type: spotType,
        isWiki: true,
        wikiBadge: isOrigin ? "Wikipedia・発祥/初" : isEvent ? "Wikipedia・歴史事件" : "Wikipedia・周辺史跡",
        category: spotCat,
        era: guessEraFromYear(year),
        year: year || 1850,
        wareki: year ? `${year}年頃` : "Wikipedia史跡",
        dateStr: year ? `${year}年（Wikipedia記事より）` : "Wikipedia 周辺史跡データ",
        pref: "周辺発見",
        city: "Wikipedia ジオサーチ",
        access: `検索中心から約 ${h.dist < 1000 ? `${Math.round(h.dist)}m` : `${(h.dist / 1000).toFixed(1)}km`}`,
        lat: Number(h.lat),
        lng: Number(h.lon),
        featured: isEvent || isOrigin ? 65 : 50,
        summary: extract || `${title}（Wikipedia 周辺ジオサーチにより発見された歴史・史跡スポット）`,
        story: extract || `${title} に関する詳細な解説は Wikipedia の本文ページをご覧ください。`,
        checkpoint: "Wikipedia の位置情報（GeoSearch）からリアルタイムに発見された近場スポットです。現地の案内板や石碑とあわせてご確認ください。",
        tags: [
          "Wikipedia発見",
          isOrigin ? "発祥・日本初" : isEvent ? "歴史的事件" : "周辺史跡"
        ],
        wiki: fullurl
      });
    }

    // Prioritize events & origins first, then closest
    results.sort((a, b) => {
      if (b.featured !== a.featured) return b.featured - a.featured;
      return 0;
    });

    return results.slice(0, 24);
  }

  global.NEARBY_WIKI = {
    searchPlaceJapan,
    fetchNearbyWikipediaHistory
  };
})(window);
