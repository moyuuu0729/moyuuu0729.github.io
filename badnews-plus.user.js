// ==UserScript==
// @name         Bad.news 全能增強：去廣告 / 無限滾動 / 地區與橫豎屏過濾 / 關鍵字直刷 / 抖音模式
// @namespace    https://bad.news/
// @version      2.1.0
// @description  專為 bad.news 打造：去除廣告、無限滾動、橫豎屏篩選、指定國家地區與一鍵排除日AV/歐美、內建自拍/福利姬/wataa/chudai關鍵字直刷與秒播抖音模式。
// @match        *://*.bad.news/*
// @match        *://bad.news/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    if (window.self !== window.top) return;

    const CFG_KEY = 'badnews_plus_cfg_v2';

    const DEFAULT_CFG = {
        blockAds: true,
        infiniteScroll: true,
        orientFilter: 'all', // 'all' | 'landscape' | 'portrait'
        regionFilter: 'all', // 'all' | 'zh' | 'jp' | 'west' | 'in' | 'kr'
        blockJpWest: false,  // 一鍵排除日本AV與歐美片
        playbackRate: 1.0,
        feedMuted: false,
        panelCollapsed: false
    };

    const CATEGORY_DEFS = [
        { id: 'current', label: '目前頁面', path: '' },
        { id: 'home', label: '首頁', path: '/' },
        { id: 'long', label: '長視頻', path: '/tag/long-porn' },
        { id: 'av', label: '日本AV', path: '/av' },
        { id: 'dm', label: 'H動漫', path: '/dm' }
    ];

    const QUICK_TOPICS = ['自拍', '福利姬', '网黄', '反差', 'wataa', 'chudai'];

    const REGION_DEFS = [
        { id: 'all', label: '🌍 全部地區' },
        { id: 'zh', label: '🇹🇼 華語自拍' },
        { id: 'in', label: '🇮🇳 印度/Chudai' },
        { id: 'jp', label: '🇯🇵 日本' },
        { id: 'west', label: '🇺🇸 歐美' },
        { id: 'kr', label: '🇰🇷 韓國' }
    ];

    const AD_DOMAIN_RE = /(?:script-center\.bad\.news|secretlygoatsarrangement\.com|namebrain\.org|exoclick|juicyads|trafficjunky|tsyndicate|realsrv|popads|adtng|adsco|onclickalgo|acscdn|twinrdsrv|stripchat|chaturbate|livejasmin|bongacams|doubleclick|googlesyndication|propellerads|adsterra|hilltopads)/i;
    const AD_MODAL_TEXT_RE = /(?:下载\s*app|下載\s*app|立即下载|立即下載|广告|廣告|赞助|贊助|博彩|澳门|澳門|彩票|同城|约炮|約炮|点击进入|點擊進入)/i;

    // 地區與片型偵測規則
    const RE_INDIA = /(?:chudai|desi|indian|bhabhi|hindi|tamil|telugu|mallu|aunty|paki|bangla|印度|阿三)/i;
    const RE_KOREA = /[\uac00-\ud7af]|(?:韩国|韓國|韩妹|韓妹|korean|\bbj\b)/i;
    const RE_JAPAN = /[\u3040-\u30ff]|\b(?:fc2|ssis|ssni|ipx|abp|midv|mide|cawd|juq|jul|stars|sone|pred|dass|ebod|miaa|hmn|pppe|jav)[-\s]?\d*|(?:日本|樱花妹|櫻花妹|日韩|日韓|无码|無碼|中出|女优|女優|每日成人av|素人av)/i;
    const RE_WEST = /(?:欧美|歐美|老外|黑人|白人|东欧|東歐|洋妞|金发|金髮|blacked|stepmom|milf|ebony|bbc|pawg|latina|russian|adult only|treding video|adult movie|shared wife)/i;
    const RE_CJK = /[\u4e00-\u9fa5]/;

    let cfg = loadCfg();
    let adShieldUntil = 0;
    let lastAdToastTs = 0;
    let toastTimer = null;

    // 無限滾動狀態
    let infNextUrl = '';
    let infLoading = false;
    let infDone = false;
    let infLoadedPages = 1;
    let infObserver = null;
    const infVisitedUrls = new Set();

    // 抖音模式狀態
    let feedOpen = false;
    let feedItems = [];
    let feedIndex = 0;
    let feedClockTimer = null;
    let feedProgressTimer = null;
    let feedGoToSlide = null;
    let feedClockShowSeconds = false;
    let feedCurrentCat = 'current'; // 'current' | 'home' | ... | 'search:<keyword>'
    let feedCatNextUrl = '';
    let feedCatLoading = false;
    const feedCatVisited = new Set();

    const orientCache = new Map();
    const streamCache = new Map();
    const hlsInstances = new Map();

    function loadCfg() {
        try {
            const raw = GM_getValue(CFG_KEY, null);
            if (!raw) return Object.assign({}, DEFAULT_CFG);
            return Object.assign({}, DEFAULT_CFG, typeof raw === 'string' ? JSON.parse(raw) : raw);
        } catch {
            return Object.assign({}, DEFAULT_CFG);
        }
    }

    function saveCfg() {
        try { GM_setValue(CFG_KEY, cfg); } catch {}
    }

    function getOrientLabel(mode = cfg.orientFilter) {
        if (mode === 'landscape') return '📺 只看橫屏';
        if (mode === 'portrait') return '📱 只看豎屏';
        return '📐 全部方向';
    }

    function getRegionLabel(mode = cfg.regionFilter) {
        return REGION_DEFS.find((r) => r.id === mode)?.label || '🌍 全部地區';
    }

    function buildSearchUrl(keyword) {
        return `${location.origin}/search/q-${encodeURIComponent(keyword.trim())}/type-porn`;
    }

    function resolveCategoryUrl(catId) {
        if (catId === 'current') return location.href;
        if (catId.startsWith('search:')) {
            return buildSearchUrl(catId.slice(7));
        }
        const def = CATEGORY_DEFS.find((c) => c.id === catId);
        return def ? new URL(def.path, location.origin).href : location.origin;
    }

    function detectContentRegion(title, author) {
        const text = `${title || ''} ${author || ''}`.trim();
        const titleTrim = (title || '').trim();

        if (RE_INDIA.test(text)) return { region: 'in', isJpWest: false };
        if (RE_KOREA.test(text)) return { region: 'kr', isJpWest: false };
        if (RE_JAPAN.test(text)) return { region: 'jp', isJpWest: true };
        if (RE_WEST.test(text)) return { region: 'west', isJpWest: true };

        // 沒有中文字，或是標題只有 "Watch video" 且作者為英文
        const hasCjk = RE_CJK.test(titleTrim);
        if (!hasCjk) {
            if (/[a-zA-Z]{2,}/.test(text)) return { region: 'west', isJpWest: true };
            return { region: 'other', isJpWest: false };
        }
        return { region: 'zh', isJpWest: false };
    }

    // ==================== 1. 樣式注入 ====================
    const BASE_CSS = `
        html[data-bn-ads="true"] .top-bar,
        html[data-bn-ads="true"] .download-app-fixed,
        html[data-bn-ads="true"] #app-download-iframe,
        html[data-bn-ads="true"] #Div_float_area,
        html[data-bn-ads="true"] .Div_float_ads_area,
        html[data-bn-ads="true"] [id^="ad_"],
        html[data-bn-ads="true"] [id*="_ad_"],
        html[data-bn-ads="true"] [class*="ad-banner"],
        html[data-bn-ads="true"] [class*="ad_banner"],
        html[data-bn-ads="true"] [class*="adsbox"],
        html[data-bn-ads="true"] [class*="popup-ad"],
        html[data-bn-ads="true"] [class*="ad-modal"],
        html[data-bn-ads="true"] [class*="interstitial"],
        html[data-bn-ads="true"] ins,
        html[data-bn-ads="true"] .bn-ad-hidden {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            width: 0 !important;
            height: 0 !important;
            pointer-events: none !important;
        }

        /* 卡片橫豎屏與地區徽章 */
        .bn-badge-group {
            position: absolute !important;
            top: 8px !important;
            right: 8px !important;
            z-index: 20 !important;
            display: flex !important;
            gap: 4px !important;
            pointer-events: none !important;
        }
        .bn-orient-badge, .bn-region-badge {
            padding: 2px 7px !important;
            border-radius: 6px !important;
            background: rgba(15, 17, 23, 0.86) !important;
            border: 1px solid rgba(255, 255, 255, 0.22) !important;
            color: #f8fafc !important;
            font-size: 11px !important;
            font-weight: 700 !important;
            line-height: 1.3 !important;
            backdrop-filter: blur(4px);
        }
        .bn-orient-badge.portrait {
            background: rgba(236, 72, 153, 0.92) !important;
            border-color: transparent !important;
        }

        /* 橫豎屏過濾 */
        html[data-bn-orient="landscape"] .bn-card-wrap:not([data-bn-orient="landscape"]),
        html[data-bn-orient="portrait"] .bn-card-wrap:not([data-bn-orient="portrait"]) {
            display: none !important;
        }

        /* 國家/地區過濾 */
        html[data-bn-region="zh"] .bn-card-wrap:not([data-bn-region="zh"]),
        html[data-bn-region="jp"] .bn-card-wrap:not([data-bn-region="jp"]),
        html[data-bn-region="west"] .bn-card-wrap:not([data-bn-region="west"]),
        html[data-bn-region="in"] .bn-card-wrap:not([data-bn-region="in"]),
        html[data-bn-region="kr"] .bn-card-wrap:not([data-bn-region="kr"]) {
            display: none !important;
        }

        /* 一鍵排除日AV/歐美（僅在「全部地區」時生效，避免與手動指定日本/歐美衝突） */
        html[data-bn-region="all"][data-bn-block-jpwest="true"] .bn-card-wrap[data-bn-jpwest="1"] {
            display: none !important;
        }

        /* 無限滾動狀態條 */
        #bn-infinite-bar {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            margin: 14px 10px 26px;
            padding: 12px 16px;
            border-radius: 12px;
            background: rgba(20, 23, 34, 0.92);
            border: 1px solid rgba(236, 72, 153, 0.45);
            color: #f3f4f6;
            font-size: 13px;
            font-weight: 700;
        }
        html[data-bn-infinite="true"] .pagination { opacity: 0.45; }

        /* 懸浮控制面板 */
        #bn-float-panel {
            position: fixed;
            right: 12px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483640;
            width: min(320px, calc(100vw - 24px));
            border-radius: 16px;
            background: rgba(17, 20, 29, 0.96);
            border: 1px solid rgba(236, 72, 153, 0.55);
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 12.5px;
            overflow: hidden;
            user-select: none;
        }
        #bn-float-panel.collapsed { width: auto; border-radius: 999px; }
        #bn-float-panel.collapsed .bn-panel-body { display: none; }
        .bn-panel-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 12px;
            background: rgba(236, 72, 153, 0.16);
            cursor: grab;
            touch-action: none;
            font-weight: 800;
            font-size: 12.5px;
        }
        .bn-panel-body {
            padding: 10px 12px 12px;
            display: flex;
            flex-direction: column;
            gap: 7px;
        }
        .bn-cat-row, .bn-grid-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 6px;
        }
        .bn-topic-row {
            display: flex;
            flex-wrap: nowrap;
            gap: 5px;
            overflow-x: auto;
            touch-action: pan-x;
            scrollbar-width: none;
            padding: 2px 0;
        }
        .bn-topic-row::-webkit-scrollbar { display: none; }
        .bn-topic-chip {
            flex: 0 0 auto;
            padding: 4px 9px;
            border-radius: 999px;
            border: 1px solid rgba(167, 139, 250, 0.45);
            background: rgba(139, 92, 246, 0.18);
            color: #e9d5ff;
            font-size: 11.5px;
            font-weight: 700;
            cursor: pointer;
            white-space: nowrap;
        }
        .bn-btn {
            padding: 7px 8px;
            border-radius: 9px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.06);
            color: #e5e7eb;
            font-size: 12px;
            font-weight: 700;
            text-align: center;
            cursor: pointer;
            line-height: 1.2;
        }
        .bn-btn:active { transform: scale(0.96); }
        .bn-btn.accent {
            background: linear-gradient(135deg, #ec4899, #8b5cf6);
            border-color: transparent;
            color: #fff;
        }
        .bn-btn.on {
            background: rgba(236, 72, 153, 0.32);
            border-color: rgba(244, 114, 182, 0.78);
            color: #fff;
        }

        /* ==================== 抖音模式全螢幕視窗 ==================== */
        #bn-feed-overlay,
        #bn-feed-overlay *,
        #bn-feed-drawer,
        #bn-feed-drawer * {
            box-sizing: border-box !important;
        }
        #bn-feed-overlay {
            position: fixed;
            inset: 0;
            width: 100%;
            height: 100%;
            height: 100dvh;
            z-index: 2147483644;
            background: #050608;
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            overflow: hidden;
            user-select: none;
            -webkit-user-select: none;
        }
        .bn-feed-track {
            position: relative;
            z-index: 2;
            width: 100%;
            height: 100%;
            display: flex;
            flex-direction: column;
            will-change: transform;
            transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
            touch-action: none;
        }
        .bn-feed-track.dragging { transition: none; }
        .bn-feed-slide {
            position: relative;
            flex: 0 0 100%;
            width: 100%;
            height: 100%;
            min-height: 100%;
            max-height: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
            background: #050608;
            overflow: hidden;
            padding-top: 52px;
            padding-bottom: 136px;
        }
        .bn-feed-poster {
            position: absolute;
            top: 52px;
            bottom: 136px;
            left: 0;
            right: 0;
            width: 100%;
            height: auto;
            object-fit: contain;
            opacity: 0.45;
            pointer-events: none;
            z-index: 1;
            transition: opacity 0.2s ease;
        }
        .bn-feed-video {
            position: relative;
            z-index: 2;
            width: 100%;
            height: 100%;
            max-height: 100%;
            object-fit: contain;
            background: transparent;
            pointer-events: none;
        }
        .bn-feed-status {
            position: absolute;
            top: 42%;
            left: 50%;
            transform: translate(-50%, -50%);
            z-index: 6;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(15, 17, 23, 0.9);
            border: 1px solid rgba(236, 72, 153, 0.55);
            color: #f3f4f6;
            font-size: 13px;
            font-weight: 700;
            text-align: center;
            max-width: 86vw;
        }
        .bn-feed-status a {
            color: #f9a8d4;
            text-decoration: underline;
            margin-left: 6px;
        }
        .bn-feed-center-icon {
            position: absolute;
            top: 42%;
            left: 50%;
            transform: translate(-50%, -50%) scale(0.8);
            z-index: 8;
            width: 60px;
            height: 60px;
            border-radius: 50%;
            background: rgba(15, 17, 23, 0.72);
            border: 1px solid rgba(255, 255, 255, 0.25);
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 24px;
            color: #fff;
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.18s ease, transform 0.18s ease;
        }
        .bn-feed-center-icon.show {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1);
        }

        #bn-feed-topbar {
            position: fixed !important;
            top: calc(10px + env(safe-area-inset-top, 0px)) !important;
            left: 0 !important;
            right: 0 !important;
            width: 100% !important;
            z-index: 30 !important;
            padding: 0 10px 4px !important;
            display: flex !important;
            align-items: center !important;
            justify-content: flex-start !important;
            flex-wrap: nowrap !important;
            gap: 6px !important;
            overflow-x: auto !important;
            overflow-y: hidden !important;
            -webkit-overflow-scrolling: touch !important;
            touch-action: pan-x !important;
            pointer-events: auto !important;
            scrollbar-width: none;
        }
        #bn-feed-topbar::-webkit-scrollbar { display: none; }
        .bn-fbtn {
            flex: 0 0 auto !important;
            padding: 6px 10px;
            border-radius: 999px;
            background: rgba(15, 17, 23, 0.85);
            border: 1px solid rgba(255, 255, 255, 0.18);
            color: #f3f4f6;
            font-size: 11.5px;
            font-weight: 700;
            cursor: pointer;
            backdrop-filter: blur(8px);
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
        }
        .bn-fbtn.active {
            background: rgba(236, 72, 153, 0.38);
            border-color: #ec4899;
            color: #fff;
        }

        /* 分類與關鍵字直刷面板 */
        #bn-feed-cat-panel {
            position: fixed;
            top: calc(50px + env(safe-area-inset-top, 0px));
            left: 10px;
            right: 10px;
            z-index: 38;
            background: rgba(16, 19, 28, 0.97);
            border: 1px solid rgba(236, 72, 153, 0.5);
            border-radius: 14px;
            padding: 12px;
            display: none;
            flex-direction: column;
            gap: 10px;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.78);
            max-height: 75vh;
            overflow-y: auto;
        }
        #bn-feed-cat-panel.open { display: flex; }
        .bn-panel-sec-title {
            font-size: 11.5px;
            font-weight: 700;
            color: #9ca3af;
            margin-bottom: -4px;
        }
        .bn-cat-grid {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 6px;
        }
        .bn-cat-pill {
            padding: 8px 6px;
            border-radius: 9px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.06);
            color: #e5e7eb;
            font-size: 12px;
            font-weight: 700;
            text-align: center;
            cursor: pointer;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .bn-cat-pill.active {
            background: linear-gradient(135deg, #ec4899, #8b5cf6);
            border-color: transparent;
            color: #fff;
        }

        #bn-feed-bottom-dock {
            position: fixed !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            z-index: 28 !important;
            padding: 16px 12px calc(10px + env(safe-area-inset-bottom, 0px)) !important;
            background: linear-gradient(to top, rgba(6, 8, 12, 0.96) 0%, rgba(6, 8, 12, 0.82) 72%, transparent 100%) !important;
            display: flex !important;
            flex-direction: column !important;
            gap: 7px !important;
            pointer-events: auto !important;
        }
        #bn-feed-meta { font-size: 11.5px; font-weight: 700; color: #cbd5e1; }
        #bn-feed-title {
            font-size: 13.5px;
            font-weight: 700;
            color: #fff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .bn-feed-scrub-row { display: flex; align-items: center; gap: 8px; }
        #bn-feed-range { flex: 1; height: 6px; accent-color: #ec4899; cursor: pointer; margin: 0; }
        #bn-feed-time {
            flex-shrink: 0;
            font-size: 11px;
            font-weight: 700;
            color: #e5e7eb;
            font-variant-numeric: tabular-nums;
            min-width: 82px;
            text-align: right;
        }
        .bn-feed-ctrl-row {
            display: flex !important;
            align-items: center !important;
            justify-content: flex-start !important;
            flex-wrap: nowrap !important;
            gap: 6px !important;
            overflow-x: auto !important;
            overflow-y: hidden !important;
            -webkit-overflow-scrolling: touch !important;
            touch-action: pan-x !important;
            scrollbar-width: none;
            padding-bottom: 2px;
        }
        .bn-feed-ctrl-row::-webkit-scrollbar { display: none; }
        .bn-fcbtn {
            flex: 0 0 auto !important;
            padding: 6px 10px;
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.16);
            background: rgba(255, 255, 255, 0.08);
            color: #f3f4f6;
            font-size: 11.5px;
            font-weight: 700;
            cursor: pointer;
            white-space: nowrap;
        }
        .bn-fcbtn.accent {
            background: linear-gradient(135deg, #ec4899, #8b5cf6);
            border-color: transparent;
            color: #fff;
        }

        #bn-feed-hud {
            position: fixed;
            top: 44%;
            left: 50%;
            transform: translate(-50%, -50%);
            z-index: 35;
            padding: 10px 18px;
            border-radius: 999px;
            background: rgba(15, 17, 23, 0.92);
            border: 1px solid rgba(236, 72, 153, 0.65);
            color: #fff;
            font-size: 14px;
            font-weight: 800;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.14s ease;
            text-align: center;
            max-width: 86vw;
        }
        #bn-feed-hud.show { opacity: 1; }

        /* 選集抽屜 */
        #bn-feed-drawer {
            position: fixed !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            z-index: 2147483646 !important;
            background: rgba(5, 6, 8, 0.96) !important;
            color: #f3f4f6 !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
            display: none !important;
            overflow: hidden !important;
        }
        #bn-feed-drawer.open { display: block !important; }
        .bn-drawer-head {
            position: absolute !important;
            top: 0; left: 0; right: 0;
            height: calc(52px + env(safe-area-inset-top, 0px)) !important;
            padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px !important;
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            border-bottom: 1px solid rgba(255, 255, 255, 0.12) !important;
            background: rgba(10, 12, 18, 0.98) !important;
            font-size: 14px !important;
            font-weight: 800 !important;
        }
        .bn-drawer-scroll {
            position: absolute !important;
            top: calc(52px + env(safe-area-inset-top, 0px)) !important;
            left: 0; right: 0; bottom: 0;
            overflow-y: auto !important;
            overflow-x: hidden !important;
            -webkit-overflow-scrolling: touch !important;
            touch-action: pan-y !important;
            padding: 10px 10px calc(40px + env(safe-area-inset-bottom, 0px)) !important;
        }
        .bn-drawer-grid {
            display: grid !important;
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            grid-auto-rows: max-content !important;
            gap: 10px !important;
            width: 100% !important;
            height: auto !important;
        }
        @media (min-width: 641px) {
            .bn-drawer-grid { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; }
        }
        .bn-drawer-item {
            position: relative !important;
            display: block !important;
            border-radius: 8px !important;
            overflow: hidden !important;
            background: #141720 !important;
            border: 2px solid transparent !important;
            cursor: pointer !important;
        }
        .bn-drawer-item.active { border-color: #ec4899 !important; }
        .bn-drawer-thumb {
            position: relative !important;
            display: block !important;
            width: 100% !important;
            height: 0 !important;
            padding-bottom: 56.25% !important;
            background: #07080c !important;
            overflow: hidden !important;
        }
        .bn-drawer-thumb img {
            position: absolute !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            object-fit: contain !important;
            display: block !important;
        }
        .bn-drawer-idx {
            position: absolute !important;
            top: 4px; left: 4px; z-index: 2;
            padding: 1px 6px;
            border-radius: 4px;
            background: rgba(0, 0, 0, 0.78);
            color: #fff;
            font-size: 10px;
            font-weight: 800;
        }
        .bn-drawer-caption {
            padding: 6px !important;
            font-size: 11.5px !important;
            line-height: 1.35 !important;
            color: #e5e7eb !important;
            display: -webkit-box !important;
            -webkit-line-clamp: 2 !important;
            -webkit-box-orient: vertical !important;
            overflow: hidden !important;
            min-height: 3.1em !important;
        }
        .bn-drawer-footer {
            grid-column: 1 / -1 !important;
            width: 100% !important;
            text-align: center !important;
            padding: 12px 10px !important;
            font-size: 12.5px !important;
            font-weight: 700 !important;
            color: #f3f4f6 !important;
            background: rgba(236, 72, 153, 0.18) !important;
            border: 1px solid rgba(236, 72, 153, 0.5) !important;
            border-radius: 10px !important;
            cursor: pointer !important;
        }

        #bn-toast {
            position: fixed;
            left: 50%;
            bottom: calc(28px + env(safe-area-inset-bottom, 0px));
            transform: translateX(-50%);
            z-index: 2147483647;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(18, 20, 28, 0.95);
            border: 1px solid rgba(236, 72, 153, 0.6);
            color: #fff;
            font-size: 13px;
            font-weight: 700;
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.18s ease;
        }
        #bn-toast.show { opacity: 1; }
    `;

    function injectStyles() {
        if (typeof GM_addStyle === 'function') GM_addStyle(BASE_CSS);
        else {
            const st = document.createElement('style');
            st.textContent = BASE_CSS;
            (document.head || document.documentElement).appendChild(st);
        }
    }

    function applyRootFlags() {
        const root = document.documentElement;
        root.dataset.bnAds = cfg.blockAds ? 'true' : 'false';
        root.dataset.bnInfinite = cfg.infiniteScroll ? 'true' : 'false';
        root.dataset.bnOrient = cfg.orientFilter || 'all';
        root.dataset.bnRegion = cfg.regionFilter || 'all';
        root.dataset.bnBlockJpwest = cfg.blockJpWest ? 'true' : 'false';

        const orientBtn = document.getElementById('bn-btn-orient');
        if (orientBtn) {
            orientBtn.textContent = getOrientLabel();
            orientBtn.classList.toggle('on', cfg.orientFilter !== 'all');
        }
        const regionBtn = document.getElementById('bn-btn-region');
        if (regionBtn) {
            regionBtn.textContent = getRegionLabel();
            regionBtn.classList.toggle('on', cfg.regionFilter !== 'all');
        }
        const blockBtn = document.getElementById('bn-btn-block-jpwest');
        if (blockBtn) {
            blockBtn.classList.toggle('on', cfg.blockJpWest);
        }
    }

    function showToast(msg) {
        if (!document.body) return;
        let el = document.getElementById('bn-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'bn-toast';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
    }

    function notifyAdBlocked(msg) {
        const now = Date.now();
        if (now - lastAdToastTs > 3500) {
            lastAdToastTs = now;
            showToast(msg);
        }
    }

    // ==================== 2. 廣告與頁面式蓋板攔截 ====================
    function isExternalAdUrl(rawUrl) {
        const str = String(rawUrl || '').trim();
        if (!str || str === 'about:blank' || str.startsWith('javascript:')) return true;
        if (str.startsWith('#') || str.startsWith('blob:') || str.startsWith('data:')) return false;
        try {
            const targetHost = new URL(str, location.origin).hostname;
            if (AD_DOMAIN_RE.test(targetHost)) return true;
            if (/(?:twimg\.com|lvv2\.com)$/i.test(targetHost)) return false;
            const curBase = location.hostname.split('.').slice(-2).join('.');
            return !targetHost.endsWith(curBase);
        } catch {
            return true;
        }
    }

    function installAdHooks() {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        [window, pageWin].forEach((win) => {
            if (!win) return;
            if (typeof win.open === 'function' && !win.__bnOpenHooked) {
                const origOpen = win.open.bind(win);
                win.open = function (url, target, features) {
                    if (cfg.blockAds && (Date.now() < adShieldUntil || isExternalAdUrl(url))) {
                        notifyAdBlocked('🛡️ 已攔截彈窗廣告');
                        return null;
                    }
                    return origOpen(url, target, features);
                };
                win.__bnOpenHooked = true;
            }
            if (win.HTMLAnchorElement && !win.HTMLAnchorElement.prototype.__bnClickHooked) {
                const origClick = win.HTMLAnchorElement.prototype.click;
                win.HTMLAnchorElement.prototype.click = function (...args) {
                    if (cfg.blockAds && (this.target === '_blank' || Date.now() < adShieldUntil) && isExternalAdUrl(this.href)) {
                        notifyAdBlocked('🛡️ 已攔截背景跳轉廣告');
                        return;
                    }
                    return origClick.apply(this, args);
                };
                win.HTMLAnchorElement.prototype.__bnClickHooked = true;
            }
            if (win.document && typeof win.document.createElement === 'function' && !win.document.__bnCreateHooked) {
                const origCreate = win.document.createElement.bind(win.document);
                win.document.createElement = function (tagName, options) {
                    const el = origCreate(tagName, options);
                    const tag = String(tagName || '').toLowerCase();
                    if (tag === 'script' || tag === 'iframe') {
                        const origSetAttr = el.setAttribute.bind(el);
                        el.setAttribute = function (name, val) {
                            if (cfg.blockAds && name.toLowerCase() === 'src' && AD_DOMAIN_RE.test(String(val))) return;
                            return origSetAttr(name, val);
                        };
                    }
                    return el;
                };
                win.document.__bnCreateHooked = true;
            }
        });
    }

    function cleanAdsOnPage() {
        if (!cfg.blockAds || feedOpen || document.hidden) return;
        let removedOverlay = false;

        document.querySelectorAll('script[src*="script-center.bad.news"], script[src*="secretlygoatsarrangement"], script[src*="namebrain.org"]').forEach((sc) => {
            const p = sc.parentElement;
            if (p && p !== document.body && !p.querySelector('#item-container, .twi, video, header, nav')) {
                p.classList.add('bn-ad-hidden');
            }
        });

        document.querySelectorAll('div, section, aside, a, dialog').forEach((el) => {
            if (el.id?.startsWith('bn-') || el.classList.contains('bn-ad-hidden')) return;
            if (el.closest('#bn-float-panel, #bn-feed-overlay, #bn-feed-drawer, #menuBox')) return;
            if (el.querySelector('video, header, nav, #item-container, .twi')) return;

            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed') return;

            const z = parseInt(cs.zIndex, 10) || 0;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            const isFullscreen = rect.width >= window.innerWidth * 0.75 && rect.height >= window.innerHeight * 0.5;
            const isBanner = z >= 10 && (rect.width >= window.innerWidth * 0.6 || rect.height <= 150);
            const hasExtLink = Array.from(el.querySelectorAll('a[href]')).some((a) => isExternalAdUrl(a.href));
            const hasAdText = AD_MODAL_TEXT_RE.test(el.textContent || '');
            const looksLikeAd = isFullscreen || hasExtLink || hasAdText || /float_ad|popup|modal|overlay|interstitial|download-app/i.test(String(el.className || '') + String(el.id || ''));

            if (looksLikeAd || (isBanner && el.querySelector('img'))) {
                el.classList.add('bn-ad-hidden');
                removedOverlay = true;
            }
        });

        if (removedOverlay && !feedOpen) {
            if (getComputedStyle(document.body).overflow === 'hidden') document.body.style.overflow = '';
            if (getComputedStyle(document.documentElement).overflow === 'hidden') document.documentElement.style.overflow = '';
        }
    }

    // ==================== 3. HLS 與卡片解析 ====================
    function ensureHlsLibrary() {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (window.Hls || pageWin?.Hls) return Promise.resolve(window.Hls || pageWin.Hls);
        return new Promise((resolve) => {
            const existing = document.getElementById('bn-hls-lib');
            if (existing) {
                existing.addEventListener('load', () => resolve(window.Hls || pageWin?.Hls || null), { once: true });
                return;
            }
            const sc = document.createElement('script');
            sc.id = 'bn-hls-lib';
            sc.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
            sc.onload = () => resolve(window.Hls || pageWin?.Hls || null);
            sc.onerror = () => resolve(null);
            (document.head || document.documentElement).appendChild(sc);
        });
    }

    function detectImageOrient(url) {
        if (!url) return Promise.resolve('');
        if (orientCache.has(url)) return Promise.resolve(orientCache.get(url));
        return new Promise((resolve) => {
            const img = new Image();
            let done = false;
            const finish = (val) => {
                if (done) return;
                done = true;
                if (val) orientCache.set(url, val);
                resolve(val);
            };
            const timer = setTimeout(() => finish(''), 2500);
            img.onload = () => {
                clearTimeout(timer);
                if (img.naturalWidth && img.naturalHeight) {
                    finish(img.naturalWidth >= img.naturalHeight ? 'landscape' : 'portrait');
                } else finish('');
            };
            img.onerror = () => { clearTimeout(timer); finish(''); };
            img.src = url;
        });
    }

    function extractTwiCardData(card, baseUrl = location.href) {
        const videoEl = card.querySelector('video.my-videos, video[data-source], video');
        const linkEl = card.querySelector('h3 a[href*="/t/"], a.nm[href], a[href*="/t/"]');
        const imgEl = card.querySelector('.coverimg img, a img');

        let url = '';
        if (linkEl) {
            try { url = new URL(linkEl.getAttribute('href'), baseUrl).href; } catch {}
        }
        const tid = card.getAttribute('data-tid') || videoEl?.getAttribute('data-id') || url;
        const source = videoEl?.getAttribute('data-source') || videoEl?.getAttribute('src') || '';
        const poster = videoEl?.getAttribute('poster') || imgEl?.getAttribute('src') || imgEl?.dataset?.original || '';
        const title = (linkEl?.textContent || card.querySelector('h3')?.textContent || '未命名影片').replace(/\s+/g, ' ').trim();
        const duration = (card.querySelector('.ct-time')?.textContent || '').replace(/\s+/g, ' ').trim();
        const author = (card.querySelector('.info2 .time')?.textContent || '').replace(/\s+/g, ' ').trim();

        let absSource = '';
        if (source) {
            try { absSource = new URL(source, baseUrl).href; } catch { absSource = source; }
        }
        let absPoster = '';
        if (poster) {
            try { absPoster = new URL(poster, baseUrl).href; } catch { absPoster = poster; }
        }

        const regInfo = detectContentRegion(title, author);

        return {
            id: tid,
            url: url || `${location.origin}/t/${tid}`,
            source: absSource,
            poster: absPoster,
            title,
            duration,
            author,
            orient: card.dataset?.bnOrient || '',
            region: regInfo.region,
            isJpWest: regInfo.isJpWest
        };
    }

    function bindInlineVideoPlayer(videoEl) {
        if (!videoEl || videoEl.dataset.bnHlsBound === '1') return;
        const source = videoEl.getAttribute('data-source');
        if (!source) return;
        videoEl.dataset.bnHlsBound = '1';

        const isMp4 = videoEl.getAttribute('data-type') === 'mp4' || /\.mp4(?:\?|$)/i.test(source);
        if (isMp4) {
            if (!videoEl.src) videoEl.src = source;
            return;
        }

        let hlsAttached = false;
        const attach = async () => {
            if (hlsAttached) return;
            hlsAttached = true;
            if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
                videoEl.src = source;
                return;
            }
            const HlsLib = await ensureHlsLibrary();
            if (HlsLib && HlsLib.isSupported()) {
                const hls = new HlsLib();
                hls.loadSource(source);
                hls.attachMedia(videoEl);
            } else {
                videoEl.src = source;
            }
        };

        videoEl.addEventListener('play', attach, { once: true });
        videoEl.addEventListener('pointerdown', attach, { once: true });
    }

    function getShortRegionTag(reg) {
        const map = { zh: '華語', jp: '日本', west: '歐美', in: '印度', kr: '韓國' };
        return map[reg] || '';
    }

    function enhanceCardsOnPage(isAppended = false) {
        document.querySelectorAll('#item-container > .twi, .twi.hasMedia').forEach((card) => {
            if (card.dataset.bnEnhanced === '1') return;
            card.dataset.bnEnhanced = '1';
            card.classList.add('bn-card-wrap');

            const data = extractTwiCardData(card, location.href);
            card.dataset.bnRegion = data.region;
            card.dataset.bnJpwest = data.isJpWest ? '1' : '0';
            if (data.source) streamCache.set(data.url, data.source);

            const videoEl = card.querySelector('video.my-videos, video[data-source]');
            if (isAppended && videoEl) bindInlineVideoPlayer(videoEl);

            const box = card.querySelector('.coverimg > div, .coverimg, .coverdiv') || card;
            if (getComputedStyle(box).position === 'static') box.style.position = 'relative';

            let group = box.querySelector('.bn-badge-group');
            if (!group) {
                group = document.createElement('div');
                group.className = 'bn-badge-group';
                box.appendChild(group);
            }

            const regTag = getShortRegionTag(data.region);
            if (regTag && !group.querySelector('.bn-region-badge')) {
                const rb = document.createElement('span');
                rb.className = 'bn-region-badge';
                rb.textContent = regTag;
                group.appendChild(rb);
            }

            if (data.poster) {
                detectImageOrient(data.poster).then((orient) => {
                    if (!orient) return;
                    card.dataset.bnOrient = orient;
                    let badge = group.querySelector('.bn-orient-badge');
                    if (!badge) {
                        badge = document.createElement('span');
                        badge.className = 'bn-orient-badge';
                        group.appendChild(badge);
                    }
                    badge.classList.toggle('portrait', orient === 'portrait');
                    badge.textContent = orient === 'portrait' ? '📱 豎屏' : '📺 橫屏';
                });
            }
        });
    }

    // ==================== 4. 滑到底部自動載入下一頁 ====================
    function findNextPageUrl(doc, baseUrl) {
        const nextBtn = doc.querySelector('.pagination a.next-page[href]');
        if (nextBtn) {
            const raw = nextBtn.getAttribute('href') || '';
            if (raw && raw !== '#' && !raw.startsWith('javascript:')) {
                try { return new URL(raw, baseUrl).href; } catch {}
            }
        }
        const activeLink = doc.querySelector('.pagination a.active');
        const nextLi = activeLink?.closest('li')?.nextElementSibling;
        const nextA = nextLi?.querySelector('a[href]');
        if (nextA) {
            const raw = nextA.getAttribute('href') || '';
            if (raw && raw !== '#' && !raw.startsWith('javascript:')) {
                try { return new URL(raw, baseUrl).href; } catch {}
            }
        }
        return '';
    }

    function updateInfiniteStatus(html) {
        const bar = document.getElementById('bn-infinite-bar');
        if (!bar) return;
        bar.style.display = cfg.infiniteScroll ? 'flex' : 'none';
        bar.innerHTML = html;
    }

    async function loadNextPageOnSite(force = false) {
        if ((!cfg.infiniteScroll && !force) || infLoading || infDone) return false;
        const container = document.getElementById('item-container');
        if (!container) return false;

        if (!infNextUrl) infNextUrl = findNextPageUrl(document, location.href);
        if (!infNextUrl || infVisitedUrls.has(infNextUrl)) {
            infDone = true;
            updateInfiniteStatus(`🏁 已載入全部內容（共 ${infLoadedPages} 頁）`);
            return false;
        }

        const targetUrl = infNextUrl;
        infLoading = true;
        updateInfiniteStatus(`⏳ 正在載入第 ${infLoadedPages + 1} 頁...`);

        try {
            const res = await fetch(targetUrl, { credentials: 'include' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');

            const newCards = Array.from(doc.querySelectorAll('#item-container > .twi, .twi.hasMedia'));
            if (newCards.length === 0) {
                infDone = true;
                updateInfiniteStatus(`🏁 已到底部，沒有更多影片（共 ${infLoadedPages} 頁）`);
                return false;
            }

            const existingTids = new Set(
                Array.from(container.querySelectorAll('.twi[data-tid]')).map((el) => el.getAttribute('data-tid'))
            );

            let added = 0;
            const frag = document.createDocumentFragment();
            newCards.forEach((card) => {
                const tid = card.getAttribute('data-tid');
                if (tid && existingTids.has(tid)) return;
                if (tid) existingTids.add(tid);
                frag.appendChild(document.importNode(card, true));
                added++;
            });

            container.appendChild(frag);
            infVisitedUrls.add(targetUrl);
            infLoadedPages++;
            infNextUrl = findNextPageUrl(doc, targetUrl);

            cleanAdsOnPage();
            enhanceCardsOnPage(true);

            if (!infNextUrl || added === 0 || infVisitedUrls.has(infNextUrl)) {
                infDone = true;
                updateInfiniteStatus(`🏁 已載入全部內容（共 ${infLoadedPages} 頁）`);
            } else {
                updateInfiniteStatus(`📄 已載入至第 ${infLoadedPages} 頁 · 繼續下滑自動載入`);
            }
            return added > 0;
        } catch {
            updateInfiniteStatus(`⚠️ 第 ${infLoadedPages + 1} 頁載入失敗 <button type="button" id="bn-inf-retry" class="bn-btn accent" style="padding:3px 10px;">點擊重試</button>`);
            document.getElementById('bn-inf-retry')?.addEventListener('click', () => loadNextPageOnSite(false));
            return false;
        } finally {
            infLoading = false;
        }
    }

    function setupInfiniteScroll() {
        const container = document.getElementById('item-container');
        if (!container) return;

        infVisitedUrls.add(location.href);
        if (!infNextUrl && !infDone) infNextUrl = findNextPageUrl(document, location.href);

        let bar = document.getElementById('bn-infinite-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'bn-infinite-bar';
            container.insertAdjacentElement('afterend', bar);
        }

        if (!infNextUrl) {
            infDone = true;
            updateInfiniteStatus('🏁 目前僅此一頁內容');
            return;
        }

        if (!infLoading && !infDone) updateInfiniteStatus('📄 下滑到底部自動載入下一頁');

        if (!infObserver && 'IntersectionObserver' in window) {
            infObserver = new IntersectionObserver((entries) => {
                if (entries.some((e) => e.isIntersecting)) loadNextPageOnSite(false);
            }, { rootMargin: '900px 0px' });
            infObserver.observe(bar);
        }
    }

    // ==================== 5. 抖音模式 ====================
    function formatSec(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
    }

    function passFeedRegionFilter(item, isSearchMode) {
        if (cfg.regionFilter !== 'all') {
            return item.region === cfg.regionFilter;
        }
        // 明確搜尋特定關鍵字（如 wataa / chudai）時不套用排除日歐，避免誤濾搜尋結果
        if (!isSearchMode && cfg.blockJpWest && item.isJpWest) {
            return false;
        }
        return true;
    }

    function collectFeedItemsFromDoc(doc, baseUrl, existingIds = new Set(), isSearchMode = false) {
        const items = [];
        doc.querySelectorAll('#item-container > .twi, .twi.hasMedia').forEach((card) => {
            const data = extractTwiCardData(card, baseUrl);
            if (!data.id || existingIds.has(data.id)) return;
            if (!data.source && !data.url) return;
            if (!passFeedRegionFilter(data, isSearchMode)) return;
            existingIds.add(data.id);
            if (data.source) streamCache.set(data.url, data.source);
            items.push(data);
        });
        return items;
    }

    async function fetchFeedCategoryPage(targetUrl, existingIds, isSearchMode) {
        try {
            const res = await fetch(targetUrl, { credentials: 'include' });
            if (!res.ok) return { items: [], nextUrl: '' };
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const nextUrl = findNextPageUrl(doc, targetUrl);
            let items = collectFeedItemsFromDoc(doc, targetUrl, existingIds, isSearchMode);

            if (cfg.orientFilter !== 'all' && items.length > 0) {
                await Promise.all(items.map(async (it) => {
                    if (!it.orient && it.poster) it.orient = await detectImageOrient(it.poster);
                }));
                items = items.filter((it) => it.orient === cfg.orientFilter);
            }
            return { items, nextUrl };
        } catch {
            return { items: [], nextUrl: '' };
        }
    }

    async function resolveStreamForFeed(item) {
        if (item.source) return item.source;
        if (streamCache.has(item.url)) return streamCache.get(item.url);
        try {
            const res = await fetch(item.url, { credentials: 'include' });
            if (!res.ok) return '';
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const v = doc.querySelector('video[data-source], video source[src], video[src]');
            const src = v?.getAttribute('data-source') || v?.getAttribute('src') || '';
            if (src && !src.startsWith('blob:')) {
                const abs = new URL(src, item.url).href;
                streamCache.set(item.url, abs);
                return abs;
            }
            const m = html.replace(/\\\//g, '/').match(/https?:\/\/[^"'\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?/i);
            if (m && !AD_DOMAIN_RE.test(m[0])) {
                streamCache.set(item.url, m[0]);
                return m[0];
            }
        } catch {}
        return '';
    }

    async function attachStreamToFeedVideo(videoEl, streamUrl, slideIdx, onReadyPlay, onFatal) {
        if (!videoEl || !streamUrl) return 'none';
        if (hlsInstances.has(slideIdx)) {
            try { hlsInstances.get(slideIdx).destroy(); } catch {}
            hlsInstances.delete(slideIdx);
        }

        const isHls = /\.m3u8(?:\?|$|#)/i.test(streamUrl);
        if (isHls && !videoEl.canPlayType('application/vnd.apple.mpegurl')) {
            const HlsLib = await ensureHlsLibrary();
            if (HlsLib && HlsLib.isSupported()) {
                const hls = new HlsLib({ enableWorker: true });
                hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
                    if (feedOpen && slideIdx === feedIndex && typeof onReadyPlay === 'function') onReadyPlay(videoEl);
                });
                hls.on(HlsLib.Events.ERROR, (_evt, data) => {
                    if (data?.fatal && feedOpen && slideIdx === feedIndex && typeof onFatal === 'function') onFatal();
                });
                hls.loadSource(streamUrl);
                hls.attachMedia(videoEl);
                hlsInstances.set(slideIdx, hls);
                return 'hls';
            }
        }
        videoEl.src = streamUrl;
        videoEl.load();
        return 'native';
    }

    function updateFeedClock() {
        const el = document.getElementById('bn-feed-clock');
        if (!el) return;
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        el.textContent = feedClockShowSeconds
            ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
            : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function openFeedMode(startCat = 'current') {
        if (feedOpen) return;
        enhanceCardsOnPage(false);
        document.querySelectorAll('video').forEach((v) => { try { v.pause(); } catch {} });

        feedOpen = true;
        feedCurrentCat = startCat;
        feedIndex = 0;
        feedItems = [];
        feedCatNextUrl = '';
        feedCatVisited.clear();
        document.documentElement.style.overflow = 'hidden';

        const getCatLabel = (id) => {
            if (id.startsWith('search:')) return `🔍 ${id.slice(7)}`;
            return CATEGORY_DEFS.find((c) => c.id === id)?.label || '分類';
        };

        const overlay = document.createElement('div');
        overlay.id = 'bn-feed-overlay';
        overlay.innerHTML = `
            <div id="bn-feed-topbar">
                <button type="button" id="bn-feed-close" class="bn-fbtn">✕ 退出</button>
                <button type="button" id="bn-feed-cat-btn" class="bn-fbtn">📂 ${getCatLabel(feedCurrentCat)}</button>
                <button type="button" id="bn-feed-region-btn" class="bn-fbtn ${cfg.regionFilter !== 'all' ? 'active' : ''}">${getRegionLabel()}</button>
                <button type="button" id="bn-feed-jpwest-btn" class="bn-fbtn ${cfg.blockJpWest ? 'active' : ''}">🚫 濾日歐</button>
                <button type="button" id="bn-feed-orient-btn" class="bn-fbtn ${cfg.orientFilter !== 'all' ? 'active' : ''}">${getOrientLabel()}</button>
                <button type="button" id="bn-feed-drawer-btn" class="bn-fbtn">☰ 選集</button>
                <span id="bn-feed-counter" class="bn-fbtn">0 / 0</span>
                <button type="button" id="bn-feed-clock" class="bn-fbtn">00:00</button>
            </div>
            <div id="bn-feed-cat-panel">
                <div class="bn-panel-sec-title">📂 站內分類</div>
                <div class="bn-cat-grid">
                    ${CATEGORY_DEFS.map((c) => `<button type="button" class="bn-cat-pill ${c.id === feedCurrentCat ? 'active' : ''}" data-cat="${c.id}">${c.label}</button>`).join('')}
                </div>
                <div class="bn-panel-sec-title">🔥 主題直刷（自拍 / 福利姬 / wataa / chudai）</div>
                <div class="bn-cat-grid">
                    ${QUICK_TOPICS.map((kw) => `<button type="button" class="bn-cat-pill" data-cat="search:${kw}">#${kw}</button>`).join('')}
                    <button type="button" class="bn-cat-pill" id="bn-cat-custom-kw" style="grid-column: 1 / -1; border-color: rgba(236,72,153,0.6);">🔍 輸入任意關鍵字直刷...</button>
                </div>
            </div>
            <div id="bn-feed-track" class="bn-feed-track"></div>
            <div id="bn-feed-bottom-dock">
                <div id="bn-feed-meta"></div>
                <div id="bn-feed-title"></div>
                <div class="bn-feed-scrub-row">
                    <input type="range" id="bn-feed-range" min="0" max="1000" value="0" />
                    <span id="bn-feed-time">00:00 / 00:00</span>
                </div>
                <div class="bn-feed-ctrl-row">
                    <button type="button" class="bn-fcbtn" data-fseek="-10">⏪ -10s</button>
                    <button type="button" class="bn-fcbtn accent" id="bn-fc-play">⏯ 播放</button>
                    <button type="button" class="bn-fcbtn" data-fseek="10">+10s ⏩</button>
                    <button type="button" class="bn-fcbtn" id="bn-fc-speed">${cfg.playbackRate}x</button>
                    <button type="button" class="bn-fcbtn" id="bn-fc-mute">${cfg.feedMuted ? '🔇 靜音' : '🔊 有聲'}</button>
                    <button type="button" class="bn-fcbtn" id="bn-fc-fs">⛶ 全螢幕</button>
                    <button type="button" class="bn-fcbtn" id="bn-fc-orig">🔗 原頁</button>
                </div>
            </div>
            <div id="bn-feed-hud"></div>
        `;
        document.body.appendChild(overlay);

        document.getElementById('bn-feed-drawer')?.remove();
        const drawerEl = document.createElement('div');
        drawerEl.id = 'bn-feed-drawer';
        drawerEl.innerHTML = `
            <div class="bn-drawer-head">
                <span id="bn-drawer-title">播放選集 (0)</span>
                <button type="button" id="bn-drawer-close" class="bn-fbtn">✕ 關閉</button>
            </div>
            <div id="bn-drawer-scroll" class="bn-drawer-scroll">
                <div id="bn-drawer-grid" class="bn-drawer-grid"></div>
            </div>
        `;
        document.body.appendChild(drawerEl);

        ['touchstart', 'touchmove', 'touchend', 'wheel'].forEach((evt) => {
            drawerEl.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
        });

        const topbar = overlay.querySelector('#bn-feed-topbar');
        const bottomDock = overlay.querySelector('#bn-feed-bottom-dock');
        const track = overlay.querySelector('#bn-feed-track');
        const hud = overlay.querySelector('#bn-feed-hud');
        const counterEl = overlay.querySelector('#bn-feed-counter');
        const metaEl = overlay.querySelector('#bn-feed-meta');
        const titleEl = overlay.querySelector('#bn-feed-title');
        const rangeEl = overlay.querySelector('#bn-feed-range');
        const timeEl = overlay.querySelector('#bn-feed-time');
        const catPanel = overlay.querySelector('#bn-feed-cat-panel');
        const catBtn = overlay.querySelector('#bn-feed-cat-btn');
        const regionBtn = overlay.querySelector('#bn-feed-region-btn');
        const jpWestBtn = overlay.querySelector('#bn-feed-jpwest-btn');
        const orientBtn = overlay.querySelector('#bn-feed-orient-btn');
        const drawerScroll = drawerEl.querySelector('#bn-drawer-scroll');
        const drawerGrid = drawerEl.querySelector('#bn-drawer-grid');

        [topbar, bottomDock, catPanel].forEach((bar) => {
            ['touchstart', 'touchmove', 'touchend'].forEach((evt) => {
                bar.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
            });
        });

        let scrubbing = false;
        let hudTimer = null;
        let lastNavDir = 1;

        const getSlides = () => Array.from(track.querySelectorAll(':scope > .bn-feed-slide'));
        const getSlide = (i) => getSlides()[i] || null;
        const getCurrentVideo = () => getSlide(feedIndex)?.querySelector('video') || null;

        const showHud = (text, ms = 700) => {
            hud.textContent = text;
            hud.classList.add('show');
            clearTimeout(hudTimer);
            if (ms > 0) hudTimer = setTimeout(() => hud.classList.remove('show'), ms);
        };

        const tryPlayVideo = (v) => {
            if (!v || !feedOpen) return;
            const wantMuted = Boolean(cfg.feedMuted);
            v.muted = wantMuted;
            v.playbackRate = Number(cfg.playbackRate) || 1.0;
            delete v.dataset.bnTempMuted;
            v.play().catch((err) => {
                if (!feedOpen || (err && err.name === 'AbortError')) return;
                if (!wantMuted) {
                    v.muted = true;
                    v.dataset.bnTempMuted = '1';
                    v.play().then(() => showHud('🔇 輕點畫面恢復聲音', 1400)).catch(() => {});
                }
            });
        };

        const syncBottomDock = (item) => {
            if (!item) {
                metaEl.textContent = '';
                titleEl.textContent = '目前沒有符合條件的影片';
                rangeEl.value = '0';
                timeEl.textContent = '00:00 / 00:00';
                return;
            }
            const parts = [];
            const regTag = getShortRegionTag(item.region);
            if (regTag) parts.push(`🌐 ${regTag}`);
            if (item.orient === 'portrait') parts.push('📱 豎屏');
            else if (item.orient === 'landscape') parts.push('📺 橫屏');
            if (item.author) parts.push(`👤 ${item.author}`);
            if (item.duration) parts.push(`⏱ ${item.duration}`);
            metaEl.textContent = parts.join(' · ');
            titleEl.textContent = item.title || '';
            rangeEl.value = '0';
            timeEl.textContent = '00:00 / 00:00';
        };

        const bindProgress = (video) => {
            if (feedProgressTimer) clearInterval(feedProgressTimer);
            if (!video) return;
            feedProgressTimer = setInterval(() => {
                if (!feedOpen || scrubbing) return;
                if (Number.isFinite(video.duration) && video.duration > 0) {
                    rangeEl.value = String(Math.round((video.currentTime / video.duration) * 1000));
                    timeEl.textContent = `${formatSec(video.currentTime)} / ${formatSec(video.duration)}`;
                }
            }, 250);
        };

        const checkOrientAndSkip = (idx, video) => {
            if (!feedOpen || idx !== feedIndex || cfg.orientFilter === 'all') return false;
            if (!video.videoWidth || !video.videoHeight) return false;
            const orient = video.videoWidth >= video.videoHeight ? 'landscape' : 'portrait';
            if (feedItems[idx]) {
                feedItems[idx].orient = orient;
                syncBottomDock(feedItems[idx]);
            }
            if (orient !== cfg.orientFilter) {
                const nextIdx = idx + (lastNavDir >= 0 ? 1 : -1);
                if (nextIdx >= 0 && nextIdx < feedItems.length) {
                    showHud(`⏭️ 跳過${orient === 'landscape' ? '橫屏' : '豎屏'}影片`, 800);
                    goToSlide(nextIdx);
                    return true;
                }
            }
            return false;
        };

        const showSlideError = (slide, item, msg) => {
            const st = slide?.querySelector('.bn-feed-status');
            if (!st) return;
            st.innerHTML = `${msg} <a href="${item.url}" target="_blank" rel="noopener">🔗 原頁觀看</a>`;
            st.style.pointerEvents = 'auto';
            st.style.display = 'block';
        };

        const buildSlide = (item, idx) => {
            const slide = document.createElement('div');
            slide.className = 'bn-feed-slide';
            slide.innerHTML = `
                ${item.poster ? `<img class="bn-feed-poster" src="${item.poster}" alt="" />` : ''}
                <video class="bn-feed-video" playsinline webkit-playsinline preload="metadata" loop></video>
                <div class="bn-feed-status">⏳ 正在載入影片...</div>
                <div class="bn-feed-center-icon">▶</div>
            `;
            const video = slide.querySelector('video');
            const posterEl = slide.querySelector('.bn-feed-poster');
            const statusEl = slide.querySelector('.bn-feed-status');

            video.addEventListener('loadedmetadata', () => checkOrientAndSkip(idx, video));
            video.addEventListener('playing', () => {
                if (statusEl) statusEl.style.display = 'none';
                if (posterEl) posterEl.style.opacity = '0';
            });
            video.addEventListener('waiting', () => {
                if (idx === feedIndex && statusEl) {
                    statusEl.textContent = '⏳ 緩衝中...';
                    statusEl.style.display = 'block';
                }
            });
            video.addEventListener('error', () => {
                if (idx === feedIndex) showSlideError(slide, item, '⚠️ 串流載入失敗');
            });
            return slide;
        };

        const syncSlidesDOM = () => {
            let count = getSlides().length;
            while (count < feedItems.length) {
                track.appendChild(buildSlide(feedItems[count], count));
                count++;
            }
            counterEl.textContent = feedItems.length ? `${feedIndex + 1} / ${feedItems.length}` : '0 / 0';
        };

        const updateDrawerFooter = (text, clickable) => {
            let footer = drawerGrid.querySelector('.bn-drawer-footer');
            if (!footer) {
                footer = document.createElement('button');
                footer.type = 'button';
                footer.className = 'bn-drawer-footer';
                footer.addEventListener('click', () => loadMoreFeed(6));
                drawerGrid.appendChild(footer);
            }
            footer.textContent = text;
            footer.disabled = !clickable;
            footer.style.opacity = clickable ? '1' : '0.65';
        };

        const renderDrawer = (appendOnly = false) => {
            drawerEl.querySelector('#bn-drawer-title').textContent = `播放選集 · ${getCatLabel(feedCurrentCat)} (${feedItems.length})`;
            if (!appendOnly) drawerGrid.innerHTML = '';

            const existingFooter = drawerGrid.querySelector('.bn-drawer-footer');
            const existingCount = drawerGrid.querySelectorAll('.bn-drawer-item').length;
            const frag = document.createDocumentFragment();

            for (let idx = existingCount; idx < feedItems.length; idx++) {
                const item = feedItems[idx];
                const cell = document.createElement('div');
                cell.className = `bn-drawer-item ${idx === feedIndex ? 'active' : ''}`;
                cell.innerHTML = `
                    <div class="bn-drawer-thumb">
                        ${item.poster ? `<img src="${item.poster}" loading="lazy" alt="" />` : ''}
                        <span class="bn-drawer-idx">#${idx + 1}</span>
                    </div>
                    <div class="bn-drawer-caption"></div>
                `;
                cell.querySelector('.bn-drawer-caption').textContent = item.title;
                cell.addEventListener('click', () => {
                    drawerEl.classList.remove('open');
                    goToSlide(idx);
                });
                frag.appendChild(cell);
            }

            if (existingFooter) drawerGrid.insertBefore(frag, existingFooter);
            else drawerGrid.appendChild(frag);

            drawerGrid.querySelectorAll('.bn-drawer-item').forEach((el, i) => el.classList.toggle('active', i === feedIndex));
            const hasMore = Boolean(feedCatNextUrl && !feedCatVisited.has(feedCatNextUrl));
            updateDrawerFooter(hasMore ? '📥 點此載入下一頁（或往下滑自動載入）' : `🏁 已載入全部（共 ${feedItems.length} 部）`, hasMore);
        };

        const loadMoreFeed = async (maxPages = 6) => {
            if (feedCatLoading || !feedCatNextUrl || feedCatVisited.has(feedCatNextUrl)) return false;
            feedCatLoading = true;
            if (drawerEl.classList.contains('open')) updateDrawerFooter('⏳ 正在載入下一頁...', false);

            const isSearchMode = feedCurrentCat.startsWith('search:');
            try {
                const existingIds = new Set(feedItems.map((it) => it.id));
                let added = 0;
                let attempts = 0;
                while (feedCatNextUrl && !feedCatVisited.has(feedCatNextUrl) && attempts < maxPages) {
                    attempts++;
                    const urlToFetch = feedCatNextUrl;
                    feedCatVisited.add(urlToFetch);
                    const { items, nextUrl } = await fetchFeedCategoryPage(urlToFetch, existingIds, isSearchMode);
                    feedCatNextUrl = nextUrl;
                    if (items.length > 0) {
                        feedItems.push(...items);
                        added += items.length;
                        break;
                    }
                }
                if (feedOpen) {
                    syncSlidesDOM();
                    if (drawerEl.classList.contains('open')) renderDrawer(true);
                }
                return added > 0;
            } finally {
                feedCatLoading = false;
            }
        };

        const switchCategory = async (catId) => {
            catPanel.classList.remove('open');
            feedCurrentCat = catId;
            catBtn.textContent = `📂 ${getCatLabel(catId)}`;
            catPanel.querySelectorAll('.bn-cat-pill[data-cat]').forEach((b) => b.classList.toggle('active', b.dataset.cat === catId));

            hlsInstances.forEach((h) => { try { h.destroy(); } catch {} });
            hlsInstances.clear();
            track.innerHTML = '';
            feedItems = [];
            feedIndex = 0;
            feedCatVisited.clear();

            const isSearchMode = catId.startsWith('search:');

            if (catId === 'current') {
                const existing = new Set();
                let raw = collectFeedItemsFromDoc(document, location.href, existing, false);
                if (cfg.orientFilter !== 'all') {
                    await Promise.all(raw.map(async (it) => { if (!it.orient && it.poster) it.orient = await detectImageOrient(it.poster); }));
                    raw = raw.filter((it) => it.orient === cfg.orientFilter);
                }
                feedItems = raw;
                feedCatNextUrl = infNextUrl || findNextPageUrl(document, location.href);
                feedCatVisited.add(location.href);
                if (feedItems.length === 0 && feedCatNextUrl) {
                    showHud('⏳ 正在跨頁尋找符合條件的影片...', 0);
                    await loadMoreFeed(6);
                    hud.classList.remove('show');
                }
            } else {
                feedCatNextUrl = resolveCategoryUrl(catId);
                showHud(`⏳ 正在載入「${getCatLabel(catId)}」...`, 0);
                await loadMoreFeed(6);
                hud.classList.remove('show');
            }

            if (!feedOpen) return;
            if (feedItems.length === 0) {
                counterEl.textContent = '0 / 0';
                syncBottomDock(null);
                showHud('⚠️ 找不到符合篩選條件的影片', 1800);
                return;
            }
            goToSlide(0);
        };

        const activateSlide = async (idx) => {
            const item = feedItems[idx];
            if (!item) return;
            syncBottomDock(item);

            getSlides().forEach((sl, i) => {
                const v = sl.querySelector('video');
                if (!v) return;
                if (i !== idx) {
                    try { v.pause(); } catch {}
                    if (Math.abs(i - idx) > 2 && (v.src || hlsInstances.has(i))) {
                        if (hlsInstances.has(i)) { try { hlsInstances.get(i).destroy(); } catch {} hlsInstances.delete(i); }
                        v.removeAttribute('src');
                        v.load();
                        const p = sl.querySelector('.bn-feed-poster');
                        if (p) p.style.opacity = '0.45';
                        delete sl.dataset.loaded;
                    }
                }
            });

            const slide = getSlide(idx);
            const video = slide?.querySelector('video');
            const statusEl = slide?.querySelector('.bn-feed-status');
            if (!video) return;

            bindProgress(video);
            if (slide.dataset.loaded !== '1') {
                if (statusEl) {
                    statusEl.textContent = '⏳ 正在載入串流...';
                    statusEl.style.pointerEvents = 'none';
                    statusEl.style.display = 'block';
                }
                const streamUrl = await resolveStreamForFeed(item);
                if (!feedOpen || idx !== feedIndex) return;

                if (!streamUrl) {
                    showSlideError(slide, item, '⚠️ 找不到可播放串流');
                    return;
                }
                slide.dataset.loaded = '1';
                const mode = await attachStreamToFeedVideo(video, streamUrl, idx, tryPlayVideo, () => {
                    showSlideError(slide, item, '⚠️ 串流無法播放');
                });
                if (mode !== 'hls') tryPlayVideo(video);
            } else {
                if (!checkOrientAndSkip(idx, video)) tryPlayVideo(video);
            }

            if (idx >= feedItems.length - 3) loadMoreFeed(4);
        };

        const goToSlide = (targetIdx) => {
            syncSlidesDOM();
            if (!feedItems.length) return;
            const clamped = Math.max(0, Math.min(targetIdx, feedItems.length - 1));
            if (clamped !== feedIndex) lastNavDir = clamped > feedIndex ? 1 : -1;
            feedIndex = clamped;
            track.classList.remove('dragging');
            track.style.transform = `translate3d(0, -${feedIndex * 100}%, 0)`;
            counterEl.textContent = `${feedIndex + 1} / ${feedItems.length}`;
            activateSlide(feedIndex);
        };
        feedGoToSlide = goToSlide;

        let tStartX = 0, tStartY = 0, gesture = null, scrubStart = 0, lastTap = 0;
        track.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            catPanel.classList.remove('open');
            tStartX = e.touches[0].clientX;
            tStartY = e.touches[0].clientY;
            gesture = null;
            scrubStart = getCurrentVideo()?.currentTime || 0;
        }, { passive: true });

        track.addEventListener('touchmove', (e) => {
            if (e.touches.length !== 1) return;
            const dx = e.touches[0].clientX - tStartX;
            const dy = e.touches[0].clientY - tStartY;
            if (!gesture) {
                if (Math.hypot(dx, dy) < 12) return;
                gesture = Math.abs(dy) >= Math.abs(dx) ? 'v' : 'h';
                if (gesture === 'v') track.classList.add('dragging');
            }
            if (gesture === 'v') {
                const off = (feedIndex === 0 && dy > 0) || (feedIndex === feedItems.length - 1 && dy < 0) ? dy * 0.28 : dy;
                track.style.transform = `translate3d(0, calc(-${feedIndex * 100}% + ${off}px), 0)`;
            } else if (gesture === 'h') {
                const v = getCurrentVideo();
                if (v && Number.isFinite(v.duration)) {
                    const delta = Math.round((dx / Math.max(240, window.innerWidth)) * 90);
                    showHud(`${delta >= 0 ? '⏩ +' : '⏪ '}${delta}s (${formatSec(Math.max(0, Math.min(v.duration, scrubStart + delta)))})`, 0);
                }
            }
        }, { passive: true });

        track.addEventListener('touchend', (e) => {
            const dx = (e.changedTouches[0]?.clientX ?? tStartX) - tStartX;
            const dy = (e.changedTouches[0]?.clientY ?? tStartY) - tStartY;
            if (gesture === 'v') {
                const th = Math.min(80, window.innerHeight * 0.14);
                if (dy <= -th && feedIndex < feedItems.length - 1) goToSlide(feedIndex + 1);
                else if (dy >= th && feedIndex > 0) goToSlide(feedIndex - 1);
                else goToSlide(feedIndex);
            } else if (gesture === 'h') {
                hud.classList.remove('show');
                const v = getCurrentVideo();
                if (v && Number.isFinite(v.duration)) {
                    const delta = Math.round((dx / Math.max(240, window.innerWidth)) * 90);
                    if (Math.abs(delta) >= 2) v.currentTime = Math.max(0, Math.min(v.duration, scrubStart + delta));
                }
            } else if (Math.hypot(dx, dy) < 10 && !e.target.closest('button, input, a')) {
                const v = getCurrentVideo();
                const icon = getSlide(feedIndex)?.querySelector('.bn-feed-center-icon');
                if (v) {
                    if (v.dataset.bnTempMuted === '1') {
                        v.muted = Boolean(cfg.feedMuted);
                        delete v.dataset.bnTempMuted;
                        showHud('🔊 已恢復聲音', 700);
                    } else if (Date.now() - lastTap < 260) {
                        const skip = (e.changedTouches[0]?.clientX ?? 0) > window.innerWidth * 0.5 ? 10 : -10;
                        if (Number.isFinite(v.duration)) v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + skip));
                        showHud(skip > 0 ? '⏩ +10s' : '⏪ -10s', 600);
                    } else {
                        if (v.paused) { v.play().catch(() => {}); if (icon) icon.textContent = '▶'; }
                        else { v.pause(); if (icon) icon.textContent = '⏸'; }
                        if (icon) { icon.classList.add('show'); setTimeout(() => icon.classList.remove('show'), 420); }
                    }
                }
                lastTap = Date.now();
            }
            gesture = null;
        }, { passive: true });

        rangeEl.addEventListener('pointerdown', (e) => { e.stopPropagation(); scrubbing = true; });
        rangeEl.addEventListener('input', (e) => {
            e.stopPropagation();
            const v = getCurrentVideo();
            if (v && Number.isFinite(v.duration)) timeEl.textContent = `${formatSec((Number(rangeEl.value) / 1000) * v.duration)} / ${formatSec(v.duration)}`;
        });
        const commitScrub = () => {
            const v = getCurrentVideo();
            if (v && Number.isFinite(v.duration)) v.currentTime = (Number(rangeEl.value) / 1000) * v.duration;
            scrubbing = false;
        };
        rangeEl.addEventListener('change', commitScrub);
        rangeEl.addEventListener('pointerup', commitScrub);

        overlay.querySelectorAll('[data-fseek]').forEach((b) => {
            b.addEventListener('click', () => {
                const v = getCurrentVideo();
                const s = Number(b.dataset.fseek);
                if (v && Number.isFinite(v.duration)) {
                    v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + s));
                    showHud(s > 0 ? `⏩ +${s}s` : `⏪ ${s}s`, 600);
                }
            });
        });

        overlay.querySelector('#bn-fc-play').addEventListener('click', () => {
            const v = getCurrentVideo();
            if (v) v.paused ? v.play().catch(() => {}) : v.pause();
        });

        overlay.querySelector('#bn-fc-speed').addEventListener('click', (e) => {
            const speeds = [0.75, 1.0, 1.25, 1.5, 2.0];
            cfg.playbackRate = speeds[(speeds.indexOf(cfg.playbackRate) + 1) % speeds.length];
            saveCfg();
            e.target.textContent = `${cfg.playbackRate}x`;
            const v = getCurrentVideo();
            if (v) v.playbackRate = cfg.playbackRate;
        });

        overlay.querySelector('#bn-fc-mute').addEventListener('click', (e) => {
            cfg.feedMuted = !cfg.feedMuted;
            saveCfg();
            e.target.textContent = cfg.feedMuted ? '🔇 靜音' : '🔊 有聲';
            const v = getCurrentVideo();
            if (v) { v.muted = cfg.feedMuted; delete v.dataset.bnTempMuted; }
        });

        overlay.querySelector('#bn-fc-fs').addEventListener('click', () => {
            const v = getCurrentVideo();
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            else if (overlay.requestFullscreen) overlay.requestFullscreen().catch(() => {});
            else if (v?.webkitEnterFullscreen) v.webkitEnterFullscreen();
        });

        overlay.querySelector('#bn-fc-orig').addEventListener('click', () => {
            const item = feedItems[feedIndex];
            if (item?.url) window.open(item.url, '_blank', 'noopener');
        });

        catBtn.addEventListener('click', () => catPanel.classList.toggle('open'));
        catPanel.querySelectorAll('.bn-cat-pill[data-cat]').forEach((b) => {
            b.addEventListener('click', () => switchCategory(b.dataset.cat));
        });
        catPanel.querySelector('#bn-cat-custom-kw').addEventListener('click', () => {
            const kw = prompt('輸入想在抖音模式直刷的關鍵字（例如 wataa、chudai、自拍、福利姬）：', '');
            if (kw && kw.trim()) switchCategory(`search:${kw.trim()}`);
        });

        regionBtn.addEventListener('click', () => {
            const ids = REGION_DEFS.map((r) => r.id);
            cfg.regionFilter = ids[(ids.indexOf(cfg.regionFilter) + 1) % ids.length];
            saveCfg();
            applyRootFlags();
            regionBtn.textContent = getRegionLabel();
            regionBtn.classList.toggle('active', cfg.regionFilter !== 'all');
            switchCategory(feedCurrentCat);
        });

        jpWestBtn.addEventListener('click', () => {
            cfg.blockJpWest = !cfg.blockJpWest;
            saveCfg();
            applyRootFlags();
            jpWestBtn.classList.toggle('active', cfg.blockJpWest);
            showHud(cfg.blockJpWest ? '🚫 已開啟：排除日本AV與歐美' : '🌍 已關閉：顯示所有國家', 1000);
            switchCategory(feedCurrentCat);
        });

        orientBtn.addEventListener('click', () => {
            const seq = ['all', 'landscape', 'portrait'];
            cfg.orientFilter = seq[(seq.indexOf(cfg.orientFilter) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            orientBtn.textContent = getOrientLabel();
            orientBtn.classList.toggle('active', cfg.orientFilter !== 'all');
            switchCategory(feedCurrentCat);
        });

        overlay.querySelector('#bn-feed-drawer-btn').addEventListener('click', () => {
            catPanel.classList.remove('open');
            renderDrawer(false);
            drawerEl.classList.add('open');
        });
        drawerEl.querySelector('#bn-drawer-close').addEventListener('click', () => drawerEl.classList.remove('open'));
        drawerScroll.addEventListener('scroll', () => {
            if (drawerScroll.scrollTop + drawerScroll.clientHeight >= drawerScroll.scrollHeight - 280) loadMoreFeed(4);
        }, { passive: true });

        overlay.querySelector('#bn-feed-close').addEventListener('click', closeFeedMode);
        overlay.querySelector('#bn-feed-clock').addEventListener('click', () => {
            feedClockShowSeconds = !feedClockShowSeconds;
            updateFeedClock();
        });

        let wheelLock = false;
        overlay.addEventListener('wheel', (e) => {
            if (drawerEl.classList.contains('open')) return;
            e.preventDefault();
            if (wheelLock || Math.abs(e.deltaY) < 24) return;
            wheelLock = true;
            setTimeout(() => { wheelLock = false; }, 320);
            if (e.deltaY > 0 && feedIndex < feedItems.length - 1) goToSlide(feedIndex + 1);
            else if (e.deltaY < 0 && feedIndex > 0) goToSlide(feedIndex - 1);
        }, { passive: false });

        updateFeedClock();
        feedClockTimer = setInterval(updateFeedClock, 1000);
        switchCategory(feedCurrentCat);
    }

    function closeFeedMode() {
        if (!feedOpen) return;
        feedOpen = false;
        clearInterval(feedClockTimer);
        clearInterval(feedProgressTimer);
        feedGoToSlide = null;
        document.documentElement.style.overflow = '';
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        hlsInstances.forEach((h) => { try { h.destroy(); } catch {} });
        hlsInstances.clear();
        document.getElementById('bn-feed-overlay')?.remove();
        document.getElementById('bn-feed-drawer')?.remove();
    }

    document.addEventListener('keydown', (e) => {
        if (!feedOpen || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
        const v = document.querySelectorAll('#bn-feed-track > .bn-feed-slide')[feedIndex]?.querySelector('video');
        if (e.key === 'Escape') closeFeedMode();
        else if (e.key === 'ArrowDown' && feedIndex < feedItems.length - 1) feedGoToSlide?.(feedIndex + 1);
        else if (e.key === 'ArrowUp' && feedIndex > 0) feedGoToSlide?.(feedIndex - 1);
        else if (e.key === 'ArrowLeft' && v) v.currentTime = Math.max(0, v.currentTime - 5);
        else if (e.key === 'ArrowRight' && v && Number.isFinite(v.duration)) v.currentTime = Math.min(v.duration, v.currentTime + 5);
        else if (e.code === 'Space' && v) { e.preventDefault(); v.paused ? v.play().catch(() => {}) : v.pause(); }
    });

    // ==================== 6. 懸浮控制面板 ====================
    function createFloatingPanel() {
        if (!document.body || document.getElementById('bn-float-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'bn-float-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        panel.innerHTML = `
            <div class="bn-panel-head" id="bn-panel-head">
                <span>⚡ Bad.news 增強 v2.1</span>
                <div style="display:flex;gap:5px;">
                    <button type="button" id="bn-btn-feed-mini" class="bn-btn accent" style="padding:3px 8px;font-size:11px;">🎬 抖音</button>
                    <button type="button" id="bn-panel-toggle" class="bn-btn" style="padding:3px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="bn-panel-body">
                <button type="button" id="bn-btn-feed" class="bn-btn accent" style="width:100%;padding:8px;font-size:13px;">🎬 進入抖音上下滑動模式</button>
                <div class="bn-topic-row">
                    ${QUICK_TOPICS.map((kw) => `<button type="button" class="bn-topic-chip" data-topic="${kw}">#${kw}</button>`).join('')}
                    <button type="button" class="bn-topic-chip" id="bn-topic-custom">🔍 搜詞</button>
                </div>
                <div class="bn-cat-row">
                    <button type="button" class="bn-btn" data-jump="home">🏠 首頁</button>
                    <button type="button" class="bn-btn" data-jump="long">🎞️ 長視頻</button>
                    <button type="button" class="bn-btn" data-jump="av">🇯🇵 日本AV</button>
                    <button type="button" class="bn-btn" data-jump="dm">🎨 H動漫</button>
                </div>
                <div class="bn-grid-2">
                    <button type="button" id="bn-btn-region" class="bn-btn ${cfg.regionFilter !== 'all' ? 'on' : ''}">${getRegionLabel()}</button>
                    <button type="button" id="bn-btn-block-jpwest" class="bn-btn ${cfg.blockJpWest ? 'on' : ''}">🚫 排除日AV/歐美</button>
                    <button type="button" id="bn-btn-orient" class="bn-btn ${cfg.orientFilter !== 'all' ? 'on' : ''}">${getOrientLabel()}</button>
                    <button type="button" id="bn-btn-inf" class="bn-btn ${cfg.infiniteScroll ? 'on' : ''}">♾️ 無限滾動</button>
                    <button type="button" id="bn-btn-ads" class="bn-btn ${cfg.blockAds ? 'on' : ''}" style="grid-column: 1 / -1;">🛡️ 去廣告</button>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        const head = panel.querySelector('#bn-panel-head');
        let dragging = false, sx = 0, sy = 0, ol = 0, ot = 0;
        head.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button')) return;
            const r = panel.getBoundingClientRect();
            dragging = true; sx = e.clientX; sy = e.clientY; ol = r.left; ot = r.top;
            head.setPointerCapture(e.pointerId);
        });
        head.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const r = panel.getBoundingClientRect();
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            panel.style.left = `${Math.max(8, Math.min(ol + (e.clientX - sx), window.innerWidth - r.width - 8))}px`;
            panel.style.top = `${Math.max(8, Math.min(ot + (e.clientY - sy), window.innerHeight - r.height - 8))}px`;
        });
        head.addEventListener('pointerup', () => { dragging = false; });

        panel.querySelector('#bn-btn-feed').addEventListener('click', () => openFeedMode('current'));
        panel.querySelector('#bn-btn-feed-mini').addEventListener('click', () => openFeedMode('current'));

        panel.querySelector('#bn-panel-toggle').addEventListener('click', () => {
            cfg.panelCollapsed = !cfg.panelCollapsed;
            saveCfg();
            panel.classList.toggle('collapsed', cfg.panelCollapsed);
            panel.querySelector('#bn-panel-toggle').textContent = cfg.panelCollapsed ? '展開' : '收合';
        });

        panel.querySelectorAll('[data-topic]').forEach((btn) => {
            btn.addEventListener('click', () => { location.href = buildSearchUrl(btn.dataset.topic); });
        });
        panel.querySelector('#bn-topic-custom').addEventListener('click', () => {
            const kw = prompt('輸入要搜尋的主題關鍵字（例如 wataa、chudai、自拍、福利姬）：', '');
            if (kw && kw.trim()) location.href = buildSearchUrl(kw.trim());
        });

        panel.querySelectorAll('[data-jump]').forEach((btn) => {
            btn.addEventListener('click', () => { location.href = resolveCategoryUrl(btn.dataset.jump); });
        });

        panel.querySelector('#bn-btn-region').addEventListener('click', () => {
            const ids = REGION_DEFS.map((r) => r.id);
            cfg.regionFilter = ids[(ids.indexOf(cfg.regionFilter) + 1) % ids.length];
            saveCfg();
            applyRootFlags();
            showToast(`地區篩選：${getRegionLabel()}`);
        });

        panel.querySelector('#bn-btn-block-jpwest').addEventListener('click', () => {
            cfg.blockJpWest = !cfg.blockJpWest;
            saveCfg();
            applyRootFlags();
            showToast(cfg.blockJpWest ? '🚫 已開啟：排除日本AV與歐美' : '🌍 已關閉：顯示所有國家');
        });

        panel.querySelector('#bn-btn-orient').addEventListener('click', () => {
            const seq = ['all', 'landscape', 'portrait'];
            cfg.orientFilter = seq[(seq.indexOf(cfg.orientFilter) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            showToast(`方向篩選：${getOrientLabel()}`);
        });

        panel.querySelector('#bn-btn-inf').addEventListener('click', (e) => {
            cfg.infiniteScroll = !cfg.infiniteScroll;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.infiniteScroll);
            const bar = document.getElementById('bn-infinite-bar');
            if (bar) bar.style.display = cfg.infiniteScroll ? 'flex' : 'none';
            if (cfg.infiniteScroll && !infDone) loadNextPageOnSite(false);
        });

        panel.querySelector('#bn-btn-ads').addEventListener('click', (e) => {
            cfg.blockAds = !cfg.blockAds;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.blockAds);
            if (cfg.blockAds) cleanAdsOnPage();
        });
    }

    // ==================== 7. 啟動與監聽 ====================
    injectStyles();
    applyRootFlags();
    installAdHooks();

    function checkBottomAndLoad() {
        if (!cfg.infiniteScroll || infLoading || infDone || !infNextUrl || feedOpen) return;
        const bar = document.getElementById('bn-infinite-bar');
        if (bar) {
            const r = bar.getBoundingClientRect();
            if (r.top <= window.innerHeight + 900) {
                loadNextPageOnSite(false);
                return;
            }
        }
        const docH = Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
        if (window.innerHeight + window.scrollY >= docH - 900) {
            loadNextPageOnSite(false);
        }
    }

    function boot() {
        if (!document.body) { setTimeout(boot, 50); return; }
        createFloatingPanel();
        cleanAdsOnPage();
        enhanceCardsOnPage(false);
        setupInfiniteScroll();
        setInterval(cleanAdsOnPage, 1500);

        let scrollThrottle = null;
        const onScroll = () => {
            if (scrollThrottle) return;
            scrollThrottle = setTimeout(() => {
                scrollThrottle = null;
                checkBottomAndLoad();
            }, 180);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('touchmove', onScroll, { passive: true });

        let timer = null;
        const obs = new MutationObserver(() => {
            if (feedOpen) return;
            clearTimeout(timer);
            timer = setTimeout(() => {
                cleanAdsOnPage();
                enhanceCardsOnPage(false);
                setupInfiniteScroll();
            }, 350);
        });
        obs.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
})();
