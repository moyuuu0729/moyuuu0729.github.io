// ==UserScript==
// @name         91Porn 全能增強：去廣告 / 極簡列表 / 無限滾動 / 抖音模式 / 播放器強化
// @namespace    https://91porn.com/
// @version      1.8.2
// @description  徹底去除 91Porn 播放器與頁面廣告、4:3 封面零變形（單擊有聲預覽＋跑馬燈、雙擊進抖音模式）、滑到底部自動載入下一頁、抖音模式（拖動進度條即時預覽、橫豎屏篩選、11 大分類直選、過濾已看過）、假 IP 標頭＋背景自動倒數重送搜尋與播放器強化。
// @match        *://*.91porn.com/*
// @match        *://91porn.com/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @run-at       document-start
// @updateURL    https://moyuuu0729.github.io/91porn-plus.user.js
// @downloadURL  https://moyuuu0729.github.io/91porn-plus.user.js
// ==/UserScript==

(function () {
    'use strict';

    const CFG_KEY = 'p91_plus_cfg_v1';
    const WATCHED_KEY = 'p91_plus_watched_v1';
    const PROGRESS_KEY = 'p91_plus_progress_v1';

    const DEFAULT_CFG = {
        darkMode: true,
        cleanGrid: true,
        minimalCard: true,
        infiniteScroll: true,
        gridCols: 0,
        watchedMode: 'dim',
        blockAds: true,
        autoWidePlayer: true,
        playbackRate: 1.0,
        feedMuted: false,
        feedOrient: 'all', // 'all' | 'landscape' | 'portrait'
        feedHideWatched: false,
        blacklistWords: [],
        customHiddenSelectors: [],
        panelCollapsed: false
    };

    const FEED_CATEGORIES = [
        { id: 'current', label: '目前頁面', path: '' },
        { id: 'ori', label: '91原創', path: 'v.php?category=ori&viewtype=basic' },
        { id: 'hot', label: '当前最熱', path: 'v.php?category=hot&viewtype=basic' },
        { id: 'top', label: '本月最熱', path: 'v.php?category=top&viewtype=basic' },
        { id: 'long', label: '10分鐘以上', path: 'v.php?category=long&viewtype=basic' },
        { id: 'longer', label: '20分鐘以上', path: 'v.php?category=longer&viewtype=basic' },
        { id: 'tf', label: '本月收藏', path: 'v.php?category=tf&viewtype=basic' },
        { id: 'rf', label: '最近加精', path: 'v.php?category=rf&viewtype=basic' },
        { id: 'hd', label: '高清版', path: 'v.php?category=hd&viewtype=basic' },
        { id: 'top_last', label: '上月最熱', path: 'v.php?category=top&m=-1&viewtype=basic' },
        { id: 'md', label: '本月討論', path: 'v.php?category=md&viewtype=basic' },
        { id: 'mf', label: '收藏最多', path: 'v.php?category=mf&viewtype=basic' }
    ];

    const AD_DOMAIN_RE = /(?:exoclick|juicyads|trafficjunky|tsyndicate|realsrv|popads|adtng|adsco|onclickalgo|acscdn|twinrdsrv|stripchat|chaturbate|livejasmin|bongacams|doubleclick|googlesyndication)/i;

    let cfg = loadCfg();
    let watchedMap = loadJson(WATCHED_KEY, {});
    let progressMap = loadJson(PROGRESS_KEY, {});
    let adShieldUntil = 0;
    let lastAdToastTs = 0;
    let toastTimer = null;

    let pickerActive = false;
    let pickerLockedEl = null;
    let pickerHistoryStack = [];

    let infNextUrl = '';
    let infLoading = false;
    let infDone = false;
    let infLoadedPages = 1;
    let infObserver = null;
    const infVisitedUrls = new Set();

    let feedOpen = false;
    let feedItems = [];
    let feedIndex = 0;
    let feedClockTimer = null;
    let feedProgressTimer = null;
    let feedGoToSlide = null;
    let feedClockShowSeconds = false;
    let feedCurrentCat = 'current';
    let feedCatNextUrl = '';
    let feedCatLoading = false;
    const feedCatVisited = new Set();
    const streamCache = new Map();
    const hlsInstances = new Map();
    const orientCache = new Map();

    let activePreview = null;
    let searchSubmitting = false;
    let searchRetryTimer = null;
    let searchRetryToken = 0;
    const searchResultCache = new Map();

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
                } else {
                    finish('');
                }
            };
            img.onerror = () => {
                clearTimeout(timer);
                finish('');
            };
            img.src = url;
        });
    }

    function loadJson(key, fallback) {
        try {
            const raw = GM_getValue(key, null);
            if (!raw) return fallback;
            return typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch {
            return fallback;
        }
    }

    function saveJson(key, val) {
        try {
            GM_setValue(key, val);
        } catch {}
    }

    function loadCfg() {
        const saved = loadJson(CFG_KEY, {});
        return Object.assign({}, DEFAULT_CFG, saved, {
            blacklistWords: Array.isArray(saved.blacklistWords) ? saved.blacklistWords : [],
            customHiddenSelectors: Array.isArray(saved.customHiddenSelectors) ? saved.customHiddenSelectors : []
        });
    }

    function saveCfg() {
        saveJson(CFG_KEY, cfg);
    }

    function getPanelOrientText() {
        if (cfg.feedOrient === 'landscape') return '📺 只看橫屏';
        if (cfg.feedOrient === 'portrait') return '📱 只看豎屏';
        return '📐 全部方向';
    }

    // ==================== 1. 零閃爍樣式注入 ====================
    const BASE_CSS = `
        html[data-p91-ads="true"] #ad_header,
        html[data-p91-ads="true"] #ad_footer,
        html[data-p91-ads="true"] [id^="ad_"],
        html[data-p91-ads="true"] [id*="_ad_"],
        html[data-p91-ads="true"] [class*="ad_banner"],
        html[data-p91-ads="true"] [class*="adsbox"],
        html[data-p91-ads="true"] [class*="pause-ad"],
        html[data-p91-ads="true"] [id*="pause-ad"],
        html[data-p91-ads="true"] .ima-ad-container,
        html[data-p91-ads="true"] [class^="ima-"],
        html[data-p91-ads="true"] [class*=" ima-"],
        html[data-p91-ads="true"] [id*="ima_"],
        html[data-p91-ads="true"] .vjs-ad-control-bar,
        html[data-p91-ads="true"] .vjs-overlay,
        html[data-p91-ads="true"] ins,
        html[data-p91-ads="true"] iframe[src*="exoclick"],
        html[data-p91-ads="true"] iframe[src*="juicyads"],
        html[data-p91-ads="true"] iframe[src*="trafficjunky"],
        html[data-p91-ads="true"] iframe[src*="tsyndicate"],
        html[data-p91-ads="true"] iframe[src*="realsrv"],
        html[data-p91-ads="true"] iframe[src*="popads"],
        html[data-p91-ads="true"] iframe[src*="adtng"],
        html[data-p91-ads="true"] iframe[src*="adsco"],
        html[data-p91-ads="true"] .p91-ad-hidden {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            width: 0 !important;
            height: 0 !important;
            overflow: hidden !important;
            pointer-events: none !important;
        }

        html[data-p91-ads="true"] #player_one video,
        html[data-p91-ads="true"] .video-js video,
        html[data-p91-ads="true"] .vjs-control-bar,
        html[data-p91-ads="true"] .vjs-big-play-button {
            pointer-events: auto !important;
        }

        .p91-user-hidden {
            display: none !important;
        }

        html[data-p91-dark="true"],
        html[data-p91-dark="true"] body {
            background-color: #0d0f14 !important;
            color: #e5e7eb !important;
        }
        html[data-p91-dark="true"] .navbar,
        html[data-p91-dark="true"] .navbar-default,
        html[data-p91-dark="true"] .navbar-inverse,
        html[data-p91-dark="true"] .panel,
        html[data-p91-dark="true"] .panel-default,
        html[data-p91-dark="true"] .well,
        html[data-p91-dark="true"] .boxPart {
            background-color: #161922 !important;
            border-color: rgba(255, 255, 255, 0.09) !important;
            color: #e5e7eb !important;
        }
        html[data-p91-dark="true"] a {
            color: #93c5fd;
        }
        html[data-p91-dark="true"] a:hover {
            color: #bfdbfe;
        }
        html[data-p91-dark="true"] .form-control,
        html[data-p91-dark="true"] input[type="text"],
        html[data-p91-dark="true"] select {
            background-color: #0d0f14 !important;
            color: #f3f4f6 !important;
            border-color: rgba(255, 255, 255, 0.16) !important;
        }
        html[data-p91-dark="true"] .pagination > li > a,
        html[data-p91-dark="true"] .pagination > li > span,
        html[data-p91-dark="true"] .pagingnav a,
        html[data-p91-dark="true"] .paging a {
            background-color: #161922 !important;
            border-color: rgba(255, 255, 255, 0.12) !important;
            color: #e5e7eb !important;
        }

        html[data-p91-grid="true"] .p91-grid-row {
            display: grid !important;
            grid-template-columns: repeat(var(--p91-cols, 4), minmax(0, 1fr)) !important;
            gap: 12px !important;
            margin-left: 0 !important;
            margin-right: 0 !important;
        }
        html[data-p91-grid="true"] .p91-grid-row::before,
        html[data-p91-grid="true"] .p91-grid-row::after {
            display: none !important;
        }
        html[data-p91-grid="true"] .p91-grid-col {
            width: 100% !important;
            max-width: 100% !important;
            float: none !important;
            padding: 0 !important;
            margin: 0 !important;
            display: flex !important;
        }
        html[data-p91-grid="true"] .p91-card {
            width: 100% !important;
            margin: 0 !important;
            padding: 7px !important;
            border-radius: 12px !important;
            display: flex !important;
            flex-direction: column !important;
            justify-content: flex-start !important;
            text-align: left !important;
            transition: transform 0.16s ease, box-shadow 0.16s ease, opacity 0.2s ease !important;
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28) !important;
        }
        html[data-p91-grid="true"] .p91-card:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 22px rgba(0, 0, 0, 0.42) !important;
        }
        html[data-p91-grid="true"] .p91-card a {
            text-decoration: none !important;
        }

        .p91-thumb-link {
            display: block !important;
            width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            cursor: pointer !important;
        }
        .p91-thumb-box {
            position: relative !important;
            width: 100% !important;
            aspect-ratio: 4 / 3 !important;
            overflow: hidden !important;
            border-radius: 8px !important;
            background: #07080c !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
        }
        .p91-thumb-box img {
            width: 100% !important;
            height: 100% !important;
            max-width: 100% !important;
            max-height: 100% !important;
            object-fit: contain !important;
            object-position: center center !important;
            display: block !important;
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
        }

        /* 封面內嵌有聲預覽影片（橫屏不變形） */
        .p91-preview-video {
            position: absolute !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            object-fit: contain !important;
            object-position: center center !important;
            background: #000 !important;
            z-index: 6 !important;
            pointer-events: none !important;
        }
        .p91-preview-status {
            position: absolute !important;
            bottom: 6px !important;
            right: 6px !important;
            z-index: 14 !important;
            padding: 2px 7px !important;
            border-radius: 5px !important;
            background: rgba(236, 72, 153, 0.88) !important;
            color: #fff !important;
            font-size: 10.5px !important;
            font-weight: 700 !important;
            pointer-events: none !important;
        }
        .p91-card.p91-is-previewing .p91-thumb-box,
        .p91-drawer-item.p91-is-previewing {
            box-shadow: 0 0 0 2px #ec4899 !important;
        }

        /* 影片時長：左上角 */
        .p91-cover-dur {
            position: absolute;
            top: 6px;
            left: 6px;
            z-index: 13;
            padding: 2px 6px;
            border-radius: 5px;
            background: rgba(10, 12, 18, 0.85);
            color: #ffffff;
            font-size: 11px;
            font-weight: 700;
            line-height: 1.3;
            font-variant-numeric: tabular-nums;
            pointer-events: none;
        }

        /* 網站列表頁：橫豎屏徽章與過濾 */
        .p91-orient-badge {
            position: absolute;
            top: 6px;
            right: 6px;
            z-index: 13;
            padding: 2px 6px;
            border-radius: 5px;
            background: rgba(15, 17, 23, 0.82);
            border: 1px solid rgba(255, 255, 255, 0.18);
            color: #f3f4f6;
            font-size: 10.5px;
            font-weight: 700;
            pointer-events: none;
        }
        .p91-orient-badge.portrait {
            background: rgba(236, 72, 153, 0.88);
            border-color: transparent;
        }
        html[data-p91-orient="landscape"] .p91-grid-col:has(.p91-card:not([data-p91-orient="landscape"])),
        html[data-p91-orient="portrait"] .p91-grid-col:has(.p91-card:not([data-p91-orient="portrait"])),
        html[data-p91-orient="landscape"] .p91-card:not([data-p91-orient="landscape"]),
        html[data-p91-orient="portrait"] .p91-card:not([data-p91-orient="portrait"]) {
            display: none !important;
        }

        /* 標題置於封面下方：預設單行截斷，預覽且超寬時跑馬燈循環播放 */
        .p91-card-title {
            display: block !important;
            white-space: nowrap !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
            line-height: 1.45 !important;
            min-height: 1.45em !important;
            margin: 7px 2px 2px !important;
            font-size: 13.5px !important;
            font-weight: 600 !important;
            color: #1f2937 !important;
        }
        html[data-p91-dark="true"] .p91-card-title {
            color: #f3f4f6 !important;
        }
        .p91-card-title:hover {
            color: #a78bfa !important;
        }
        .p91-marquee-text {
            display: inline-block;
            white-space: nowrap;
        }
        .p91-is-previewing .p91-card-title,
        .p91-is-previewing .p91-drawer-caption {
            text-overflow: clip !important;
        }
        .p91-is-previewing .p91-marquee-active {
            padding-left: 100%;
            animation: p91-marquee var(--p91-marquee-dur, 8s) linear infinite;
        }
        @keyframes p91-marquee {
            0%   { transform: translateX(0); }
            100% { transform: translateX(-100%); }
        }

        html[data-p91-minimal="true"] .p91-card .p91-legacy-meta {
            display: none !important;
        }
        html[data-p91-minimal="false"] .p91-card .p91-legacy-meta {
            margin-top: 6px;
            font-size: 12px;
            color: #9ca3af;
        }

        /* 已看過徽章改至左下角，避免與左上角時長重疊 */
        .p91-watched-badge {
            position: absolute;
            bottom: 6px;
            left: 6px;
            z-index: 13;
            padding: 2px 7px;
            border-radius: 5px;
            background: rgba(16, 185, 129, 0.92);
            color: #fff;
            font-size: 11px;
            font-weight: 700;
            pointer-events: none;
            box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
        }
        html[data-p91-watched="dim"] .p91-card-watched {
            opacity: 0.45 !important;
            filter: grayscale(40%);
        }
        html[data-p91-watched="dim"] .p91-card-watched:hover,
        html[data-p91-watched="dim"] .p91-card-watched.p91-is-previewing {
            opacity: 0.96 !important;
            filter: none;
        }
        html[data-p91-watched="hide"] .p91-grid-col:has(.p91-card-watched),
        html[data-p91-watched="hide"] .p91-card-watched {
            display: none !important;
        }

        /* 搜尋背景自動倒數重送懸浮條 */
        #p91-search-retry-bar {
            position: fixed;
            top: calc(12px + env(safe-area-inset-top, 0px));
            left: 50%;
            transform: translateX(-50%);
            z-index: 2147483647;
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            justify-content: center;
            gap: 8px;
            max-width: min(560px, calc(100vw - 20px));
            padding: 9px 14px;
            border-radius: 14px;
            background: rgba(18, 21, 30, 0.96);
            border: 1px solid rgba(236, 72, 153, 0.65);
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.72);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 12.5px;
            font-weight: 700;
        }
        #p91-search-retry-text {
            font-variant-numeric: tabular-nums;
            line-height: 1.35;
        }

        #p91-infinite-bar {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            margin: 18px 0 28px;
            padding: 12px 16px;
            border-radius: 12px;
            background: rgba(22, 25, 34, 0.92);
            border: 1px solid rgba(139, 92, 246, 0.4);
            color: #e5e7eb;
            font-size: 13px;
            font-weight: 700;
            clear: both;
        }
        html[data-p91-infinite="true"] .pagination,
        html[data-p91-infinite="true"] .paging,
        html[data-p91-infinite="true"] .pagingnav {
            opacity: 0.4;
        }

        html[data-p91-wide="true"] #player_one,
        html[data-p91-wide="true"] .video-js {
            width: 100% !important;
            max-width: 100% !important;
            height: auto !important;
            aspect-ratio: 16 / 9 !important;
            border-radius: 10px !important;
            overflow: hidden !important;
        }
        html[data-p91-wide="true"] #player_one video,
        html[data-p91-wide="true"] .video-js video {
            width: 100% !important;
            height: 100% !important;
            object-fit: contain !important;
        }

        #p91-player-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin: 10px 0 14px;
            padding: 10px 12px;
            border-radius: 12px;
            background: #161922;
            border: 1px solid rgba(139, 92, 246, 0.35);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 12.5px;
        }
        .p91-pbar-group {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
        }
        .p91-pbtn {
            padding: 6px 10px;
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.07);
            color: #f3f4f6;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            line-height: 1.2;
            transition: background 0.15s, transform 0.1s;
        }
        .p91-pbtn:active {
            transform: scale(0.95);
        }
        .p91-pbtn.accent {
            background: linear-gradient(135deg, #8b5cf6, #ec4899);
            border-color: transparent;
            color: #fff;
        }
        .p91-pbtn.active {
            background: rgba(139, 92, 246, 0.32);
            border-color: #a78bfa;
            color: #fff;
        }

        #p91-seek-hud {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            z-index: 60;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(15, 17, 23, 0.85);
            border: 1px solid rgba(167, 139, 250, 0.5);
            color: #fff;
            font-size: 15px;
            font-weight: 800;
            font-variant-numeric: tabular-nums;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.15s ease;
        }
        #p91-seek-hud.show {
            opacity: 1;
        }
        html[data-p91-feed-active="true"] #p91-seek-hud {
            display: none !important;
        }
        #p91-player-clock {
            position: absolute;
            top: 10px;
            right: 12px;
            z-index: 55;
            padding: 3px 9px;
            border-radius: 999px;
            background: rgba(15, 17, 23, 0.62);
            border: 1px solid rgba(255, 255, 255, 0.16);
            color: rgba(255, 255, 255, 0.9);
            font-size: 12px;
            font-weight: 700;
            font-variant-numeric: tabular-nums;
            pointer-events: auto;
            cursor: pointer;
            user-select: none;
        }

        /* ==================== 抖音模式全螢幕沉浸視窗 ==================== */
        #p91-feed-overlay,
        #p91-feed-overlay *,
        #p91-feed-drawer,
        #p91-feed-drawer * {
            box-sizing: border-box !important;
        }
        #p91-feed-overlay {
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
        .p91-feed-track {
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
        .p91-feed-track.dragging {
            transition: none;
        }
        .p91-feed-slide {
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
        .p91-feed-poster {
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
        .p91-feed-video {
            position: relative;
            z-index: 2;
            width: 100%;
            height: 100%;
            max-height: 100%;
            object-fit: contain;
            background: transparent;
            pointer-events: none;
        }
        .p91-feed-video::-webkit-media-controls,
        .p91-feed-video::-webkit-media-controls-enclosure,
        .p91-feed-video::-webkit-media-controls-panel {
            display: none !important;
            opacity: 0 !important;
            pointer-events: none !important;
        }
        .p91-feed-status {
            position: absolute;
            top: 42%;
            left: 50%;
            transform: translate(-50%, -50%);
            z-index: 6;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(15, 17, 23, 0.88);
            border: 1px solid rgba(167, 139, 250, 0.5);
            color: #f3f4f6;
            font-size: 13px;
            font-weight: 700;
            pointer-events: none;
            text-align: center;
            max-width: 86vw;
        }
        .p91-feed-center-icon {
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
        .p91-feed-center-icon.show {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1);
        }

        /* 頂部工具列：支援左右滑動，完整顯示時鐘與所有篩選按鈕 */
        #p91-feed-topbar {
            position: fixed;
            top: calc(10px + env(safe-area-inset-top, 0px));
            left: 0;
            right: 0;
            z-index: 30;
            padding: 0 10px 4px;
            display: flex;
            align-items: center;
            justify-content: flex-start;
            gap: 6px;
            overflow-x: auto;
            overflow-y: hidden;
            -webkit-overflow-scrolling: touch;
            touch-action: pan-x;
            pointer-events: auto;
            scrollbar-width: none;
        }
        #p91-feed-topbar::-webkit-scrollbar {
            display: none;
        }
        .p91-fbtn {
            flex-shrink: 0;
            padding: 6px 10px;
            border-radius: 999px;
            background: rgba(15, 17, 23, 0.84);
            border: 1px solid rgba(255, 255, 255, 0.18);
            color: #f3f4f6;
            font-size: 11.5px;
            font-weight: 700;
            cursor: pointer;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            font-variant-numeric: tabular-nums;
            line-height: 1.2;
            white-space: nowrap;
        }
        .p91-fbtn.active {
            background: rgba(236, 72, 153, 0.38);
            border-color: #ec4899;
            color: #fff;
        }
        .p91-fbtn:active {
            transform: scale(0.95);
        }

        /* 分類選擇面板 */
        #p91-feed-cat-panel {
            position: fixed;
            top: calc(50px + env(safe-area-inset-top, 0px));
            left: 10px;
            right: 10px;
            z-index: 38;
            background: rgba(16, 19, 28, 0.96);
            border: 1px solid rgba(167, 139, 250, 0.45);
            border-radius: 14px;
            padding: 10px;
            display: none;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 6px;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.75);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            pointer-events: auto;
        }
        #p91-feed-cat-panel.open {
            display: grid;
        }
        .p91-cat-pill {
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
        .p91-cat-pill.active {
            background: linear-gradient(135deg, #8b5cf6, #ec4899);
            border-color: transparent;
            color: #fff;
        }

        #p91-feed-bottom-dock {
            position: fixed;
            left: 0;
            right: 0;
            bottom: 0;
            z-index: 28;
            padding: 16px 12px calc(10px + env(safe-area-inset-bottom, 0px));
            background: linear-gradient(to top, rgba(6, 8, 12, 0.96) 0%, rgba(6, 8, 12, 0.82) 72%, transparent 100%);
            display: flex;
            flex-direction: column;
            gap: 7px;
            pointer-events: auto;
        }
        #p91-feed-meta {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            font-size: 11.5px;
            font-weight: 700;
            color: #cbd5e1;
        }
        #p91-feed-title {
            font-size: 13.5px;
            font-weight: 700;
            color: #ffffff;
            line-height: 1.35;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .p91-feed-scrub-row {
            display: flex;
            align-items: center;
            gap: 8px;
            width: 100%;
        }
        #p91-feed-time {
            flex-shrink: 0;
            font-size: 11px;
            font-weight: 700;
            color: #e5e7eb;
            font-variant-numeric: tabular-nums;
            min-width: 82px;
            text-align: right;
        }
        #p91-feed-range {
            flex: 1;
            width: 100%;
            height: 6px;
            accent-color: #ec4899;
            cursor: pointer;
            margin: 0;
        }
        .p91-feed-ctrl-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            overflow-x: auto;
            touch-action: pan-x;
            scrollbar-width: none;
        }
        .p91-feed-ctrl-row::-webkit-scrollbar {
            display: none;
        }
        .p91-feed-ctrl-group {
            display: flex;
            align-items: center;
            gap: 5px;
            flex-shrink: 0;
        }
        .p91-fcbtn {
            padding: 5px 9px;
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.16);
            background: rgba(255, 255, 255, 0.08);
            color: #f3f4f6;
            font-size: 11.5px;
            font-weight: 700;
            cursor: pointer;
            line-height: 1.2;
            white-space: nowrap;
        }
        .p91-fcbtn.active {
            background: rgba(139, 92, 246, 0.35);
            border-color: #a78bfa;
            color: #fff;
        }
        .p91-fcbtn:active {
            transform: scale(0.95);
        }
        .p91-fcbtn.accent {
            background: linear-gradient(135deg, #8b5cf6, #ec4899);
            border-color: transparent;
            color: #fff;
        }

        #p91-feed-hud {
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
            font-variant-numeric: tabular-nums;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.14s ease;
            text-align: center;
            max-width: 86vw;
        }
        #p91-feed-hud.show {
            opacity: 1;
        }

        /* 選集抽屜：外層純 block 捲動容器 + 內層自然高度 Grid，4:3 封面零變形 */
        #p91-feed-drawer {
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            width: 100% !important;
            height: 100% !important;
            z-index: 2147483646 !important;
            background: rgba(5, 6, 8, 0.96) !important;
            color: #f3f4f6 !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
            display: none !important;
            overflow: hidden !important;
            pointer-events: auto !important;
        }
        #p91-feed-drawer.open {
            display: block !important;
        }
        .p91-drawer-head {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            height: calc(52px + env(safe-area-inset-top, 0px)) !important;
            padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px !important;
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            border-bottom: 1px solid rgba(255, 255, 255, 0.12) !important;
            background: rgba(10, 12, 18, 0.98) !important;
            font-size: 14px !important;
            font-weight: 800 !important;
            z-index: 3 !important;
        }
        .p91-drawer-scroll {
            position: absolute !important;
            top: calc(52px + env(safe-area-inset-top, 0px)) !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            display: block !important;
            overflow-y: auto !important;
            overflow-x: hidden !important;
            -webkit-overflow-scrolling: touch !important;
            overscroll-behavior: contain !important;
            touch-action: pan-y !important;
            padding: 10px 10px calc(40px + env(safe-area-inset-bottom, 0px)) !important;
        }
        .p91-drawer-grid {
            display: grid !important;
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            grid-auto-rows: max-content !important;
            gap: 10px !important;
            width: 100% !important;
            height: auto !important;
        }
        @media (min-width: 641px) {
            .p91-drawer-grid {
                grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
            }
        }
        .p91-drawer-item {
            position: relative !important;
            display: block !important;
            min-width: 0 !important;
            width: 100% !important;
            height: auto !important;
            border-radius: 8px !important;
            overflow: hidden !important;
            background: #141720 !important;
            border: 2px solid transparent !important;
            cursor: pointer !important;
        }
        .p91-drawer-item.active {
            border-color: #ec4899 !important;
        }
        .p91-drawer-thumb {
            position: relative !important;
            display: block !important;
            width: 100% !important;
            height: 0 !important;
            padding-bottom: 75% !important;
            background: #07080c !important;
            overflow: hidden !important;
        }
        .p91-drawer-thumb img {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: 100% !important;
            min-width: 0 !important;
            min-height: 0 !important;
            max-width: 100% !important;
            max-height: 100% !important;
            object-fit: contain !important;
            object-position: center center !important;
            display: block !important;
            margin: 0 !important;
            padding: 0 !important;
        }
        .p91-drawer-idx {
            position: absolute !important;
            top: 6px !important;
            right: 6px !important;
            z-index: 13 !important;
            padding: 1px 6px !important;
            border-radius: 4px !important;
            background: rgba(0, 0, 0, 0.78) !important;
            color: #fff !important;
            font-size: 10px !important;
            font-weight: 800 !important;
            pointer-events: none !important;
        }
        .p91-drawer-caption {
            display: block !important;
            padding: 6px !important;
            font-size: 11.5px !important;
            line-height: 1.4 !important;
            color: #e5e7eb !important;
            white-space: nowrap !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
            min-height: 1.4em !important;
        }
        .p91-drawer-footer {
            grid-column: 1 / -1 !important;
            display: block !important;
            width: 100% !important;
            text-align: center !important;
            padding: 12px 10px !important;
            font-size: 12.5px !important;
            font-weight: 700 !important;
            color: #f3f4f6 !important;
            background: rgba(236, 72, 153, 0.18) !important;
            border: 1px solid rgba(236, 72, 153, 0.5) !important;
            border-radius: 10px !important;
            margin-top: 4px !important;
            cursor: pointer !important;
        }

        #p91-float-panel {
            position: fixed;
            right: 12px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483640;
            width: min(320px, calc(100vw - 24px));
            border-radius: 16px;
            background: rgba(20, 23, 32, 0.95);
            border: 1px solid rgba(139, 92, 246, 0.5);
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 12.5px;
            overflow: hidden;
            user-select: none;
        }
        #p91-float-panel.collapsed {
            width: auto;
            border-radius: 999px;
        }
        #p91-float-panel.collapsed .p91-panel-body {
            display: none;
        }
        .p91-panel-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 12px;
            background: rgba(139, 92, 246, 0.16);
            cursor: grab;
            touch-action: none;
            font-weight: 800;
            font-size: 12.5px;
        }
        .p91-panel-body {
            padding: 10px 12px 12px;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .p91-panel-grid {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 6px;
        }
        .p91-toggle-btn {
            padding: 7px 8px;
            border-radius: 9px;
            border: 1px solid rgba(255, 255, 255, 0.12);
            background: rgba(255, 255, 255, 0.05);
            color: #d1d5db;
            font-size: 12px;
            font-weight: 700;
            text-align: center;
            cursor: pointer;
        }
        .p91-toggle-btn.on {
            background: rgba(139, 92, 246, 0.26);
            border-color: rgba(167, 139, 250, 0.7);
            color: #fff;
        }
        .p91-panel-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding-top: 6px;
            border-top: 1px solid rgba(255, 255, 255, 0.08);
        }

        #p91-picker-highlight {
            position: fixed;
            pointer-events: none;
            z-index: 2147483645;
            border: 2px dashed #ec4899;
            background: rgba(236, 72, 153, 0.18);
            border-radius: 6px;
            display: none;
        }
        #p91-picker-bar {
            position: fixed;
            top: calc(10px + env(safe-area-inset-top, 0px));
            left: 50%;
            transform: translateX(-50%);
            z-index: 2147483647;
            width: min(520px, calc(100vw - 20px));
            background: rgba(18, 20, 28, 0.96);
            border: 1px solid rgba(236, 72, 153, 0.65);
            border-radius: 14px;
            padding: 8px 12px 10px;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.7);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            display: none;
            flex-direction: column;
            gap: 8px;
            user-select: none;
        }
        #p91-picker-bar.open {
            display: flex;
        }
        #p91-picker-drag {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding-bottom: 5px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.1);
            cursor: grab;
            touch-action: none;
            font-size: 12px;
            font-weight: 700;
        }
        #p91-picker-info {
            font-size: 12px;
            color: #f9a8d4;
            word-break: break-all;
        }
        #p91-picker-btns {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
        }

        #p91-toast {
            position: fixed;
            left: 50%;
            bottom: calc(28px + env(safe-area-inset-bottom, 0px));
            transform: translateX(-50%);
            z-index: 2147483647;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(18, 20, 28, 0.95);
            border: 1px solid rgba(167, 139, 250, 0.6);
            color: #fff;
            font-size: 13px;
            font-weight: 700;
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.18s ease;
            max-width: 90vw;
            text-align: center;
        }
        #p91-toast.show {
            opacity: 1;
        }
    `;

    function injectBaseStyles() {
        if (typeof GM_addStyle === 'function') {
            GM_addStyle(BASE_CSS);
        } else {
            const st = document.createElement('style');
            st.textContent = BASE_CSS;
            (document.head || document.documentElement).appendChild(st);
        }
    }

    function applyRootFlags() {
        const root = document.documentElement;
        root.dataset.p91Dark = cfg.darkMode ? 'true' : 'false';
        root.dataset.p91Grid = cfg.cleanGrid ? 'true' : 'false';
        root.dataset.p91Minimal = cfg.minimalCard ? 'true' : 'false';
        root.dataset.p91Infinite = cfg.infiniteScroll ? 'true' : 'false';
        root.dataset.p91Ads = cfg.blockAds ? 'true' : 'false';
        root.dataset.p91Wide = cfg.autoWidePlayer ? 'true' : 'false';
        root.dataset.p91Watched = cfg.watchedMode;
        root.dataset.p91Orient = cfg.feedOrient || 'all';

        const cols = cfg.gridCols > 0
            ? cfg.gridCols
            : (window.innerWidth <= 640 ? 2 : (window.innerWidth <= 960 ? 3 : 4));
        root.style.setProperty('--p91-cols', String(cols));

        const panelOrientBtn = document.getElementById('p91-btn-orient');
        if (panelOrientBtn) {
            panelOrientBtn.textContent = getPanelOrientText();
            panelOrientBtn.classList.toggle('on', cfg.feedOrient !== 'all');
        }
    }

    function showToast(msg, durationMs = 2600) {
        if (!document.body) return;
        let el = document.getElementById('p91-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'p91-toast';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), durationMs);
    }

    function notifyAdBlocked(msg) {
        const now = Date.now();
        if (now - lastAdToastTs > 3500) {
            lastAdToastTs = now;
            showToast(msg);
        }
    }

    // ==================== 2. 早期彈窗、廣告腳本、假 IP 搜尋與背景自動倒數重送 ====================
    function isExternalAdUrl(rawUrl) {
        const str = String(rawUrl || '').trim();
        if (!str || str === 'about:blank' || str.startsWith('javascript:')) return true;
        if (str.startsWith('#') || str.startsWith('blob:') || str.startsWith('data:')) return false;
        try {
            const targetHost = new URL(str, location.origin).hostname;
            if (AD_DOMAIN_RE.test(targetHost)) return true;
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

            if (typeof win.open === 'function' && !win.__p91OpenHooked) {
                const origOpen = win.open.bind(win);
                win.open = function (url, target, features) {
                    if (cfg.blockAds && (Date.now() < adShieldUntil || isExternalAdUrl(url))) {
                        notifyAdBlocked('🛡️ 已攔截彈窗廣告');
                        return null;
                    }
                    return origOpen(url, target, features);
                };
                win.__p91OpenHooked = true;
            }

            if (win.HTMLAnchorElement && !win.HTMLAnchorElement.prototype.__p91ClickHooked) {
                const origClick = win.HTMLAnchorElement.prototype.click;
                win.HTMLAnchorElement.prototype.click = function (...args) {
                    if (cfg.blockAds && (this.target === '_blank' || Date.now() < adShieldUntil) && isExternalAdUrl(this.href)) {
                        notifyAdBlocked('🛡️ 已攔截背景跳轉廣告');
                        return;
                    }
                    return origClick.apply(this, args);
                };
                win.HTMLAnchorElement.prototype.__p91ClickHooked = true;
            }

            if (win.document && typeof win.document.createElement === 'function' && !win.document.__p91CreateHooked) {
                const origCreate = win.document.createElement.bind(win.document);
                win.document.createElement = function (tagName, options) {
                    const el = origCreate(tagName, options);
                    const tag = String(tagName || '').toLowerCase();
                    if (tag === 'script' || tag === 'iframe') {
                        const origSetAttr = el.setAttribute.bind(el);
                        el.setAttribute = function (name, val) {
                            if (cfg.blockAds && name.toLowerCase() === 'src' && AD_DOMAIN_RE.test(String(val))) {
                                return;
                            }
                            return origSetAttr(name, val);
                        };
                    }
                    return el;
                };
                win.document.__p91CreateHooked = true;
            }
        });

        const guardPlayerClick = (e) => {
            if (!cfg.blockAds || feedOpen) return;
            const target = e.target;
            if (!target || target.nodeType !== 1) return;
            if (target.closest('#p91-float-panel, #p91-picker-bar, #p91-player-bar, #p91-infinite-bar, #p91-search-retry-bar, #p91-feed-overlay, #p91-feed-drawer')) return;

            const playerBox = target.closest('#player_one, .video-js');
            if (playerBox) {
                adShieldUntil = Date.now() + 3000;

                const badLink = target.closest('a[href]');
                if (badLink && isExternalAdUrl(badLink.href)) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    badLink.remove();
                    notifyAdBlocked('🛡️ 已移除播放器廣告連結');
                    return;
                }

                const isLegitControl =
                    target.tagName === 'VIDEO' ||
                    Boolean(target.closest('.vjs-control-bar, .vjs-big-play-button, .vjs-menu, #p91-player-clock'));

                if (!isLegitControl) {
                    const cls = String(target.className || '');
                    if (/\bvjs-/.test(cls) && !/\bvjs-(?:ad-|overlay)/.test(cls)) return;
                    const cs = getComputedStyle(target);
                    const rect = target.getBoundingClientRect();
                    const pRect = playerBox.getBoundingClientRect();
                    const coversPlayer = pRect.width > 0 && rect.width >= pRect.width * 0.55 && rect.height >= pRect.height * 0.55;
                    if (coversPlayer && (cs.position === 'absolute' || cs.position === 'fixed')) {
                        e.preventDefault();
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        target.remove();
                        const v = playerBox.querySelector('video');
                        if (v && v.paused) v.play().catch(() => {});
                        notifyAdBlocked('🛡️ 已清除播放器透明廣告遮罩');
                        return;
                    }
                }
            }

            const extLink = target.closest('a[target="_blank"]');
            if (extLink && isExternalAdUrl(extLink.href)) {
                e.preventDefault();
                e.stopPropagation();
                extLink.classList.add('p91-ad-hidden');
                notifyAdBlocked('🛡️ 已阻擋外部廣告連結');
            }
        };

        ['pointerdown', 'mousedown', 'touchstart', 'click'].forEach((evt) => {
            window.addEventListener(evt, guardPlayerClick, true);
        });
    }

    function genRandomIp() {
        const firstPool = [1, 14, 23, 27, 36, 42, 45, 58, 59, 60, 61, 101, 103, 110, 111, 114, 116, 118, 120, 122, 125, 139, 150, 175, 180, 182, 183, 202, 203, 210, 211, 218, 220, 222];
        const a = firstPool[Math.floor(Math.random() * firstPool.length)];
        const b = Math.floor(Math.random() * 254) + 1;
        const c = Math.floor(Math.random() * 254) + 1;
        const d = Math.floor(Math.random() * 254) + 1;
        return `${a}.${b}.${c}.${d}`;
    }

    function getNonSessionCookieHeader() {
        return (document.cookie || '')
            .split(';')
            .map((part) => part.trim())
            .filter((part) => part && !/^PHPSESSID=/i.test(part))
            .join('; ');
    }

    function gmRequestFakeIp(url, method = 'GET', body = null) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                reject(new Error('GM_xmlhttpRequest unavailable'));
                return;
            }
            const fakeIp = genRandomIp();
            const headers = {
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Referer': location.href,
                'X-Forwarded-For': fakeIp,
                'X-Real-IP': fakeIp,
                'Client-IP': fakeIp
            };
            const filteredCookie = getNonSessionCookieHeader();
            if (filteredCookie) {
                headers['Cookie'] = filteredCookie;
            }
            if (method === 'POST') {
                headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
            }

            GM_xmlhttpRequest({
                method,
                url,
                data: body || undefined,
                headers,
                anonymous: true,
                timeout: 15000,
                onload: (res) => {
                    resolve({
                        status: res.status || 0,
                        finalUrl: res.finalUrl || url,
                        text: res.responseText || '',
                        fakeIp
                    });
                },
                onerror: () => reject(new Error('network_error')),
                ontimeout: () => reject(new Error('timeout'))
            });
        });
    }

    async function nativeFetchSearch(url, method = 'GET', body = null) {
        const init = {
            method,
            credentials: 'include'
        };
        if (method === 'POST') {
            init.headers = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' };
            init.body = body || '';
        }
        const res = await fetch(url, init);
        const text = await res.text();
        return {
            status: res.status || 0,
            finalUrl: res.url || url,
            text
        };
    }

    function analyzeSearchHtml(html, status) {
        const text = String(html || '');
        const isCfChallenge = status === 403 || status === 503 || /just a moment|cf-browser-verification|attention required|cloudflare/i.test(text);
        const doc = new DOMParser().parseFromString(text, 'text/html');
        const bodyText = (doc.body?.innerText || doc.body?.textContent || '').replace(/\s+/g, ' ');
        const hasVideos = Boolean(doc.querySelector('a[href*="view_video.php"] img'));
        const hitWait = /等待|秒[後后]再|too\s*fast|wait\s*\d+|十秒|10秒/i.test(bodyText);
        const needLogin = /(?:请登录|請登錄|请先登录|請先登錄|please\s*login|login\s*required)/i.test(bodyText) && !hasVideos;
        const secMatch = bodyText.match(/(\d{1,2})\s*秒/) || bodyText.match(/wait\s*(\d{1,2})/i);
        const waitSec = secMatch ? Math.max(2, Math.min(30, parseInt(secMatch[1], 10) + 1)) : 11;
        return { doc, isCfChallenge, hasVideos, hitWait, needLogin, waitSec };
    }

    function getCachedSearch(cacheKey) {
        const hit = searchResultCache.get(cacheKey);
        if (!hit) return null;
        if (Date.now() - hit.ts > 5 * 60 * 1000) {
            searchResultCache.delete(cacheKey);
            return null;
        }
        return hit;
    }

    function setCachedSearch(cacheKey, html, finalUrl) {
        if (!cacheKey || !html) return;
        searchResultCache.set(cacheKey, { html, finalUrl, ts: Date.now() });
        if (searchResultCache.size > 30) {
            const firstKey = searchResultCache.keys().next().value;
            if (firstKey) searchResultCache.delete(firstKey);
        }
    }

    function cancelSearchRetry() {
        searchRetryToken++;
        if (searchRetryTimer) {
            clearInterval(searchRetryTimer);
            searchRetryTimer = null;
        }
        document.getElementById('p91-search-retry-bar')?.remove();
    }

    function applySearchResultDocument(doc, targetUrl, pushHistory = true) {
        cancelSearchRetry();
        stopActivePreview();

        if (pushHistory && targetUrl) {
            try {
                const u = new URL(targetUrl, location.origin);
                if (u.origin === location.origin) {
                    history.pushState(null, '', u.pathname + u.search + u.hash);
                }
            } catch {}
        }

        if (doc.title) {
            document.title = doc.title;
        }

        if (infObserver) {
            try { infObserver.disconnect(); } catch {}
            infObserver = null;
        }
        infNextUrl = '';
        infLoading = false;
        infDone = false;
        infLoadedPages = 1;
        infVisitedUrls.clear();

        if (doc.body) {
            document.body.innerHTML = doc.body.innerHTML;
        }

        createFloatingPanel();
        cleanAdsOnPage();
        enhanceVideoCards();
        setupInfiniteScroll();
        applyCustomHiddenRules();
        window.scrollTo({ top: 0, behavior: 'instant' });
    }

    function scheduleSearchRetry(opts) {
        const {
            reqUrl,
            method = 'GET',
            postBody = null,
            queryLabel = '搜尋',
            waitSec = 11,
            pushHistory = true,
            cacheKey = '',
            attempt = 1,
            useNativeOnly = false
        } = opts;

        cancelSearchRetry();
        const myToken = searchRetryToken;
        let remain = Math.max(2, Number(waitSec) || 11);

        const bar = document.createElement('div');
        bar.id = 'p91-search-retry-bar';
        bar.innerHTML = `
            <span id="p91-search-retry-text"></span>
            <button type="button" id="p91-sr-now" class="p91-pbtn accent" style="padding:4px 9px;font-size:11.5px;">立即重試</button>
            <button type="button" id="p91-sr-cancel" class="p91-pbtn" style="padding:4px 9px;font-size:11.5px;">✕ 取消</button>
        `;
        document.body.appendChild(bar);

        const textEl = bar.querySelector('#p91-search-retry-text');
        const nowBtn = bar.querySelector('#p91-sr-now');
        const cancelBtn = bar.querySelector('#p91-sr-cancel');
        const shortLabel = queryLabel.length > 14 ? `${queryLabel.slice(0, 14)}…` : queryLabel;

        const updateLabel = () => {
            if (!textEl) return;
            textEl.textContent = `⏳ 搜尋「${shortLabel}」冷卻中，${remain} 秒後背景自動重送...`;
        };
        updateLabel();

        const runRetry = async () => {
            if (myToken !== searchRetryToken) return;
            if (searchRetryTimer) {
                clearInterval(searchRetryTimer);
                searchRetryTimer = null;
            }
            if (nowBtn) nowBtn.disabled = true;
            if (textEl) textEl.textContent = `🔄 正在背景重送搜尋「${shortLabel}」...`;

            try {
                let res = null;
                let parsed = null;

                if (!useNativeOnly && typeof GM_xmlhttpRequest === 'function') {
                    try {
                        res = await gmRequestFakeIp(reqUrl, method, postBody);
                        parsed = analyzeSearchHtml(res.text, res.status);
                    } catch {}
                }

                // 若假 IP 仍被擋、觸發防爬或需要登入，改以原站登入狀態 fetch 重送
                if (!parsed || parsed.isCfChallenge || parsed.needLogin || (parsed.hitWait && !parsed.hasVideos)) {
                    res = await nativeFetchSearch(reqUrl, method, postBody);
                    parsed = analyzeSearchHtml(res.text, res.status);
                }

                if (myToken !== searchRetryToken) return;

                if (parsed.hitWait && !parsed.hasVideos) {
                    if (attempt < 2) {
                        scheduleSearchRetry({
                            ...opts,
                            waitSec: parsed.waitSec,
                            attempt: attempt + 1,
                            useNativeOnly: true
                        });
                    } else {
                        cancelSearchRetry();
                        showToast('⚠️ 搜尋仍處於冷卻限制，請稍後再試', 3000);
                    }
                    return;
                }

                if (parsed.isCfChallenge || res.status < 200 || res.status >= 400) {
                    cancelSearchRetry();
                    showToast(`⚠️ 背景重送失敗 (HTTP ${res.status})`, 2800);
                    return;
                }

                if (cacheKey) setCachedSearch(cacheKey, res.text, res.finalUrl || reqUrl);
                applySearchResultDocument(parsed.doc, method === 'GET' ? (res.finalUrl || reqUrl) : '', pushHistory && method === 'GET');
                showToast(parsed.hasVideos ? `✅ 已自動載入「${shortLabel}」搜尋結果` : `✅ 搜尋「${shortLabel}」完成（無符合影片）`, 2800);
            } catch {
                if (myToken !== searchRetryToken) return;
                cancelSearchRetry();
                showToast('⚠️ 背景自動重送失敗，請手動再試', 2800);
            }
        };

        nowBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            runRetry();
        });
        cancelBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            cancelSearchRetry();
            showToast('已取消背景自動搜尋', 1800);
        });

        searchRetryTimer = setInterval(() => {
            if (myToken !== searchRetryToken) {
                clearInterval(searchRetryTimer);
                searchRetryTimer = null;
                return;
            }
            remain--;
            if (remain <= 0) {
                runRetry();
            } else {
                updateLabel();
            }
        }, 1000);
    }

    function installSearchInterceptor() {
        if (window.__p91SearchHooked) return;
        window.__p91SearchHooked = true;

        document.addEventListener('submit', async (e) => {
            if (feedOpen || pickerActive) return;
            const form = e.target;
            if (!form || form.tagName !== 'FORM') return;
            if (form.dataset.p91NativeSubmit === '1') {
                delete form.dataset.p91NativeSubmit;
                return;
            }

            const rawAction = form.getAttribute('action') || '';
            const isSearchForm = /search_result\.php|search\.php/i.test(rawAction) ||
                Boolean(form.querySelector('input[name="search_id"], input[name="search_key"]'));
            if (!isSearchForm) return;

            e.preventDefault();
            e.stopPropagation();
            if (searchSubmitting) return;
            searchSubmitting = true;
            cancelSearchRetry();

            const fallbackNativeSubmit = () => {
                form.dataset.p91NativeSubmit = '1';
                form.submit();
            };

            try {
                const method = (form.getAttribute('method') || 'GET').toUpperCase();
                const actionUrl = new URL(rawAction || location.href, location.href);
                const fd = new FormData(form);
                if (e.submitter && e.submitter.name) {
                    fd.append(e.submitter.name, e.submitter.value || '');
                }
                const params = new URLSearchParams();
                for (const [k, v] of fd.entries()) {
                    if (typeof v === 'string') params.append(k, v);
                }

                const queryLabel = (params.get('search_id') || params.get('search_key') || '搜尋').trim() || '搜尋';

                let reqUrl = actionUrl.href;
                let postBody = null;
                if (method === 'GET') {
                    actionUrl.search = params.toString();
                    reqUrl = actionUrl.href;
                } else {
                    postBody = params.toString();
                }

                const cacheKey = `${method}:${reqUrl}:${postBody || ''}`;
                const cached = getCachedSearch(cacheKey);
                if (cached) {
                    const cachedParsed = analyzeSearchHtml(cached.html, 200);
                    applySearchResultDocument(cachedParsed.doc, method === 'GET' ? cached.finalUrl : '', method === 'GET');
                    showToast(`⚡ 已從快取秒開「${queryLabel}」（免等待）`, 2200);
                    return;
                }

                showToast('🔍 嘗試以隨機假 IP 搜尋...', 2600);
                let res = null;
                let parsed = null;
                let usedFakeIp = false;

                if (typeof GM_xmlhttpRequest === 'function') {
                    try {
                        res = await gmRequestFakeIp(reqUrl, method, postBody);
                        parsed = analyzeSearchHtml(res.text, res.status);
                        usedFakeIp = true;
                    } catch {}
                }

                // 若假 IP 觸發防爬驗證或需要登入，改用原站 fetch 測試（才能抓到等待頁並啟用背景倒數）
                if (!parsed || parsed.isCfChallenge || parsed.needLogin || res.status < 200 || res.status >= 400) {
                    usedFakeIp = false;
                    res = await nativeFetchSearch(reqUrl, method, postBody);
                    parsed = analyzeSearchHtml(res.text, res.status);
                }

                if (parsed.isCfChallenge || res.status < 200 || res.status >= 400) {
                    showToast(`⚠️ 搜尋觸發驗證 (HTTP ${res.status})，改用原站送出`, 2800);
                    fallbackNativeSubmit();
                    return;
                }

                if (parsed.hitWait && !parsed.hasVideos) {
                    scheduleSearchRetry({
                        reqUrl,
                        method,
                        postBody,
                        queryLabel,
                        waitSec: parsed.waitSec,
                        pushHistory: true,
                        cacheKey,
                        attempt: 1,
                        useNativeOnly: !usedFakeIp
                    });
                    return;
                }

                setCachedSearch(cacheKey, res.text, res.finalUrl || reqUrl);
                applySearchResultDocument(parsed.doc, method === 'GET' ? (res.finalUrl || reqUrl) : '', method === 'GET');
                showToast(
                    parsed.hasVideos
                        ? (usedFakeIp ? '✅ 假 IP 繞過成功，已載入搜尋結果' : '✅ 已載入搜尋結果')
                        : '✅ 搜尋完成（無符合影片）',
                    2600
                );
            } catch (err) {
                console.warn('[91Porn+ Search] Request failed:', err);
                showToast('⚠️ 背景搜尋失敗，改用原站送出', 2400);
                fallbackNativeSubmit();
            } finally {
                searchSubmitting = false;
            }
        }, true);
    }

    function bypassSearchCooldown() {
        // 1. 解除搜尋表單與按鈕的前端 disabled / 冷卻狀態
        document.querySelectorAll('form[action*="search"] button, form[action*="search"] input[type="submit"], #search_form button, #search_form input[type="submit"]').forEach((btn) => {
            btn.disabled = false;
            btn.removeAttribute('disabled');
        });

        // 2. 若直接進入搜尋結果頁並撞到 10 秒等待頁，先試假 IP；仍受限則自動啟動背景倒數重送
        if (location.pathname.includes('search_result.php')) {
            const retryKey = `p91_search_retried:${location.href}`;
            const bodyText = document.body?.innerText || '';
            const hitWait = /等待|秒[後后]再|too\s*fast|wait\s*\d+|十秒|10秒/i.test(bodyText);
            const hasVideos = Boolean(document.querySelector('a[href*="view_video.php"] img'));

            if (hitWait && !hasVideos && !window.__p91SearchBypassRunning && !document.getElementById('p91-search-retry-bar') && sessionStorage.getItem(retryKey) !== '1') {
                window.__p91SearchBypassRunning = true;
                sessionStorage.setItem(retryKey, '1');
                const curParams = new URLSearchParams(location.search);
                const queryLabel = (curParams.get('search_id') || curParams.get('search_key') || '目前搜尋').trim() || '目前搜尋';
                const cacheKey = `GET:${location.href}:`;

                gmRequestFakeIp(location.href, 'GET')
                    .then((res) => {
                        const parsed = analyzeSearchHtml(res.text, res.status);
                        if (!parsed.isCfChallenge && parsed.hasVideos) {
                            setCachedSearch(cacheKey, res.text, res.finalUrl || location.href);
                            applySearchResultDocument(parsed.doc, location.href, false);
                            showToast('✅ 假 IP 繞過成功，已重載搜尋結果', 2600);
                        } else {
                            const secMatch = bodyText.match(/(\d{1,2})\s*秒/) || bodyText.match(/wait\s*(\d{1,2})/i);
                            const waitSec = secMatch ? Math.max(2, Math.min(30, parseInt(secMatch[1], 10) + 1)) : parsed.waitSec;
                            scheduleSearchRetry({
                                reqUrl: location.href,
                                method: 'GET',
                                postBody: null,
                                queryLabel,
                                waitSec,
                                pushHistory: false,
                                cacheKey,
                                attempt: 1,
                                useNativeOnly: parsed.isCfChallenge || parsed.needLogin
                            });
                        }
                    })
                    .catch(() => {
                        const secMatch = bodyText.match(/(\d{1,2})\s*秒/) || bodyText.match(/wait\s*(\d{1,2})/i);
                        const waitSec = secMatch ? Math.max(2, Math.min(30, parseInt(secMatch[1], 10) + 1)) : 11;
                        scheduleSearchRetry({
                            reqUrl: location.href,
                            method: 'GET',
                            postBody: null,
                            queryLabel,
                            waitSec,
                            pushHistory: false,
                            cacheKey,
                            attempt: 1,
                            useNativeOnly: true
                        });
                    })
                    .finally(() => {
                        window.__p91SearchBypassRunning = false;
                    });
            }
        }
    }

    // ==================== 3. DOM 廣告清理 ====================
    function isAdVideoElement(v, player) {
        if (!v) return false;
        if (v.closest('.ima-ad-container, [class^="ima-"], [class*=" ima-"], [class*="vast" i], [id*="vast" i]')) {
            return true;
        }
        const src = String(v.currentSrc || v.src || '');
        if (src && !src.startsWith('blob:') && (AD_DOMAIN_RE.test(src) || /(?:preroll|midroll|ad-i18n-dsp|vast|vpaid|advert)/i.test(src))) {
            return true;
        }
        if (player && (player.classList.contains('vjs-ad-playing') || player.classList.contains('vjs-ad-loading'))) {
            return true;
        }
        return false;
    }

    function applyCustomHiddenRules(forceReset = false) {
        if (forceReset) {
            document.querySelectorAll('.p91-user-hidden').forEach((el) => el.classList.remove('p91-user-hidden'));
        }
        cfg.customHiddenSelectors.forEach((sel) => {
            try {
                document.querySelectorAll(sel).forEach((el) => {
                    if (!el.classList.contains('p91-user-hidden') && !el.closest('#p91-float-panel, #p91-picker-bar, #p91-search-retry-bar, #p91-feed-overlay, #p91-feed-drawer')) {
                        el.classList.add('p91-user-hidden');
                    }
                });
            } catch {}
        });
    }

    function cleanAdsOnPage() {
        if (!cfg.blockAds || feedOpen || document.hidden) return;

        const player = document.querySelector('#player_one, .video-js');
        const mainVideo = player?.querySelector('video') || null;
        const inAdMode = Boolean(
            player && (
                player.classList.contains('vjs-ad-playing') ||
                player.classList.contains('vjs-ad-loading') ||
                player.querySelector('.ima-ad-container, [class*="vast" i]')
            )
        );
        const smoothlyPlayingMain = Boolean(mainVideo && !mainVideo.paused && !inAdMode && !isAdVideoElement(mainVideo, player));

        if (!smoothlyPlayingMain) {
            document.querySelectorAll('body > div, body > a, body > aside, body > section').forEach((el) => {
                if (el.id?.startsWith('p91-')) return;
                if (el.querySelector('video, #player_one, .navbar, .container')) return;
                const cs = getComputedStyle(el);
                if (cs.position === 'fixed') {
                    const z = parseInt(cs.zIndex, 10) || 0;
                    const rect = el.getBoundingClientRect();
                    if (z >= 40 && (rect.width >= window.innerWidth * 0.65 || rect.height <= 140)) {
                        el.remove();
                    }
                }
            });

            document.querySelectorAll('.well, .row > div, center, [align="center"]').forEach((box) => {
                if (box.classList.contains('p91-ad-hidden')) return;
                if (box.closest('#p91-float-panel, #p91-picker-bar, #p91-player-bar, #p91-infinite-bar, #p91-search-retry-bar, #p91-feed-overlay, #p91-feed-drawer')) return;
                if (box.querySelector('video, #player_one, a[href*="view_video.php"], a[href*="uprofile.php"], .pagination, .paging, .pagingnav')) return;

                const links = Array.from(box.querySelectorAll('a[href]'));
                if (links.length > 0 && links.every((a) => isExternalAdUrl(a.href))) {
                    box.classList.add('p91-ad-hidden');
                }
            });
        }

        if (player) {
            if (player.dataset.p91BubbleShield !== '1') {
                player.dataset.p91BubbleShield = '1';
                ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend'].forEach((evt) => {
                    player.addEventListener(evt, (e) => {
                        if (cfg.blockAds && !feedOpen) {
                            adShieldUntil = Date.now() + 3000;
                            e.stopPropagation();
                        }
                    }, false);
                });
            }

            player.querySelectorAll('iframe, ins, [class*="pause-ad"], [id*="pause-ad"], a[href]').forEach((el) => {
                if (el.id?.startsWith('p91-')) return;
                if (el.tagName === 'A' && !isExternalAdUrl(el.href)) return;
                el.remove();
            });

            if (!smoothlyPlayingMain) {
                const pRect = player.getBoundingClientRect();
                player.querySelectorAll('div, span').forEach((el) => {
                    if (el.id?.startsWith('p91-')) return;
                    if (el.closest('.vjs-control-bar, .vjs-menu, .ima-ad-container')) return;
                    if (el.querySelector('video, .vjs-control-bar')) return;
                    const cls = String(el.className || '');
                    if (/\bvjs-/.test(cls) && !/\bvjs-(?:ad-|overlay)/.test(cls)) return;
                    if (/\bima-/.test(cls)) return;

                    const cs = getComputedStyle(el);
                    if (cs.position !== 'absolute' && cs.position !== 'fixed') return;
                    const rect = el.getBoundingClientRect();
                    const covers = pRect.width > 0 && rect.width >= pRect.width * 0.6 && rect.height >= pRect.height * 0.6;
                    const isTransparent = Number(cs.opacity) <= 0.1 || cs.backgroundColor === 'transparent' || cs.backgroundColor === 'rgba(0, 0, 0, 0)';
                    if (covers && (isTransparent || !cls.includes('vjs-'))) {
                        el.remove();
                    }
                });
            }

            player.querySelectorAll('video').forEach((v) => {
                if (isAdVideoElement(v, player)) {
                    if (!v.muted) {
                        v.dataset.p91AdMuted = '1';
                        v.muted = true;
                    }
                    const now = Date.now();
                    if (
                        Number.isFinite(v.duration) &&
                        v.duration > 0 &&
                        !v.ended &&
                        v.currentTime < v.duration - 0.15 &&
                        now - Number(v.dataset.p91LastAdSkip || 0) > 600
                    ) {
                        v.dataset.p91LastAdSkip = String(now);
                        v.currentTime = v.duration;
                    }
                } else if (v.dataset.p91AdMuted === '1') {
                    v.muted = false;
                    delete v.dataset.p91AdMuted;
                }
            });

            if (inAdMode) {
                const adSkipSelectors = [
                    '.vast-skip-button',
                    '.videoAdUiSkipButton',
                    '[class*="skip-ad" i]',
                    '[class*="ad-skip" i]',
                    '[class*="skipad" i]',
                    '[id*="skip-ad" i]',
                    '[id*="ad-skip" i]',
                    '.ima-ad-container [class*="skip" i]',
                    '[class*="vast" i] [class*="skip" i]'
                ].join(', ');
                player.querySelectorAll(adSkipSelectors).forEach((btn) => {
                    if (btn.closest('.vjs-control-bar, .vjs-menu')) return;
                    const cls = String(btn.className || '');
                    if (/vjs-skip-(?:backward|forward)|seek/i.test(cls)) return;
                    if (btn.disabled || btn.classList.contains('vjs-hidden')) return;
                    const rect = btn.getBoundingClientRect();
                    if (rect.width <= 0 || rect.height <= 0) return;
                    const now = Date.now();
                    if (now - Number(btn.dataset.p91SkipTs || 0) < 1200) return;
                    btn.dataset.p91SkipTs = String(now);
                    if (typeof btn.click === 'function') btn.click();
                });
            }

            const mainCol = player.closest('[class*="col-md-8"], [class*="col-lg-8"], .col-sm-8');
            if (mainCol && mainCol.parentElement) {
                Array.from(mainCol.parentElement.children).forEach((sibling) => {
                    if (sibling !== mainCol && !sibling.classList.contains('p91-ad-hidden') && !sibling.querySelector('video')) {
                        sibling.classList.add('p91-ad-hidden');
                    }
                });
                if (cfg.autoWidePlayer && mainCol.dataset.p91WideApplied !== '1') {
                    mainCol.dataset.p91WideApplied = '1';
                    mainCol.style.width = '100%';
                    mainCol.style.maxWidth = '100%';
                    mainCol.style.flex = '0 0 100%';
                }
            }
        }
    }

    // ==================== 4. 列表卡片重構與封面有聲預覽 ====================
    function extractViewKey(href) {
        if (!href) return '';
        try {
            const u = new URL(href, location.origin);
            return u.searchParams.get('viewkey') || '';
        } catch {
            return '';
        }
    }

    function extractCardData(card, videoLink, img, baseUrl = location.href) {
        const fullText = (card.innerText || card.textContent || '').replace(/\s+/g, ' ').trim();
        let addedTime = '';

        card.querySelectorAll('span.info').forEach((span) => {
            const label = (span.textContent || '').trim();
            let nextText = '';
            let node = span.nextSibling;
            while (node) {
                if (node.nodeType === Node.TEXT_NODE) {
                    const t = node.textContent.replace(/\s+/g, ' ').trim();
                    if (t) {
                        nextText = t;
                        break;
                    }
                } else if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.tagName === 'BR' || node.classList.contains('info')) break;
                    const t = node.textContent.replace(/\s+/g, ' ').trim();
                    if (t) {
                        nextText = t;
                        break;
                    }
                }
                node = node.nextSibling;
            }

            if (/添加[时時][间間]/.test(label) && nextText) {
                addedTime = nextText;
            }
        });

        if (!addedTime) {
            const mTime = fullText.match(/添加[时時][间間]\s*[:：]\s*(.+?)(?=\s*(?:作者|查看|收藏|留言|積分|积分|$))/i);
            if (mTime && mTime[1]) addedTime = mTime[1].trim();
        }

        const durEl = card.querySelector('.duration, [class*="duration"]');
        const duration = durEl ? durEl.textContent.replace(/\s+/g, ' ').trim() : '';

        let title = '';
        const titleCandidate = card.querySelector('.video-title, [class*="video-title"], .title');
        if (titleCandidate && titleCandidate.textContent.trim()) {
            title = titleCandidate.textContent.replace(/\s+/g, ' ').trim();
        }
        if (!title) {
            for (const a of card.querySelectorAll('a[href*="view_video.php"]')) {
                const attrTitle = (a.getAttribute('title') || '').trim();
                if (attrTitle) {
                    title = attrTitle;
                    break;
                }
                const clone = a.cloneNode(true);
                clone.querySelectorAll('.duration, [class*="duration"], img, span.info').forEach((n) => n.remove());
                const txt = clone.textContent.replace(/\s+/g, ' ').trim();
                if (txt && txt.length > 1) {
                    title = txt;
                    break;
                }
            }
        }
        if (!title) {
            title = (img.getAttribute('alt') || img.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
        }

        let absHref = '';
        try {
            absHref = new URL(videoLink.getAttribute('href') || videoLink.href || '', baseUrl).href;
        } catch {
            absHref = videoLink.href || '';
        }

        let poster = img.getAttribute('src') || img.dataset.src || img.getAttribute('data-src') || img.dataset.original || '';
        if (poster) {
            try { poster = new URL(poster, baseUrl).href; } catch {}
        }

        return {
            vk: extractViewKey(absHref),
            href: absHref,
            poster,
            title: title || '未命名影片',
            addedTime,
            duration,
            fullTextLower: fullText.toLowerCase()
        };
    }

    function stopActivePreview() {
        if (!activePreview) return;
        const { box, card, video, hls, statusBadge } = activePreview;
        if (hls) {
            try { hls.destroy(); } catch {}
        }
        if (video) {
            try {
                video.pause();
                video.removeAttribute('src');
                video.load();
                video.remove();
            } catch {}
        }
        if (statusBadge) {
            try { statusBadge.remove(); } catch {}
        }
        if (box) delete box.dataset.p91Previewing;
        if (card) {
            card.classList.remove('p91-is-previewing');
            const mText = card.querySelector('.p91-marquee-active');
            if (mText) mText.classList.remove('p91-marquee-active');
        }
        activePreview = null;
    }

    async function startInlinePreview(thumbBox, containerEl, item) {
        stopActivePreview();
        thumbBox.dataset.p91Previewing = '1';
        containerEl.classList.add('p91-is-previewing');

        // 標題寬度超出封面時，啟用循環跑馬燈
        const titleWrap = containerEl.querySelector('.p91-card-title, .p91-drawer-caption');
        const titleSpan = titleWrap?.querySelector('.p91-marquee-text');
        if (titleWrap && titleSpan && titleSpan.scrollWidth > titleWrap.clientWidth) {
            const dur = Math.max(5, Math.round((titleSpan.scrollWidth + titleWrap.clientWidth) / 55));
            titleSpan.style.setProperty('--p91-marquee-dur', `${dur}s`);
            titleSpan.classList.add('p91-marquee-active');
        }

        const v = document.createElement('video');
        v.className = 'p91-preview-video';
        v.playsInline = true;
        v.setAttribute('webkit-playsinline', '');
        v.loop = true;
        v.muted = false;
        v.controls = false;
        v.preload = 'auto';

        const statusBadge = document.createElement('span');
        statusBadge.className = 'p91-preview-status';
        statusBadge.textContent = '⏳ 載入預覽...';

        thumbBox.append(v, statusBadge);

        const state = { box: thumbBox, card: containerEl, video: v, hls: null, statusBadge };
        activePreview = state;

        const playPreview = () => {
            if (activePreview !== state) return;
            v.muted = false;
            const p = v.play();
            if (p && typeof p.catch === 'function') {
                p.catch(() => {
                    if (activePreview !== state) return;
                    v.muted = true;
                    v.play().then(() => {
                        if (activePreview === state && statusBadge) {
                            statusBadge.textContent = '🔇 靜音預覽 · 再點進抖音';
                        }
                    }).catch(() => {});
                });
            }
        };

        v.addEventListener('playing', () => {
            if (activePreview === state && statusBadge) {
                statusBadge.textContent = v.muted ? '🔇 靜音預覽 · 再點進抖音' : '🔊 預覽中 · 再點進抖音';
            }
        });

        const streamUrl = await resolveVideoStreamUrl(item);
        if (activePreview !== state) return;
        if (!streamUrl) {
            statusBadge.textContent = '⚠️ 預覽載入失敗';
            return;
        }

        const isHls = /\.m3u8(?:\?|$)/i.test(streamUrl);
        if (isHls && !v.canPlayType('application/vnd.apple.mpegurl')) {
            const HlsLib = await ensureHlsLibrary();
            if (activePreview !== state) return;
            if (HlsLib && HlsLib.isSupported()) {
                const hls = new HlsLib({ enableWorker: true });
                state.hls = hls;
                hls.on(HlsLib.Events.MANIFEST_PARSED, playPreview);
                hls.on(HlsLib.Events.ERROR, (_evt, data) => {
                    if (data?.fatal && activePreview === state && statusBadge) {
                        statusBadge.textContent = '⚠️ 預覽無法播放';
                    }
                });
                hls.loadSource(streamUrl);
                hls.attachMedia(v);
                return;
            }
        }

        v.src = streamUrl;
        v.load();
        playPreview();
    }

    function enhanceVideoCards() {
        const videoLinks = document.querySelectorAll('a[href*="view_video.php"]');
        const processedRows = new Set();

        videoLinks.forEach((a) => {
            if (a.closest('#p91-float-panel, #p91-picker-bar, #p91-feed-overlay, #p91-feed-drawer')) return;
            const img = a.querySelector('img');
            if (!img) return;

            const card = a.closest('.well') || a.parentElement;
            if (!card) return;

            if (!img.getAttribute('src')) {
                const lazySrc = img.dataset.src || img.dataset.original || img.getAttribute('data-src');
                if (lazySrc) img.setAttribute('src', lazySrc);
            }

            const col = card.parentElement;
            const row = col?.parentElement;
            if (row && !row.classList.contains('p91-grid-col') && !row.parentElement?.closest('.p91-grid-row')) {
                if (!processedRows.has(row)) {
                    processedRows.add(row);
                    row.classList.add('p91-grid-row');
                }
                if (col) {
                    col.classList.add('p91-grid-col');
                }
            }

            card.classList.add('p91-card');

            if (card.dataset.p91Enhanced !== '1') {
                const data = extractCardData(card, a, img);
                card.dataset.p91Enhanced = '1';
                card.dataset.p91FullText = data.fullTextLower;
                card.dataset.p91Vk = data.vk;
                card.dataset.p91Href = data.href;
                card.dataset.p91Title = data.title;
                card.dataset.p91Poster = data.poster;
                card.dataset.p91AddedTime = data.addedTime;
                card.dataset.p91Duration = data.duration;

                const legacyWrap = document.createElement('div');
                legacyWrap.className = 'p91-legacy-meta';
                while (card.firstChild) {
                    legacyWrap.appendChild(card.firstChild);
                }

                const thumbLink = document.createElement('a');
                thumbLink.className = 'p91-thumb-link';
                thumbLink.href = data.href;
                thumbLink.title = data.title;

                const thumbBox = document.createElement('div');
                thumbBox.className = 'p91-thumb-box';
                img.removeAttribute('width');
                img.removeAttribute('height');
                img.style.removeProperty('width');
                img.style.removeProperty('height');
                thumbBox.appendChild(img);

                const applyOrient = (orient) => {
                    if (!orient) return;
                    card.dataset.p91Orient = orient;
                    let ob = thumbBox.querySelector('.p91-orient-badge');
                    if (!ob) {
                        ob = document.createElement('span');
                        ob.className = 'p91-orient-badge';
                        thumbBox.appendChild(ob);
                    }
                    ob.classList.toggle('portrait', orient === 'portrait');
                    ob.textContent = orient === 'portrait' ? '📱 豎屏' : '📺 橫屏';
                };
                if (img.complete && img.naturalWidth > 0) {
                    applyOrient(img.naturalWidth >= img.naturalHeight ? 'landscape' : 'portrait');
                } else {
                    img.loading = 'eager';
                    detectImageOrient(data.poster || img.src).then(applyOrient);
                }

                // 影片時間置於左上方（已移除幾小時前標籤）
                if (data.duration) {
                    const durBadge = document.createElement('span');
                    durBadge.className = 'p91-cover-dur';
                    durBadge.textContent = data.duration;
                    thumbBox.appendChild(durBadge);
                }
                thumbLink.appendChild(thumbBox);

                // 封面點擊：第一下有聲預覽＋跑馬燈，第二下進入抖音模式
                thumbLink.addEventListener('click', (e) => {
                    if (pickerActive) return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (thumbBox.dataset.p91Previewing === '1') {
                        stopActivePreview();
                        const items = collectFeedItemsFromPage();
                        const idx = items.findIndex((it) => (data.vk && it.vk === data.vk) || it.url === data.href);
                        openFeedMode(idx >= 0 ? idx : 0);
                    } else {
                        startInlinePreview(thumbBox, card, { vk: data.vk, url: data.href });
                    }
                });

                // 標題置於封面下方（已移除觀看數）
                const titleLink = document.createElement('a');
                titleLink.className = 'p91-card-title';
                titleLink.href = data.href;
                titleLink.title = data.title;

                const titleSpan = document.createElement('span');
                titleSpan.className = 'p91-marquee-text';
                titleSpan.textContent = data.title;
                titleLink.appendChild(titleSpan);

                card.append(thumbLink, titleLink, legacyWrap);
            }

            const fullText = card.dataset.p91FullText || '';
            const hitBlacklist = cfg.blacklistWords.some((w) => w && fullText.includes(w.toLowerCase()));
            card.style.display = hitBlacklist ? 'none' : '';

            const vk = card.dataset.p91Vk || extractViewKey(a.href);
            const thumbBox = card.querySelector('.p91-thumb-box');
            if (vk && watchedMap[vk]) {
                card.classList.add('p91-card-watched');
                if (thumbBox && !thumbBox.querySelector('.p91-watched-badge')) {
                    const badge = document.createElement('span');
                    badge.className = 'p91-watched-badge';
                    badge.textContent = '✓ 已看過';
                    thumbBox.appendChild(badge);
                }
            }
        });
    }

    // ==================== 5. 無限滾動 ====================
    function findNextPageUrl(doc, currentBaseUrl) {
        const pagContainers = Array.from(doc.querySelectorAll('.pagination, .paging, .pagingnav, [class*="paging"], [id*="paging"]'));
        const scopes = pagContainers.length > 0 ? pagContainers : [doc];

        for (const scope of scopes) {
            const currentNode = scope.querySelector('li.active, .current, span.current');
            if (currentNode) {
                const nextLi = currentNode.nextElementSibling;
                const nextLink = nextLi ? (nextLi.tagName === 'A' ? nextLi : nextLi.querySelector('a[href]')) : null;
                if (nextLink) {
                    const href = nextLink.getAttribute('href') || '';
                    if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
                        try {
                            return new URL(href, currentBaseUrl).href;
                        } catch {}
                    }
                }
            }

            for (const a of scope.querySelectorAll('a[href]')) {
                const txt = (a.textContent || '').trim();
                const href = a.getAttribute('href') || '';
                if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
                if (/^(?:»|›|>>|下一[页頁]|next)$/i.test(txt)) {
                    try {
                        return new URL(href, currentBaseUrl).href;
                    } catch {}
                }
            }
        }

        try {
            const curUrlObj = new URL(currentBaseUrl);
            const curPage = parseInt(curUrlObj.searchParams.get('page') || '1', 10) || 1;
            const targetPageStr = String(curPage + 1);

            for (const a of doc.querySelectorAll('a[href*="page="]')) {
                const rawHref = a.getAttribute('href') || '';
                if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) continue;
                const u = new URL(rawHref, currentBaseUrl);
                if (u.pathname === curUrlObj.pathname && u.searchParams.get('page') === targetPageStr) {
                    return u.href;
                }
            }
        } catch {}

        return '';
    }

    function updateInfiniteStatus(htmlText) {
        const bar = document.getElementById('p91-infinite-bar');
        if (!bar) return;
        bar.style.display = cfg.infiniteScroll ? 'flex' : 'none';
        bar.innerHTML = htmlText;
    }

    async function fetchPageHtmlForInfinite(targetUrl) {
        // 搜尋結果翻頁同步嘗試假 IP 請求，失敗再退回原站 fetch
        if (targetUrl.includes('search_result.php') && typeof GM_xmlhttpRequest === 'function') {
            try {
                const res = await gmRequestFakeIp(targetUrl, 'GET');
                if (res.status >= 200 && res.status < 400 && /view_video\.php/.test(res.text)) {
                    return res.text;
                }
            } catch {}
        }
        const res = await fetch(targetUrl, { credentials: 'include' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
    }

    async function loadNextPage(force = false) {
        if ((!cfg.infiniteScroll && !force) || infLoading || infDone) return false;
        if (!infNextUrl) {
            infNextUrl = findNextPageUrl(document, location.href);
        }
        if (!infNextUrl) {
            infDone = true;
            return false;
        }
        if (infVisitedUrls.has(infNextUrl)) {
            infDone = true;
            updateInfiniteStatus(`🏁 已載入全部內容（共 ${infLoadedPages} 頁）`);
            return false;
        }

        const targetUrl = infNextUrl;
        infLoading = true;
        updateInfiniteStatus(`⏳ 正在載入第 ${infLoadedPages + 1} 頁...`);

        try {
            const html = await fetchPageHtmlForInfinite(targetUrl);
            const doc = new DOMParser().parseFromString(html, 'text/html');

            const newLinks = Array.from(doc.querySelectorAll('a[href*="view_video.php"]')).filter((a) => a.querySelector('img'));
            const rows = Array.from(document.querySelectorAll('.p91-grid-row'))
                .filter((r) => !r.classList.contains('p91-grid-col') && !r.parentElement?.closest('.p91-grid-row'));
            const targetRow = rows[rows.length - 1];

            if (!targetRow || newLinks.length === 0) {
                infDone = true;
                updateInfiniteStatus(`🏁 已到底部，沒有更多影片了（共 ${infLoadedPages} 頁）`);
                return false;
            }

            const seenCards = new Set();
            let addedCount = 0;

            newLinks.forEach((a) => {
                const card = a.closest('.well') || a.parentElement;
                if (!card || seenCards.has(card)) return;
                seenCards.add(card);

                const importedCard = document.importNode(card, true);
                const wrap = document.createElement('div');
                wrap.className = 'p91-grid-col';
                wrap.appendChild(importedCard);
                targetRow.appendChild(wrap);
                addedCount++;
            });

            infVisitedUrls.add(targetUrl);
            infLoadedPages++;
            infNextUrl = findNextPageUrl(doc, targetUrl);

            cleanAdsOnPage();
            enhanceVideoCards();
            applyCustomHiddenRules();

            if (!infNextUrl || addedCount === 0 || infVisitedUrls.has(infNextUrl)) {
                infDone = true;
                updateInfiniteStatus(`🏁 已載入全部內容（共 ${infLoadedPages} 頁）`);
            } else {
                updateInfiniteStatus(`📄 已載入至第 ${infLoadedPages} 頁 · 繼續下滑自動載入`);
            }
            return addedCount > 0;
        } catch {
            updateInfiniteStatus(`⚠️ 第 ${infLoadedPages + 1} 頁載入失敗 <button type="button" id="p91-inf-retry" class="p91-pbtn accent" style="padding:3px 10px;">點擊重試</button>`);
            document.getElementById('p91-inf-retry')?.addEventListener('click', () => loadNextPage(false));
            return false;
        } finally {
            infLoading = false;
        }
    }

    function setupInfiniteScroll() {
        if (location.pathname.includes('view_video.php')) return;
        const rows = Array.from(document.querySelectorAll('.p91-grid-row'))
            .filter((r) => !r.classList.contains('p91-grid-col') && !r.parentElement?.closest('.p91-grid-row'));
        if (rows.length === 0) return;

        if (!infVisitedUrls.has(location.href)) {
            infVisitedUrls.add(location.href);
        }
        if (!infNextUrl && !infDone) {
            infNextUrl = findNextPageUrl(document, location.href);
        }

        let bar = document.getElementById('p91-infinite-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'p91-infinite-bar';
            const lastRow = rows[rows.length - 1];
            lastRow.insertAdjacentElement('afterend', bar);
        }

        if (!infNextUrl) {
            infDone = true;
            updateInfiniteStatus('🏁 目前僅此一頁內容');
            return;
        }

        if (!infLoading && !infDone) {
            updateInfiniteStatus('📄 下滑到底部自動載入下一頁');
        }

        if (!infObserver && 'IntersectionObserver' in window) {
            infObserver = new IntersectionObserver((entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    loadNextPage(false);
                }
            }, { rootMargin: '900px 0px' });
            infObserver.observe(bar);
        }
    }

    // ==================== 6. 播放頁強化 ====================
    function formatSec(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
    }

    function markVideoAsWatched(vk) {
        if (!vk) return;
        watchedMap[vk] = Date.now();
        const keys = Object.keys(watchedMap);
        if (keys.length > 1500) {
            keys.sort((a, b) => watchedMap[a] - watchedMap[b]).slice(0, keys.length - 1500).forEach((k) => delete watchedMap[k]);
        }
        saveJson(WATCHED_KEY, watchedMap);
    }

    function enhancePlayerPage() {
        if (feedOpen) return;

        const vk = extractViewKey(location.href);
        if (vk) markVideoAsWatched(vk);

        const nonFeedVideo = Array.from(document.querySelectorAll('video')).find(
            (v) => !v.closest('#p91-feed-overlay, #p91-feed-drawer') && !v.classList.contains('p91-preview-video')
        );
        const playerWrap = document.querySelector('#player_one, .video-js') || nonFeedVideo?.parentElement;
        const video = playerWrap?.querySelector('video:not(.p91-preview-video)') || nonFeedVideo;
        if (!playerWrap || !video || playerWrap.closest('#p91-feed-overlay, #p91-feed-drawer') || video.classList.contains('p91-preview-video')) return;

        if (getComputedStyle(playerWrap).position === 'static') {
            playerWrap.style.position = 'relative';
        }

        if (!video.dataset.p91Bound) {
            video.dataset.p91Bound = '1';
            video.playbackRate = cfg.playbackRate || 1.0;

            const tryResume = () => {
                if (!vk || video.dataset.p91Resumed === '1') return;
                if (isAdVideoElement(video, playerWrap)) return;
                const savedSec = Number(progressMap[vk] || 0);
                if (savedSec > 8 && Number.isFinite(video.duration) && savedSec < video.duration - 10) {
                    video.currentTime = savedSec;
                    video.dataset.p91Resumed = '1';
                    showToast(`🔖 已自動續播上次進度：${formatSec(savedSec)}`);
                }
            };
            video.addEventListener('loadedmetadata', tryResume);
            if (video.readyState >= 1) tryResume();

            let lastSaveTs = 0;
            video.addEventListener('timeupdate', () => {
                if (feedOpen || isAdVideoElement(video, playerWrap)) return;
                if (!vk || !Number.isFinite(video.duration) || video.duration <= 0) return;
                const now = Date.now();
                if (now - lastSaveTs < 3000) return;
                lastSaveTs = now;

                if (video.currentTime / video.duration >= 0.95) {
                    delete progressMap[vk];
                } else if (video.currentTime > 5) {
                    progressMap[vk] = Math.floor(video.currentTime);
                }
                saveJson(PROGRESS_KEY, progressMap);
            });
        }

        if (!document.getElementById('p91-player-clock')) {
            let showSec = false;
            const clock = document.createElement('div');
            clock.id = 'p91-player-clock';
            clock.title = '點擊切換顯示秒數';
            const tick = () => {
                const d = new Date();
                const hh = String(d.getHours()).padStart(2, '0');
                const mm = String(d.getMinutes()).padStart(2, '0');
                const ss = String(d.getSeconds()).padStart(2, '0');
                const txt = showSec ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
                if (clock.textContent !== txt) clock.textContent = txt;
            };
            clock.addEventListener('click', (e) => {
                e.stopPropagation();
                showSec = !showSec;
                tick();
            });
            tick();
            setInterval(tick, 1000);
            playerWrap.appendChild(clock);
        }

        if (!document.getElementById('p91-seek-hud')) {
            const hud = document.createElement('div');
            hud.id = 'p91-seek-hud';
            playerWrap.appendChild(hud);

            let touchStartX = 0;
            let touchStartY = 0;
            let startTime = 0;
            let swiping = false;

            playerWrap.addEventListener('touchstart', (e) => {
                if (feedOpen || e.touches.length !== 1 || e.target.closest('.vjs-control-bar')) return;
                touchStartX = e.touches[0].clientX;
                touchStartY = e.touches[0].clientY;
                startTime = video.currentTime || 0;
                swiping = false;
            }, { passive: true });

            playerWrap.addEventListener('touchmove', (e) => {
                if (feedOpen || e.touches.length !== 1 || !Number.isFinite(video.duration)) return;
                const dx = e.touches[0].clientX - touchStartX;
                const dy = e.touches[0].clientY - touchStartY;
                if (!swiping && Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.3) {
                    swiping = true;
                }
                if (swiping) {
                    const deltaSec = Math.round((dx / Math.max(240, playerWrap.clientWidth)) * 90);
                    const preview = Math.max(0, Math.min(video.duration, startTime + deltaSec));
                    hud.textContent = `${deltaSec >= 0 ? '⏩ +' : '⏪ '}${deltaSec}s (${formatSec(preview)})`;
                    hud.classList.add('show');
                }
            }, { passive: true });

            playerWrap.addEventListener('touchend', (e) => {
                if (!swiping) return;
                swiping = false;
                hud.classList.remove('show');
                if (feedOpen) return;
                const dx = (e.changedTouches[0]?.clientX || touchStartX) - touchStartX;
                const deltaSec = Math.round((dx / Math.max(240, playerWrap.clientWidth)) * 90);
                if (Math.abs(deltaSec) >= 2 && Number.isFinite(video.duration)) {
                    video.currentTime = Math.max(0, Math.min(video.duration, startTime + deltaSec));
                }
            }, { passive: true });
        }

        if (!document.getElementById('p91-player-bar')) {
            const bar = document.createElement('div');
            bar.id = 'p91-player-bar';
            const speeds = [0.75, 1.0, 1.25, 1.5, 2.0];

            bar.innerHTML = `
                <div class="p91-pbar-group">
                    <button type="button" class="p91-pbtn" data-seek="-10">⏪ -10s</button>
                    <button type="button" class="p91-pbtn" data-seek="-5">◀ -5s</button>
                    <button type="button" class="p91-pbtn accent" id="p91-pb-play">⏯ 播放/暫停</button>
                    <button type="button" class="p91-pbtn" data-seek="5">+5s ▶</button>
                    <button type="button" class="p91-pbtn" data-seek="10">+10s ⏩</button>
                </div>
                <div class="p91-pbar-group">
                    ${speeds.map((sp) => `<button type="button" class="p91-pbtn p91-sp-btn ${cfg.playbackRate === sp ? 'active' : ''}" data-speed="${sp}">${sp}x</button>`).join('')}
                    <button type="button" class="p91-pbtn" id="p91-pb-pip">🖼️ 畫中畫</button>
                    <button type="button" class="p91-pbtn" id="p91-pb-fs">⛶ 全螢幕</button>
                </div>
            `;

            playerWrap.insertAdjacentElement('afterend', bar);

            bar.querySelectorAll('[data-seek]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const sec = Number(btn.dataset.seek);
                    if (Number.isFinite(video.duration)) {
                        video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + sec));
                        showToast(sec > 0 ? `⏩ 快進 +${sec} 秒` : `⏪ 倒退 ${sec} 秒`);
                    }
                });
            });

            bar.querySelector('#p91-pb-play').addEventListener('click', () => {
                if (video.paused) video.play().catch(() => {});
                else video.pause();
            });

            bar.querySelectorAll('.p91-sp-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const sp = Number(btn.dataset.speed);
                    cfg.playbackRate = sp;
                    saveCfg();
                    video.playbackRate = sp;
                    bar.querySelectorAll('.p91-sp-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === sp));
                    showToast(`⚡ 播放速度：${sp}x`);
                });
            });

            bar.querySelector('#p91-pb-pip').addEventListener('click', async () => {
                try {
                    if (document.pictureInPictureElement) await document.exitPictureInPicture();
                    else if (video.requestPictureInPicture) await video.requestPictureInPicture();
                } catch {
                    showToast('⚠️ 目前瀏覽器不支援畫中畫');
                }
            });

            bar.querySelector('#p91-pb-fs').addEventListener('click', () => {
                const target = document.fullscreenElement ? document : playerWrap;
                if (document.fullscreenElement) {
                    document.exitFullscreen().catch(() => {});
                } else if (target.requestFullscreen) {
                    target.requestFullscreen().catch(() => {});
                } else if (video.webkitEnterFullscreen) {
                    video.webkitEnterFullscreen();
                }
            });
        }
    }

    // ==================== 7. 抖音模式 ====================
    function shouldFilterFeedItem(item) {
        if (!item) return true;
        if (cfg.feedHideWatched && item.vk && watchedMap[item.vk]) return true;
        if (cfg.feedOrient !== 'all' && item.orient && item.orient !== cfg.feedOrient) return true;
        const txt = (item.title || '').toLowerCase();
        if (cfg.blacklistWords.some((w) => w && txt.includes(w.toLowerCase()))) return true;
        return false;
    }

    function collectFeedItemsFromPage() {
        const list = [];
        const seen = new Set();

        const curVk = extractViewKey(location.href);
        if (curVk && location.pathname.includes('view_video.php')) {
            const curVideo = document.querySelector('#player_one video, .video-js video, video:not(.p91-preview-video)');
            const curSrc = curVideo?.currentSrc || curVideo?.src || '';
            if (curSrc && !curSrc.startsWith('blob:') && !AD_DOMAIN_RE.test(curSrc) && !/ad-i18n-dsp|preroll/i.test(curSrc)) {
                streamCache.set(curVk, curSrc);
            }
            const h1 = document.querySelector('h4, h3, .login_register_header, title');
            seen.add(curVk);
            list.push({
                vk: curVk,
                url: location.href,
                title: (h1?.textContent || document.title || '目前播放影片').replace(/\s+/g, ' ').trim(),
                poster: curVideo?.poster || '',
                addedTime: '本頁影片',
                duration: '',
                orient: ''
            });
        }

        document.querySelectorAll('.p91-card').forEach((card) => {
            if (card.style.display === 'none' || card.classList.contains('p91-user-hidden')) return;
            const url = card.dataset.p91Href || card.querySelector('a[href*="view_video.php"]')?.href || '';
            const vk = card.dataset.p91Vk || extractViewKey(url);
            if (!url || (vk && seen.has(vk))) return;

            const item = {
                vk,
                url,
                title: card.dataset.p91Title || '未命名影片',
                poster: card.dataset.p91Poster || card.querySelector('img')?.src || '',
                addedTime: card.dataset.p91AddedTime || '',
                duration: card.dataset.p91Duration || '',
                orient: card.dataset.p91Orient || ''
            };
            if (shouldFilterFeedItem(item)) return;
            if (vk) seen.add(vk);
            list.push(item);
        });

        return list;
    }

    async function fetchFeedCategoryPage(targetUrl, existingVks = new Set()) {
        const items = [];
        let nextUrl = '';
        try {
            const res = await fetch(targetUrl, { credentials: 'include' });
            if (!res.ok) return { items, nextUrl };
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            nextUrl = findNextPageUrl(doc, targetUrl);

            const seenCards = new Set();
            doc.querySelectorAll('a[href*="view_video.php"]').forEach((a) => {
                const img = a.querySelector('img');
                if (!img) return;
                const card = a.closest('.well') || a.parentElement;
                if (!card || seenCards.has(card)) return;
                seenCards.add(card);

                const data = extractCardData(card, a, img, targetUrl);
                if (!data.href || (data.vk && existingVks.has(data.vk))) return;
                const item = {
                    vk: data.vk,
                    url: data.href,
                    title: data.title,
                    poster: data.poster,
                    addedTime: data.addedTime,
                    duration: data.duration,
                    orient: ''
                };
                if (shouldFilterFeedItem(item)) return;
                if (data.vk) existingVks.add(data.vk);
                items.push(item);
            });
        } catch {}

        if (cfg.feedOrient !== 'all' && items.length > 0) {
            await Promise.all(items.map(async (it) => {
                it.orient = await detectImageOrient(it.poster);
            }));
            const filtered = items.filter((it) => it.orient === cfg.feedOrient);
            return { items: filtered, nextUrl };
        }
        return { items, nextUrl };
    }

    function ensureHlsLibrary() {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (window.Hls || pageWin?.Hls) return Promise.resolve(window.Hls || pageWin.Hls);

        return new Promise((resolve) => {
            const existing = document.getElementById('p91-hls-lib');
            if (existing) {
                existing.addEventListener('load', () => resolve(window.Hls || pageWin?.Hls || null), { once: true });
                return;
            }
            const sc = document.createElement('script');
            sc.id = 'p91-hls-lib';
            sc.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
            sc.onload = () => resolve(window.Hls || pageWin?.Hls || null);
            sc.onerror = () => resolve(null);
            (document.head || document.documentElement).appendChild(sc);
        });
    }

    function decodeEncodedStreamsFromHtml(html) {
        const found = [];
        const pushIfValid = (raw) => {
            if (!raw) return;
            const clean = String(raw)
                .replace(/\\u002F/gi, '/')
                .replace(/\\\//g, '/')
                .replace(/&amp;/g, '&')
                .trim();
            if (/^https?:\/\/.+/i.test(clean) && !AD_DOMAIN_RE.test(clean) && !/ad-i18n-dsp|preroll/i.test(clean) && !found.includes(clean)) {
                found.push(clean);
            }
        };

        const encRegex = /strencode2\(\s*["'`]([^"'`]+)["'`]\s*\)/gi;
        let m;
        while ((m = encRegex.exec(html)) !== null) {
            const inner = m[1];
            try {
                const uriDec = decodeURIComponent(inner);
                const srcMatch = uriDec.match(/src=['"]([^'"]+)['"]/i) || uriDec.match(/(https?:\/\/[^\s"'<>]+)/i);
                if (srcMatch && srcMatch[1]) pushIfValid(srcMatch[1]);
            } catch {}

            try {
                const b64Dec = decodeURIComponent(atob(inner));
                const srcMatch = b64Dec.match(/src=['"]([^'"]+)['"]/i) || b64Dec.match(/(https?:\/\/[^\s"'<>]+)/i);
                if (srcMatch && srcMatch[1]) pushIfValid(srcMatch[1]);
            } catch {}
        }

        const directMatches = html.match(/https?:\/\/[^"'\\\s<>]+\.(?:mp4|m3u8)(?:\?[^"'\\\s<>]*)?/gi) || [];
        directMatches.forEach((u) => pushIfValid(u));

        const b64Regex = /(?:atob\(|["'])([A-Za-z0-9+/=]{24,})(?:["']|\))/g;
        while ((m = b64Regex.exec(html)) !== null) {
            try {
                const raw = atob(m[1]);
                const urlM = raw.match(/https?:\/\/[^\s"'<>]+\.(?:mp4|m3u8)(?:\?[^\s"'<>]*)?/i);
                if (urlM && urlM[0]) pushIfValid(urlM[0]);
            } catch {}
        }

        return found;
    }

    async function resolveVideoStreamUrl(item) {
        const cacheKey = item.vk || item.url;
        if (streamCache.has(cacheKey)) {
            return streamCache.get(cacheKey);
        }

        try {
            const res = await fetch(item.url, { credentials: 'include' });
            if (!res.ok) return '';
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');

            const domEl = doc.querySelector('#player_one source[src], video source[src], video[src]');
            const domSrc = domEl?.getAttribute('src') || '';
            if (domSrc && !domSrc.startsWith('blob:') && !AD_DOMAIN_RE.test(domSrc) && !/ad-i18n-dsp|preroll/i.test(domSrc)) {
                const abs = new URL(domSrc, item.url).href;
                streamCache.set(cacheKey, abs);
                return abs;
            }

            const decodedList = decodeEncodedStreamsFromHtml(html);
            if (decodedList.length > 0) {
                const abs = new URL(decodedList[0], item.url).href;
                streamCache.set(cacheKey, abs);
                return abs;
            }
        } catch {}

        return '';
    }

    async function attachStreamToVideo(videoEl, streamUrl, slideIdx, onReadyPlay) {
        if (!videoEl || !streamUrl) return 'none';
        videoEl.controls = false;
        videoEl.removeAttribute('controls');

        if (hlsInstances.has(slideIdx)) {
            try { hlsInstances.get(slideIdx).destroy(); } catch {}
            hlsInstances.delete(slideIdx);
        }

        const isHls = /\.m3u8(?:\?|$)/i.test(streamUrl);
        if (isHls && !videoEl.canPlayType('application/vnd.apple.mpegurl')) {
            const HlsLib = await ensureHlsLibrary();
            if (HlsLib && HlsLib.isSupported()) {
                const hls = new HlsLib({ enableWorker: true });
                hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
                    if (feedOpen && slideIdx === feedIndex && typeof onReadyPlay === 'function') {
                        onReadyPlay(videoEl);
                    }
                });
                hls.on(HlsLib.Events.ERROR, (_evt, data) => {
                    if (data?.fatal && feedOpen && slideIdx === feedIndex) {
                        const st = videoEl.closest('.p91-feed-slide')?.querySelector('.p91-feed-status');
                        if (st) {
                            st.textContent = '⚠️ 串流無法播放，請上滑看下一部';
                            st.style.display = 'block';
                        }
                    }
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

    function updateFeedClockText() {
        const el = document.getElementById('p91-feed-clock');
        if (!el) return;
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');
        el.textContent = feedClockShowSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
    }

    function startFeedClock() {
        stopFeedClock();
        updateFeedClockText();
        feedClockTimer = setInterval(() => {
            if (!feedOpen) {
                stopFeedClock();
                return;
            }
            if (!document.hidden) updateFeedClockText();
        }, 1000);
    }

    function stopFeedClock() {
        if (feedClockTimer) {
            clearInterval(feedClockTimer);
            feedClockTimer = null;
        }
    }

    function openFeedMode(startIdx = 0) {
        if (feedOpen) return;
        stopActivePreview();
        enhanceVideoCards();
        feedCurrentCat = 'current';
        feedCatNextUrl = '';
        feedCatVisited.clear();
        feedItems = collectFeedItemsFromPage();

        document.querySelectorAll('video').forEach((v) => {
            try { v.pause(); } catch {}
        });

        feedOpen = true;
        feedIndex = Math.max(0, Math.min(startIdx, Math.max(0, feedItems.length - 1)));
        document.documentElement.dataset.p91FeedActive = 'true';
        document.documentElement.style.overflow = 'hidden';
        document.getElementById('p91-seek-hud')?.classList.remove('show');

        const orientLabels = { all: '📐 全部', landscape: '📺 橫屏', portrait: '📱 豎屏' };
        const getCatLabel = (id) => FEED_CATEGORIES.find((c) => c.id === id)?.label || '分類';

        const overlay = document.createElement('div');
        overlay.id = 'p91-feed-overlay';
        overlay.innerHTML = `
            <div id="p91-feed-topbar">
                <button type="button" id="p91-feed-close" class="p91-fbtn">✕ 退出</button>
                <button type="button" id="p91-feed-cat-btn" class="p91-fbtn">📂 ${getCatLabel(feedCurrentCat)}</button>
                <button type="button" id="p91-feed-orient-btn" class="p91-fbtn ${cfg.feedOrient !== 'all' ? 'active' : ''}">${orientLabels[cfg.feedOrient] || '📐 全部'}</button>
                <button type="button" id="p91-feed-watched-btn" class="p91-fbtn ${cfg.feedHideWatched ? 'active' : ''}">${cfg.feedHideWatched ? '🙈 濾已看' : '👁️ 含已看'}</button>
                <button type="button" id="p91-feed-drawer-btn" class="p91-fbtn">☰ 選集</button>
                <span id="p91-feed-counter" class="p91-fbtn">${feedItems.length ? `${feedIndex + 1} / ${feedItems.length}` : '0 / 0'}</span>
                <button type="button" id="p91-feed-clock" class="p91-fbtn" title="點擊切換顯示秒數">00:00</button>
            </div>
            <div id="p91-feed-cat-panel">
                ${FEED_CATEGORIES.map((c) => `<button type="button" class="p91-cat-pill ${c.id === feedCurrentCat ? 'active' : ''}" data-cat="${c.id}">${c.label}</button>`).join('')}
            </div>
            <div id="p91-feed-track" class="p91-feed-track"></div>
            <div id="p91-feed-bottom-dock">
                <div id="p91-feed-meta"></div>
                <div id="p91-feed-title"></div>
                <div class="p91-feed-scrub-row">
                    <input type="range" id="p91-feed-range" min="0" max="1000" value="0" />
                    <span id="p91-feed-time">00:00 / 00:00</span>
                </div>
                <div class="p91-feed-ctrl-row">
                    <div class="p91-feed-ctrl-group">
                        <button type="button" class="p91-fcbtn" data-fseek="-10">⏪ -10s</button>
                        <button type="button" class="p91-fcbtn accent" id="p91-fc-play">⏯ 播放</button>
                        <button type="button" class="p91-fcbtn" data-fseek="10">+10s ⏩</button>
                    </div>
                    <div class="p91-feed-ctrl-group">
                        <button type="button" class="p91-fcbtn" id="p91-fc-speed">${cfg.playbackRate}x</button>
                        <button type="button" class="p91-fcbtn" id="p91-fc-mute">${cfg.feedMuted ? '🔇 靜音' : '🔊 有聲'}</button>
                        <button type="button" class="p91-fcbtn" id="p91-fc-fs">⛶ 全螢幕</button>
                    </div>
                </div>
            </div>
            <div id="p91-feed-hud"></div>
        `;
        document.body.appendChild(overlay);

        // 選集抽屜獨立掛載於 body
        document.getElementById('p91-feed-drawer')?.remove();
        const drawerEl = document.createElement('div');
        drawerEl.id = 'p91-feed-drawer';
        drawerEl.innerHTML = `
            <div class="p91-drawer-head">
                <span id="p91-drawer-title">播放選集 (${feedItems.length})</span>
                <button type="button" id="p91-drawer-close" class="p91-fbtn">✕ 關閉</button>
            </div>
            <div id="p91-drawer-scroll" class="p91-drawer-scroll">
                <div id="p91-drawer-grid" class="p91-drawer-grid"></div>
            </div>
        `;
        document.body.appendChild(drawerEl);

        ['touchstart', 'touchmove', 'touchend', 'wheel'].forEach((evt) => {
            drawerEl.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
        });

        const topbar = overlay.querySelector('#p91-feed-topbar');
        const track = overlay.querySelector('#p91-feed-track');
        const hud = overlay.querySelector('#p91-feed-hud');
        const counterEl = overlay.querySelector('#p91-feed-counter');
        const metaEl = overlay.querySelector('#p91-feed-meta');
        const titleEl = overlay.querySelector('#p91-feed-title');
        const rangeEl = overlay.querySelector('#p91-feed-range');
        const timeEl = overlay.querySelector('#p91-feed-time');
        const drawerScroll = drawerEl.querySelector('#p91-drawer-scroll');
        const drawerGrid = drawerEl.querySelector('#p91-drawer-grid');
        const catPanel = overlay.querySelector('#p91-feed-cat-panel');
        const catBtn = overlay.querySelector('#p91-feed-cat-btn');
        const watchedBtn = overlay.querySelector('#p91-feed-watched-btn');
        const orientBtn = overlay.querySelector('#p91-feed-orient-btn');

        let scrubbing = false;
        let wasPlayingBeforeScrub = false;
        let lastPreviewSeekTs = 0;
        let hudHideTimer = null;
        let lastNavDir = 1;
        let drawerLoadingMore = false;

        ['touchstart', 'touchmove', 'touchend'].forEach((evt) => {
            topbar.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
        });

        const getSlides = () => Array.from(track.querySelectorAll(':scope > .p91-feed-slide'));
        const getSlide = (i) => getSlides()[i] || null;
        const getCurrentVideo = () => getSlide(feedIndex)?.querySelector('video') || null;

        const showFeedHud = (text, durationMs = 650) => {
            hud.textContent = text;
            hud.classList.add('show');
            clearTimeout(hudHideTimer);
            if (durationMs > 0) {
                hudHideTimer = setTimeout(() => hud.classList.remove('show'), durationMs);
            }
        };

        const tryPlayVideo = (v) => {
            if (!v || !feedOpen) return;
            const wantMuted = Boolean(cfg.feedMuted);
            v.muted = wantMuted;
            v.playbackRate = Number(cfg.playbackRate) || 1.0;
            delete v.dataset.p91TempMuted;

            const p = v.play();
            if (p && typeof p.catch === 'function') {
                p.catch((err) => {
                    if (!feedOpen) return;
                    if (err && err.name === 'AbortError') return;
                    if (!wantMuted) {
                        v.muted = true;
                        v.dataset.p91TempMuted = '1';
                        v.play().then(() => {
                            showFeedHud('🔇 瀏覽器限制自動發聲，輕點畫面恢復聲音', 1600);
                        }).catch(() => {});
                    }
                });
            }
        };

        const syncBottomDockToItem = (item) => {
            if (!item) {
                metaEl.textContent = '';
                titleEl.textContent = '目前沒有可播放的影片';
                rangeEl.value = '0';
                timeEl.textContent = '00:00 / 00:00';
                return;
            }
            const metaParts = [];
            if (item.orient === 'landscape') metaParts.push('📺 橫屏');
            else if (item.orient === 'portrait') metaParts.push('📱 豎屏');
            if (item.duration) metaParts.push(`⏱ ${item.duration}`);
            metaEl.textContent = metaParts.join(' · ');
            titleEl.textContent = item.title || '';
            titleEl.title = item.title || '';
            rangeEl.value = '0';
            timeEl.textContent = '00:00 / 00:00';
        };

        const bindProgressSync = (video) => {
            if (feedProgressTimer) {
                clearInterval(feedProgressTimer);
                feedProgressTimer = null;
            }
            if (!video) return;
            feedProgressTimer = setInterval(() => {
                if (!feedOpen || scrubbing) return;
                if (Number.isFinite(video.duration) && video.duration > 0) {
                    rangeEl.value = String(Math.round((video.currentTime / video.duration) * 1000));
                    timeEl.textContent = `${formatSec(video.currentTime)} / ${formatSec(video.duration)}`;
                }
            }, 250);
        };

        const checkOrientAndSkipIfNeeded = (idx, video) => {
            if (!feedOpen || idx !== feedIndex || cfg.feedOrient === 'all') return false;
            const w = video.videoWidth || 0;
            const h = video.videoHeight || 0;
            if (!w || !h) return false;

            const orient = w >= h ? 'landscape' : 'portrait';
            if (feedItems[idx]) {
                feedItems[idx].orient = orient;
                syncBottomDockToItem(feedItems[idx]);
            }

            if (orient !== cfg.feedOrient) {
                const nextIdx = idx + (lastNavDir >= 0 ? 1 : -1);
                if (nextIdx >= 0 && nextIdx < feedItems.length) {
                    showFeedHud(`⏭️ 自動跳過${orient === 'landscape' ? '橫屏' : '豎屏'}影片`, 900);
                    goToSlide(nextIdx);
                    return true;
                } else {
                    showFeedHud(`⚠️ 已無更多${cfg.feedOrient === 'landscape' ? '橫屏' : '豎屏'}影片`, 1200);
                }
            }
            return false;
        };

        const resetFeedTrack = () => {
            stopActivePreview();
            hlsInstances.forEach((hls) => {
                try { hls.destroy(); } catch {}
            });
            hlsInstances.clear();
            track.querySelectorAll('video').forEach((v) => {
                try {
                    v.pause();
                    v.removeAttribute('src');
                    v.load();
                } catch {}
            });
            track.innerHTML = '';
        };

        const canLoadMoreFromCurrentSource = () => {
            if (feedCurrentCat === 'current') {
                return !infDone;
            }
            return Boolean(feedCatNextUrl && !feedCatVisited.has(feedCatNextUrl));
        };

        const updateDrawerFooter = (text, clickable = false) => {
            let footer = drawerGrid.querySelector('.p91-drawer-footer');
            if (!footer) {
                footer = document.createElement('button');
                footer.type = 'button';
                footer.className = 'p91-drawer-footer';
                footer.addEventListener('click', async () => {
                    if (drawerLoadingMore || !canLoadMoreFromCurrentSource()) return;
                    drawerLoadingMore = true;
                    updateDrawerFooter('⏳ 正在載入下一頁影片...', false);
                    await loadMoreForCurrentSource(4);
                    drawerLoadingMore = false;
                });
                drawerGrid.appendChild(footer);
            }
            footer.textContent = text;
            footer.disabled = !clickable;
            footer.style.opacity = clickable ? '1' : '0.65';
        };

        const buildDrawerCell = (item, idx) => {
            const cell = document.createElement('div');
            cell.className = `p91-drawer-item ${idx === feedIndex ? 'active' : ''}`;
            cell.dataset.idx = String(idx);

            const thumb = document.createElement('div');
            thumb.className = 'p91-drawer-thumb';
            if (item.poster) {
                const img = document.createElement('img');
                img.src = item.poster;
                img.loading = 'lazy';
                img.alt = '';
                thumb.appendChild(img);
            }
            if (item.duration) {
                const durSpan = document.createElement('span');
                durSpan.className = 'p91-cover-dur';
                durSpan.textContent = item.duration;
                thumb.appendChild(durSpan);
            }
            const idxSpan = document.createElement('span');
            idxSpan.className = 'p91-drawer-idx';
            idxSpan.textContent = `#${idx + 1}`;
            thumb.appendChild(idxSpan);

            const caption = document.createElement('div');
            caption.className = 'p91-drawer-caption';
            caption.title = item.title || '';
            const captionSpan = document.createElement('span');
            captionSpan.className = 'p91-marquee-text';
            captionSpan.textContent = item.title || '';
            caption.appendChild(captionSpan);

            cell.append(thumb, caption);

            // 選集抽屜封面點擊：第一下有聲預覽＋跑馬燈，第二下跳轉至抖音播放
            cell.addEventListener('click', () => {
                if (thumb.dataset.p91Previewing === '1') {
                    stopActivePreview();
                    drawerEl.classList.remove('open');
                    goToSlide(idx);
                } else {
                    getCurrentVideo()?.pause();
                    startInlinePreview(thumb, cell, item);
                }
            });
            return cell;
        };

        const renderDrawer = (appendOnly = false) => {
            drawerEl.querySelector('#p91-drawer-title').textContent = `播放選集 · ${getCatLabel(feedCurrentCat)} (${feedItems.length})`;

            if (!appendOnly) {
                stopActivePreview();
                drawerGrid.innerHTML = '';
            }

            const existingFooter = drawerGrid.querySelector('.p91-drawer-footer');
            const existingCount = drawerGrid.querySelectorAll('.p91-drawer-item').length;
            const frag = document.createDocumentFragment();

            for (let idx = existingCount; idx < feedItems.length; idx++) {
                frag.appendChild(buildDrawerCell(feedItems[idx], idx));
            }

            if (existingFooter) {
                drawerGrid.insertBefore(frag, existingFooter);
            } else {
                drawerGrid.appendChild(frag);
            }

            drawerGrid.querySelectorAll('.p91-drawer-item').forEach((el, i) => {
                el.classList.toggle('active', i === feedIndex);
            });

            const hasMore = canLoadMoreFromCurrentSource();
            updateDrawerFooter(
                hasMore
                    ? '📥 點此載入下一頁（或往下滑自動載入）'
                    : `🏁 已載入全部選集（共 ${feedItems.length} 部）`,
                hasMore
            );
        };

        const loadMoreForCurrentSource = async (maxPages = 6) => {
            if (feedCurrentCat === 'current') {
                if (infDone) return false;
                const existingVks = new Set(feedItems.map((it) => it.vk).filter(Boolean));
                let totalAdded = 0;
                let attempts = 0;
                while (!infDone && attempts < maxPages) {
                    attempts++;
                    const hasMore = await loadNextPage(true);
                    if (!feedOpen) return false;
                    const rawUpdated = collectFeedItemsFromPage().filter((it) => !it.vk || !existingVks.has(it.vk));
                    if (cfg.feedOrient !== 'all' && rawUpdated.length > 0) {
                        await Promise.all(rawUpdated.map(async (it) => {
                            if (!it.orient) it.orient = await detectImageOrient(it.poster);
                        }));
                    }
                    const updated = cfg.feedOrient === 'all'
                        ? rawUpdated
                        : rawUpdated.filter((it) => it.orient === cfg.feedOrient);
                    if (updated.length > 0) {
                        updated.forEach((it) => { if (it.vk) existingVks.add(it.vk); });
                        feedItems.push(...updated);
                        totalAdded += updated.length;
                        break;
                    }
                    if (!hasMore) break;
                }
                if (totalAdded > 0 && feedOpen) {
                    syncSlidesDOM();
                    if (drawerEl.classList.contains('open')) renderDrawer(true);
                    return true;
                }
                if (drawerEl.classList.contains('open')) renderDrawer(true);
                return false;
            } else {
                if (feedCatLoading || !feedCatNextUrl || feedCatVisited.has(feedCatNextUrl)) return false;
                feedCatLoading = true;
                try {
                    const existingVks = new Set(feedItems.map((it) => it.vk).filter(Boolean));
                    let added = 0;
                    let attempts = 0;
                    while (feedCatNextUrl && !feedCatVisited.has(feedCatNextUrl) && attempts < maxPages) {
                        attempts++;
                        const urlToFetch = feedCatNextUrl;
                        feedCatVisited.add(urlToFetch);
                        const { items, nextUrl } = await fetchFeedCategoryPage(urlToFetch, existingVks);
                        feedCatNextUrl = nextUrl;
                        if (items.length > 0) {
                            feedItems.push(...items);
                            added += items.length;
                            break;
                        }
                    }
                    if (added > 0 && feedOpen) {
                        syncSlidesDOM();
                        if (drawerEl.classList.contains('open')) renderDrawer(true);
                        return true;
                    }
                    if (drawerEl.classList.contains('open')) renderDrawer(true);
                } finally {
                    feedCatLoading = false;
                }
                return false;
            }
        };

        const ensureFeedHasItemsAndPlay = async (labelForHud) => {
            if (feedItems.length === 0 && canLoadMoreFromCurrentSource()) {
                counterEl.textContent = '載入中...';
                showFeedHud(`⏳ 正在載入「${labelForHud}」符合條件的影片...`, 0);
                await loadMoreForCurrentSource(6);
                hud.classList.remove('show');
            }
            if (!feedOpen) return;
            if (feedItems.length === 0) {
                counterEl.textContent = '0 / 0';
                syncBottomDockToItem(null);
                showFeedHud(`⚠️「${labelForHud}」已沒有符合條件的影片`, 1800);
                return;
            }
            goToSlide(Math.max(0, Math.min(feedIndex, feedItems.length - 1)));
        };

        const switchFeedCategory = async (catId) => {
            catPanel.classList.remove('open');
            feedCurrentCat = catId;
            catBtn.textContent = `📂 ${getCatLabel(catId)}`;
            catPanel.querySelectorAll('.p91-cat-pill').forEach((b) => b.classList.toggle('active', b.dataset.cat === catId));

            resetFeedTrack();
            feedIndex = 0;

            if (catId === 'current') {
                feedCatNextUrl = '';
                feedCatVisited.clear();
                feedItems = collectFeedItemsFromPage();
                await ensureFeedHasItemsAndPlay(getCatLabel(catId));
                return;
            }

            const catObj = FEED_CATEGORIES.find((c) => c.id === catId);
            if (!catObj) return;
            const startUrl = new URL(catObj.path, location.origin).href;
            feedCatNextUrl = startUrl;
            feedCatVisited.clear();
            feedItems = [];
            await ensureFeedHasItemsAndPlay(catObj.label);
        };

        drawerScroll.addEventListener('scroll', async () => {
            if (drawerLoadingMore || !drawerEl.classList.contains('open') || !canLoadMoreFromCurrentSource()) return;
            if (drawerScroll.scrollTop + drawerScroll.clientHeight >= drawerScroll.scrollHeight - 280) {
                drawerLoadingMore = true;
                updateDrawerFooter('⏳ 正在載入下一頁影片...', false);
                await loadMoreForCurrentSource(4);
                drawerLoadingMore = false;
            }
        }, { passive: true });

        // 抖音進度條拖動即時預覽畫面
        const beginScrub = (e) => {
            e.stopPropagation();
            if (scrubbing) return;
            scrubbing = true;
            const curVideo = getCurrentVideo();
            if (curVideo) {
                wasPlayingBeforeScrub = !curVideo.paused;
                curVideo.pause();
            }
        };
        rangeEl.addEventListener('pointerdown', beginScrub);
        rangeEl.addEventListener('touchstart', beginScrub, { passive: true });

        rangeEl.addEventListener('input', (e) => {
            e.stopPropagation();
            const curVideo = getCurrentVideo();
            if (curVideo && Number.isFinite(curVideo.duration) && curVideo.duration > 0) {
                const preview = (Number(rangeEl.value) / 1000) * curVideo.duration;
                timeEl.textContent = `${formatSec(preview)} / ${formatSec(curVideo.duration)}`;
                showFeedHud(`⏱ ${formatSec(preview)}`, 0);

                const now = Date.now();
                if (now - lastPreviewSeekTs >= 120) {
                    lastPreviewSeekTs = now;
                    if (typeof curVideo.fastSeek === 'function') curVideo.fastSeek(preview);
                    else curVideo.currentTime = preview;
                }
            }
        });

        const commitScrub = () => {
            if (!scrubbing) return;
            scrubbing = false;
            hud.classList.remove('show');
            const curVideo = getCurrentVideo();
            if (curVideo && Number.isFinite(curVideo.duration) && curVideo.duration > 0) {
                curVideo.currentTime = (Number(rangeEl.value) / 1000) * curVideo.duration;
                if (wasPlayingBeforeScrub) curVideo.play().catch(() => {});
            }
        };
        rangeEl.addEventListener('change', (e) => {
            e.stopPropagation();
            commitScrub();
        });
        rangeEl.addEventListener('pointerup', (e) => {
            e.stopPropagation();
            commitScrub();
        });
        rangeEl.addEventListener('pointercancel', commitScrub);
        rangeEl.addEventListener('touchend', (e) => {
            e.stopPropagation();
            commitScrub();
        }, { passive: true });
        rangeEl.addEventListener('touchcancel', commitScrub, { passive: true });

        overlay.querySelectorAll('[data-fseek]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const sec = Number(btn.dataset.fseek);
                const curVideo = getCurrentVideo();
                if (!curVideo || !Number.isFinite(curVideo.duration)) return;
                curVideo.currentTime = Math.max(0, Math.min(curVideo.duration, curVideo.currentTime + sec));
                showFeedHud(sec > 0 ? `⏩ +${sec}s` : `⏪ ${sec}s`, 600);
            });
        });

        overlay.querySelector('#p91-fc-play').addEventListener('click', (e) => {
            e.stopPropagation();
            const curVideo = getCurrentVideo();
            if (!curVideo) return;
            if (curVideo.paused) curVideo.play().catch(() => {});
            else curVideo.pause();
        });

        orientBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const seq = ['all', 'landscape', 'portrait'];
            cfg.feedOrient = seq[(seq.indexOf(cfg.feedOrient) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            orientBtn.textContent = orientLabels[cfg.feedOrient];
            orientBtn.classList.toggle('active', cfg.feedOrient !== 'all');
            showFeedHud(`已切換：${orientLabels[cfg.feedOrient]}`, 900);
            switchFeedCategory(feedCurrentCat);
        });

        overlay.querySelector('#p91-fc-speed').addEventListener('click', (e) => {
            e.stopPropagation();
            const speeds = [0.75, 1.0, 1.25, 1.5, 2.0];
            cfg.playbackRate = speeds[(speeds.indexOf(cfg.playbackRate) + 1) % speeds.length];
            saveCfg();
            e.target.textContent = `${cfg.playbackRate}x`;
            const curVideo = getCurrentVideo();
            if (curVideo) curVideo.playbackRate = cfg.playbackRate;
        });

        overlay.querySelector('#p91-fc-mute').addEventListener('click', (e) => {
            e.stopPropagation();
            cfg.feedMuted = !cfg.feedMuted;
            saveCfg();
            e.target.textContent = cfg.feedMuted ? '🔇 靜音' : '🔊 有聲';
            const curVideo = getCurrentVideo();
            if (curVideo) {
                curVideo.muted = cfg.feedMuted;
                delete curVideo.dataset.p91TempMuted;
            }
        });

        overlay.querySelector('#p91-fc-fs').addEventListener('click', (e) => {
            e.stopPropagation();
            const curVideo = getCurrentVideo();
            if (document.fullscreenElement) {
                document.exitFullscreen().catch(() => {});
            } else if (overlay.requestFullscreen) {
                overlay.requestFullscreen().catch(() => {});
            } else if (curVideo?.webkitEnterFullscreen) {
                curVideo.webkitEnterFullscreen();
            }
        });

        catBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            catPanel.classList.toggle('open');
        });

        catPanel.querySelectorAll('.p91-cat-pill').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                switchFeedCategory(btn.dataset.cat);
            });
        });

        watchedBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            cfg.feedHideWatched = !cfg.feedHideWatched;
            saveCfg();
            watchedBtn.textContent = cfg.feedHideWatched ? '🙈 濾已看' : '👁️ 含已看';
            watchedBtn.classList.toggle('active', cfg.feedHideWatched);
            showFeedHud(cfg.feedHideWatched ? '🙈 已開啟：過濾已看過影片' : '👁️ 已關閉：顯示全部影片', 1000);
            switchFeedCategory(feedCurrentCat);
        });

        const buildSlide = (item, idx) => {
            const slide = document.createElement('div');
            slide.className = 'p91-feed-slide';
            slide.dataset.idx = String(idx);

            slide.innerHTML = `
                ${item.poster ? `<img class="p91-feed-poster" src="${item.poster}" alt="" />` : ''}
                <video class="p91-feed-video" playsinline webkit-playsinline preload="metadata" loop></video>
                <div class="p91-feed-status">⏳ 正在載入影片...</div>
                <div class="p91-feed-center-icon">▶</div>
            `;

            const video = slide.querySelector('video');
            const posterEl = slide.querySelector('.p91-feed-poster');
            const statusEl = slide.querySelector('.p91-feed-status');

            if (video) {
                video.controls = false;
                video.removeAttribute('controls');
                video.muted = Boolean(cfg.feedMuted);
                video.playbackRate = Number(cfg.playbackRate) || 1.0;

                video.addEventListener('loadedmetadata', () => {
                    video.controls = false;
                    video.removeAttribute('controls');
                    if (video.videoWidth && video.videoHeight && feedItems[idx]) {
                        feedItems[idx].orient = video.videoWidth >= video.videoHeight ? 'landscape' : 'portrait';
                    }
                    checkOrientAndSkipIfNeeded(idx, video);
                });
                video.addEventListener('playing', () => {
                    video.controls = false;
                    video.removeAttribute('controls');
                    if (statusEl) statusEl.style.display = 'none';
                    if (posterEl) posterEl.style.opacity = '0';
                });
                video.addEventListener('waiting', () => {
                    if (idx === feedIndex && statusEl && !scrubbing) {
                        statusEl.textContent = '⏳ 緩衝中...';
                        statusEl.style.display = 'block';
                    }
                });
                video.addEventListener('seeked', () => {
                    if (idx === feedIndex && statusEl) {
                        statusEl.style.display = 'none';
                    }
                    if (posterEl) posterEl.style.opacity = '0';
                });
                video.addEventListener('error', () => {
                    if (idx === feedIndex && statusEl) {
                        statusEl.textContent = '⚠️ 串流無法播放，請上滑看下一部';
                        statusEl.style.display = 'block';
                    }
                });
            }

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

        const activateSlide = async (idx) => {
            const item = feedItems[idx];
            if (!item) return;

            hud.classList.remove('show');
            syncBottomDockToItem(item);
            if (item.vk) markVideoAsWatched(item.vk);
            enhanceVideoCards();

            getSlides().forEach((sl, i) => {
                const v = sl.querySelector('video');
                if (!v) return;
                v.controls = false;
                v.removeAttribute('controls');
                if (i !== idx) {
                    try { v.pause(); } catch {}
                    if (Math.abs(i - idx) > 2 && (v.src || hlsInstances.has(i))) {
                        if (hlsInstances.has(i)) {
                            try { hlsInstances.get(i).destroy(); } catch {}
                            hlsInstances.delete(i);
                        }
                        v.removeAttribute('src');
                        v.load();
                        const posterEl = sl.querySelector('.p91-feed-poster');
                        if (posterEl) posterEl.style.opacity = '0.45';
                        delete sl.dataset.loaded;
                    }
                }
            });

            const activeSlide = getSlide(idx);
            const video = activeSlide ? activeSlide.querySelector('video') : null;
            const statusEl = activeSlide ? activeSlide.querySelector('.p91-feed-status') : null;

            if (!video) {
                if (statusEl) {
                    statusEl.textContent = '⚠️ 找不到播放器元素，請滑動切換下一部';
                    statusEl.style.display = 'block';
                }
                return;
            }

            video.controls = false;
            video.removeAttribute('controls');
            bindProgressSync(video);
            video.muted = Boolean(cfg.feedMuted);
            video.playbackRate = Number(cfg.playbackRate) || 1.0;

            if (activeSlide.dataset.loaded !== '1') {
                if (statusEl) {
                    statusEl.textContent = '⏳ 正在解析影片串流...';
                    statusEl.style.display = 'block';
                }
                const streamUrl = await resolveVideoStreamUrl(item);
                if (!feedOpen || idx !== feedIndex) return;

                const latestSlide = getSlide(idx);
                const latestVideo = latestSlide?.querySelector('video');
                if (!latestVideo) return;

                if (!streamUrl) {
                    if (statusEl) {
                        statusEl.textContent = '⚠️ 串流無法播放，請上滑看下一部';
                        statusEl.style.display = 'block';
                    }
                    return;
                }
                latestSlide.dataset.loaded = '1';
                latestVideo.muted = Boolean(cfg.feedMuted);
                latestVideo.playbackRate = Number(cfg.playbackRate) || 1.0;
                const mode = await attachStreamToVideo(latestVideo, streamUrl, idx, tryPlayVideo);
                if (!feedOpen || idx !== feedIndex) return;

                if (mode !== 'hls') {
                    tryPlayVideo(latestVideo);
                }
            } else {
                if (!checkOrientAndSkipIfNeeded(idx, video)) {
                    tryPlayVideo(video);
                }
            }

            if (idx + 1 < feedItems.length) {
                resolveVideoStreamUrl(feedItems[idx + 1]).catch(() => {});
            }

            if (idx >= feedItems.length - 3) {
                loadMoreForCurrentSource(4);
            }
        };

        const goToSlide = (targetIdx) => {
            syncSlidesDOM();
            if (feedItems.length === 0) return;
            const clamped = Math.max(0, Math.min(targetIdx, feedItems.length - 1));
            if (clamped !== feedIndex) {
                lastNavDir = clamped > feedIndex ? 1 : -1;
            }
            feedIndex = clamped;
            track.classList.remove('dragging');
            track.style.transform = `translate3d(0, -${feedIndex * 100}%, 0)`;
            counterEl.textContent = `${feedIndex + 1} / ${feedItems.length}`;
            syncBottomDockToItem(feedItems[feedIndex]);
            activateSlide(feedIndex);
        };
        feedGoToSlide = goToSlide;

        let tStartX = 0;
        let tStartY = 0;
        let gestureMode = null;
        let scrubStartTime = 0;
        let lastTapTs = 0;
        let lastSwipePreviewTs = 0;
        let wasPlayingBeforeSwipe = false;

        track.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            catPanel.classList.remove('open');
            tStartX = e.touches[0].clientX;
            tStartY = e.touches[0].clientY;
            gestureMode = null;
            const curVideo = getCurrentVideo();
            scrubStartTime = curVideo?.currentTime || 0;
            wasPlayingBeforeSwipe = Boolean(curVideo && !curVideo.paused);
        }, { passive: true });

        track.addEventListener('touchmove', (e) => {
            if (e.touches.length !== 1) return;
            const dx = e.touches[0].clientX - tStartX;
            const dy = e.touches[0].clientY - tStartY;

            if (!gestureMode) {
                if (Math.hypot(dx, dy) < 12) return;
                gestureMode = Math.abs(dy) >= Math.abs(dx) ? 'vertical' : 'horizontal';
                if (gestureMode === 'vertical') track.classList.add('dragging');
                else if (gestureMode === 'horizontal') getCurrentVideo()?.pause();
            }

            if (gestureMode === 'vertical') {
                const atTop = feedIndex === 0 && dy > 0;
                const atBottom = feedIndex === feedItems.length - 1 && dy < 0;
                const offset = (atTop || atBottom) ? dy * 0.28 : dy;
                track.style.transform = `translate3d(0, calc(-${feedIndex * 100}% + ${offset}px), 0)`;
            } else if (gestureMode === 'horizontal') {
                const curVideo = getCurrentVideo();
                if (curVideo && Number.isFinite(curVideo.duration) && curVideo.duration > 0) {
                    const absY = Math.abs(dy);
                    const mult = absY > 90 ? 4 : (absY > 40 ? 2 : 1);
                    const deltaSec = Math.round((dx / Math.max(240, window.innerWidth)) * 90 * mult);
                    const targetSec = Math.max(0, Math.min(curVideo.duration, scrubStartTime + deltaSec));
                    showFeedHud(`${deltaSec >= 0 ? '⏩ +' : '⏪ '}${deltaSec}s (${formatSec(targetSec)}) [${mult}x]`, 0);
                    rangeEl.value = String(Math.round((targetSec / curVideo.duration) * 1000));
                    timeEl.textContent = `${formatSec(targetSec)} / ${formatSec(curVideo.duration)}`;

                    const now = Date.now();
                    if (now - lastSwipePreviewTs >= 140) {
                        lastSwipePreviewTs = now;
                        if (typeof curVideo.fastSeek === 'function') curVideo.fastSeek(targetSec);
                        else curVideo.currentTime = targetSec;
                    }
                }
            }
        }, { passive: true });

        track.addEventListener('touchend', (e) => {
            const endX = e.changedTouches[0]?.clientX ?? tStartX;
            const endY = e.changedTouches[0]?.clientY ?? tStartY;
            const dx = endX - tStartX;
            const dy = endY - tStartY;

            if (gestureMode === 'vertical') {
                const threshold = Math.min(80, window.innerHeight * 0.14);
                if (dy <= -threshold && feedIndex < feedItems.length - 1) {
                    goToSlide(feedIndex + 1);
                } else if (dy >= threshold && feedIndex > 0) {
                    goToSlide(feedIndex - 1);
                } else {
                    goToSlide(feedIndex);
                }
            } else if (gestureMode === 'horizontal') {
                hud.classList.remove('show');
                const curVideo = getCurrentVideo();
                if (curVideo && Number.isFinite(curVideo.duration) && curVideo.duration > 0) {
                    const absY = Math.abs(dy);
                    const mult = absY > 90 ? 4 : (absY > 40 ? 2 : 1);
                    const deltaSec = Math.round((dx / Math.max(240, window.innerWidth)) * 90 * mult);
                    if (Math.abs(deltaSec) >= 2) {
                        curVideo.currentTime = Math.max(0, Math.min(curVideo.duration, scrubStartTime + deltaSec));
                    }
                    if (wasPlayingBeforeSwipe) curVideo.play().catch(() => {});
                }
            } else if (Math.hypot(dx, dy) < 10 && !e.target.closest('button, input')) {
                const now = Date.now();
                const curSlide = getSlide(feedIndex);
                const curVideo = curSlide?.querySelector('video');
                const iconEl = curSlide?.querySelector('.p91-feed-center-icon');
                if (curVideo) {
                    if (curVideo.dataset.p91TempMuted === '1') {
                        curVideo.muted = Boolean(cfg.feedMuted);
                        delete curVideo.dataset.p91TempMuted;
                        showFeedHud('🔊 已恢復聲音', 700);
                        lastTapTs = now;
                        gestureMode = null;
                        return;
                    }
                    if (now - lastTapTs < 260) {
                        const skip = endX > window.innerWidth * 0.5 ? 10 : -10;
                        if (Number.isFinite(curVideo.duration)) {
                            curVideo.currentTime = Math.max(0, Math.min(curVideo.duration, curVideo.currentTime + skip));
                        }
                        showFeedHud(skip > 0 ? '⏩ +10s' : '⏪ -10s', 650);
                    } else {
                        if (curVideo.paused) {
                            curVideo.play().catch(() => {});
                            if (iconEl) iconEl.textContent = '▶';
                        } else {
                            curVideo.pause();
                            if (iconEl) iconEl.textContent = '⏸';
                        }
                        if (iconEl) {
                            iconEl.classList.add('show');
                            setTimeout(() => iconEl.classList.remove('show'), 450);
                        }
                    }
                }
                lastTapTs = now;
            }
            gestureMode = null;
        }, { passive: true });

        let wheelLock = false;
        overlay.addEventListener('wheel', (e) => {
            if (drawerEl.classList.contains('open')) return;
            e.preventDefault();
            if (wheelLock || Math.abs(e.deltaY) < 24) return;
            wheelLock = true;
            setTimeout(() => { wheelLock = false; }, 340);
            if (e.deltaY > 0 && feedIndex < feedItems.length - 1) goToSlide(feedIndex + 1);
            else if (e.deltaY < 0 && feedIndex > 0) goToSlide(feedIndex - 1);
        }, { passive: false });

        overlay.querySelector('#p91-feed-close').addEventListener('click', closeFeedMode);

        overlay.querySelector('#p91-feed-clock').addEventListener('click', (e) => {
            e.stopPropagation();
            feedClockShowSeconds = !feedClockShowSeconds;
            updateFeedClockText();
        });

        overlay.querySelector('#p91-feed-drawer-btn').addEventListener('click', () => {
            catPanel.classList.remove('open');
            renderDrawer(false);
            drawerEl.classList.add('open');
        });
        drawerEl.querySelector('#p91-drawer-close').addEventListener('click', () => {
            stopActivePreview();
            drawerEl.classList.remove('open');
        });

        startFeedClock();
        ensureFeedHasItemsAndPlay(getCatLabel(feedCurrentCat));
    }

    function closeFeedMode() {
        if (!feedOpen) return;
        stopActivePreview();
        stopFeedClock();
        if (feedProgressTimer) {
            clearInterval(feedProgressTimer);
            feedProgressTimer = null;
        }
        feedGoToSlide = null;
        feedOpen = false;
        delete document.documentElement.dataset.p91FeedActive;
        document.documentElement.style.overflow = '';

        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
        }

        hlsInstances.forEach((hls) => {
            try { hls.destroy(); } catch {}
        });
        hlsInstances.clear();

        const overlay = document.getElementById('p91-feed-overlay');
        if (overlay) {
            overlay.querySelectorAll('video').forEach((v) => {
                try {
                    v.pause();
                    v.removeAttribute('src');
                    v.load();
                } catch {}
            });
            overlay.remove();
        }
        document.getElementById('p91-feed-drawer')?.remove();
    }

    document.addEventListener('keydown', (e) => {
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

        if (feedOpen) {
            const slides = document.querySelectorAll('#p91-feed-track > .p91-feed-slide');
            const curVideo = slides[feedIndex]?.querySelector('video') || null;
            if (e.key === 'Escape') {
                e.preventDefault();
                closeFeedMode();
            } else if (e.key === 'ArrowDown' && feedIndex < feedItems.length - 1) {
                e.preventDefault();
                if (feedGoToSlide) feedGoToSlide(feedIndex + 1);
            } else if (e.key === 'ArrowUp' && feedIndex > 0) {
                e.preventDefault();
                if (feedGoToSlide) feedGoToSlide(feedIndex - 1);
            } else if (e.key === 'ArrowLeft' && curVideo) {
                e.preventDefault();
                curVideo.currentTime = Math.max(0, curVideo.currentTime - 5);
            } else if (e.key === 'ArrowRight' && curVideo && Number.isFinite(curVideo.duration)) {
                e.preventDefault();
                curVideo.currentTime = Math.min(curVideo.duration, curVideo.currentTime + 5);
            } else if (e.code === 'Space' && curVideo) {
                e.preventDefault();
                if (curVideo.paused) curVideo.play().catch(() => {});
                else curVideo.pause();
            }
            return;
        }

        const video = Array.from(document.querySelectorAll('#player_one video, .video-js video, video')).find(
            (v) => !v.classList.contains('p91-preview-video') && !v.closest('#p91-feed-overlay, #p91-feed-drawer')
        );
        if (!video) return;

        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            video.currentTime = Math.max(0, video.currentTime - 5);
            showToast('⏪ 倒退 5 秒');
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            if (Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration, video.currentTime + 5);
            showToast('⏩ 快進 5 秒');
        } else if (e.code === 'Space') {
            e.preventDefault();
            if (video.paused) video.play().catch(() => {});
            else video.pause();
        }
    });

    // ==================== 8. 點選隱藏元件工具 ====================
    function generateSelector(el) {
        if (!el || el === document.body || el === document.documentElement) return '';
        if (el.id && !/^\d/.test(el.id)) return `#${CSS.escape(el.id)}`;
        const classes = Array.from(el.classList || []).filter((c) => c && !c.startsWith('p91-') && !/active|open|hover/i.test(c));
        const tag = el.tagName.toLowerCase();
        if (classes.length > 0) {
            return `${tag}.${classes.slice(0, 2).map((c) => CSS.escape(c)).join('.')}`;
        }
        if (el.parentElement && el.parentElement !== document.body) {
            return `${generateSelector(el.parentElement)} > ${tag}`;
        }
        return tag;
    }

    function startElementPicker() {
        if (pickerActive) return;
        pickerActive = true;
        pickerLockedEl = null;
        pickerHistoryStack = [];

        let hl = document.getElementById('p91-picker-highlight');
        if (!hl) {
            hl = document.createElement('div');
            hl.id = 'p91-picker-highlight';
            document.body.appendChild(hl);
        }

        let bar = document.getElementById('p91-picker-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'p91-picker-bar';
            bar.innerHTML = `
                <div id="p91-picker-drag">
                    <span>⠿ 按住拖曳移動</span>
                    <button type="button" id="p91-pk-flip" class="p91-pbtn" style="padding:3px 8px;font-size:11px;">⇅ 移到底部</button>
                </div>
                <div id="p91-picker-info">點擊網頁上任何想隱藏的廣告或區塊</div>
                <div id="p91-picker-btns">
                    <button type="button" id="p91-pk-ok" class="p91-pbtn accent" disabled>🙈 隱藏此區塊</button>
                    <button type="button" id="p91-pk-up" class="p91-pbtn" disabled>⬆️ 擴大一層</button>
                    <button type="button" id="p91-pk-undo" class="p91-pbtn">↩️ 復原上一筆</button>
                    <button type="button" id="p91-pk-exit" class="p91-pbtn">✕ 結束</button>
                </div>
            `;
            document.body.appendChild(bar);

            const flipBtn = bar.querySelector('#p91-pk-flip');
            const moveBar = (left, top) => {
                const r = bar.getBoundingClientRect();
                const cl = Math.max(8, Math.min(left, window.innerWidth - r.width - 8));
                const ct = Math.max(8, Math.min(top, window.innerHeight - r.height - 8));
                bar.style.transform = 'none';
                bar.style.left = `${cl}px`;
                bar.style.top = `${ct}px`;
                flipBtn.textContent = (ct + r.height / 2 > window.innerHeight / 2) ? '⇅ 移到頂部' : '⇅ 移到底部';
            };

            flipBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const r = bar.getBoundingClientRect();
                const lower = r.top + r.height / 2 > window.innerHeight / 2;
                moveBar((window.innerWidth - r.width) / 2, lower ? 12 : (window.innerHeight - r.height - 16));
            });

            let dragging = false, sx = 0, sy = 0, ol = 0, ot = 0;
            bar.addEventListener('pointerdown', (e) => {
                if (e.target.closest('button')) return;
                const r = bar.getBoundingClientRect();
                dragging = true; sx = e.clientX; sy = e.clientY; ol = r.left; ot = r.top;
                bar.setPointerCapture(e.pointerId);
            });
            bar.addEventListener('pointermove', (e) => {
                if (!dragging) return;
                moveBar(ol + (e.clientX - sx), ot + (e.clientY - sy));
            });
            bar.addEventListener('pointerup', () => { dragging = false; });

            bar.querySelector('#p91-pk-up').addEventListener('click', () => {
                if (!pickerLockedEl?.parentElement || pickerLockedEl.parentElement === document.body) return;
                pickerHistoryStack.push(pickerLockedEl);
                pickerLockedEl = pickerLockedEl.parentElement;
                updateHighlight();
            });

            bar.querySelector('#p91-pk-ok').addEventListener('click', () => {
                if (!pickerLockedEl) return;
                const sel = generateSelector(pickerLockedEl);
                if (sel && !cfg.customHiddenSelectors.includes(sel)) {
                    cfg.customHiddenSelectors.push(sel);
                    saveCfg();
                    applyCustomHiddenRules(true);
                    showToast('✅ 已永久隱藏該區塊');
                }
                pickerLockedEl = null;
                hl.style.display = 'none';
                bar.querySelector('#p91-pk-ok').disabled = true;
                bar.querySelector('#p91-pk-up').disabled = true;
            });

            bar.querySelector('#p91-pk-undo').addEventListener('click', () => {
                if (cfg.customHiddenSelectors.length === 0) return;
                cfg.customHiddenSelectors.pop();
                saveCfg();
                applyCustomHiddenRules(true);
                showToast('↩️ 已復原上一筆隱藏規則');
            });

            bar.querySelector('#p91-pk-exit').addEventListener('click', stopElementPicker);
        }

        function updateHighlight() {
            if (!pickerLockedEl) return;
            const r = pickerLockedEl.getBoundingClientRect();
            hl.style.display = 'block';
            hl.style.left = `${r.left}px`;
            hl.style.top = `${r.top}px`;
            hl.style.width = `${r.width}px`;
            hl.style.height = `${r.height}px`;
            bar.querySelector('#p91-picker-info').textContent = `已選取：${generateSelector(pickerLockedEl)}`;
            bar.querySelector('#p91-pk-ok').disabled = false;
            bar.querySelector('#p91-pk-up').disabled = false;
        }

        window.__p91PickHandler = (e) => {
            if (!pickerActive) return;
            if (e.target.closest('#p91-picker-bar, #p91-float-panel, #p91-search-retry-bar')) return;
            e.preventDefault();
            e.stopPropagation();
            pickerLockedEl = e.target;
            pickerHistoryStack = [];
            updateHighlight();
        };

        document.addEventListener('click', window.__p91PickHandler, true);
        bar.classList.add('open');
    }

    function stopElementPicker() {
        pickerActive = false;
        if (window.__p91PickHandler) {
            document.removeEventListener('click', window.__p91PickHandler, true);
        }
        const hl = document.getElementById('p91-picker-highlight');
        const bar = document.getElementById('p91-picker-bar');
        if (hl) hl.style.display = 'none';
        if (bar) bar.classList.remove('open');
    }

    // ==================== 9. 右下角懸浮控制面板 ====================
    function createFloatingPanel() {
        if (!document.body || document.getElementById('p91-float-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'p91-float-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        const watchedLabels = { badge: '👁️ 僅標記已看', dim: '🌫️ 淡化已看過', hide: '🙈 隱藏已看過' };
        const colsLabel = () => (cfg.gridCols === 0 ? '📐 欄數：自動' : `📐 欄數：${cfg.gridCols}欄`);

        panel.innerHTML = `
            <div class="p91-panel-head" id="p91-panel-head">
                <span>⚡ 91Porn 增強 v1.8.2</span>
                <div style="display:flex;align-items:center;gap:5px;">
                    <button type="button" id="p91-btn-feed-mini" class="p91-pbtn accent" style="padding:2px 8px;font-size:11px;">🎬 抖音</button>
                    <button type="button" id="p91-panel-toggle" class="p91-pbtn" style="padding:2px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="p91-panel-body">
                <button type="button" id="p91-btn-feed" class="p91-pbtn accent" style="width:100%;padding:8px;font-size:13px;">🎬 進入抖音上下滑動模式</button>
                <div class="p91-panel-grid">
                    <button type="button" id="p91-btn-orient" class="p91-toggle-btn ${cfg.feedOrient !== 'all' ? 'on' : ''}">${getPanelOrientText()}</button>
                    <button type="button" id="p91-btn-watched" class="p91-toggle-btn on">${watchedLabels[cfg.watchedMode]}</button>
                    <button type="button" id="p91-btn-dark" class="p91-toggle-btn ${cfg.darkMode ? 'on' : ''}">🌙 深色主題</button>
                    <button type="button" id="p91-btn-ads" class="p91-toggle-btn ${cfg.blockAds ? 'on' : ''}">🛡️ 去廣告</button>
                    <button type="button" id="p91-btn-minimal" class="p91-toggle-btn ${cfg.minimalCard ? 'on' : ''}">🧹 精簡資訊</button>
                    <button type="button" id="p91-btn-infinite" class="p91-toggle-btn ${cfg.infiniteScroll ? 'on' : ''}">♾️ 無限滾動</button>
                    <button type="button" id="p91-btn-cols" class="p91-toggle-btn" style="grid-column: 1 / -1;">${colsLabel()}</button>
                </div>
                <div class="p91-panel-row">
                    <button type="button" id="p91-btn-pick" class="p91-pbtn" style="flex:1;">🎯 點選隱藏元件</button>
                    <button type="button" id="p91-btn-kw" class="p91-pbtn" style="flex:1;">🚫 關鍵字 (${cfg.blacklistWords.length})</button>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        const head = panel.querySelector('#p91-panel-head');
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
            const nl = Math.max(8, Math.min(ol + (e.clientX - sx), window.innerWidth - r.width - 8));
            const nt = Math.max(8, Math.min(ot + (e.clientY - sy), window.innerHeight - r.height - 8));
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            panel.style.left = `${nl}px`;
            panel.style.top = `${nt}px`;
        });
        head.addEventListener('pointerup', () => { dragging = false; });

        panel.querySelector('#p91-btn-feed').addEventListener('click', () => openFeedMode(0));
        panel.querySelector('#p91-btn-feed-mini').addEventListener('click', () => openFeedMode(0));

        panel.querySelector('#p91-panel-toggle').addEventListener('click', () => {
            cfg.panelCollapsed = !cfg.panelCollapsed;
            saveCfg();
            panel.classList.toggle('collapsed', cfg.panelCollapsed);
            panel.querySelector('#p91-panel-toggle').textContent = cfg.panelCollapsed ? '展開' : '收合';
        });

        panel.querySelector('#p91-btn-orient').addEventListener('click', () => {
            const seq = ['all', 'landscape', 'portrait'];
            cfg.feedOrient = seq[(seq.indexOf(cfg.feedOrient) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            showToast(`已切換：${getPanelOrientText()}`);
        });

        panel.querySelector('#p91-btn-dark').addEventListener('click', (e) => {
            cfg.darkMode = !cfg.darkMode;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.darkMode);
        });

        panel.querySelector('#p91-btn-ads').addEventListener('click', (e) => {
            cfg.blockAds = !cfg.blockAds;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.blockAds);
            if (cfg.blockAds) cleanAdsOnPage();
        });

        panel.querySelector('#p91-btn-minimal').addEventListener('click', (e) => {
            cfg.minimalCard = !cfg.minimalCard;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.minimalCard);
        });

        panel.querySelector('#p91-btn-infinite').addEventListener('click', (e) => {
            cfg.infiniteScroll = !cfg.infiniteScroll;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.infiniteScroll);
            const bar = document.getElementById('p91-infinite-bar');
            if (bar) bar.style.display = cfg.infiniteScroll ? 'flex' : 'none';
            if (cfg.infiniteScroll && !infDone) loadNextPage(false);
        });

        panel.querySelector('#p91-btn-cols').addEventListener('click', (e) => {
            const seq = [0, 2, 3, 4];
            cfg.gridCols = seq[(seq.indexOf(cfg.gridCols) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            e.target.textContent = colsLabel();
        });

        panel.querySelector('#p91-btn-watched').addEventListener('click', (e) => {
            const modes = ['badge', 'dim', 'hide'];
            cfg.watchedMode = modes[(modes.indexOf(cfg.watchedMode) + 1) % modes.length];
            saveCfg();
            applyRootFlags();
            e.target.textContent = watchedLabels[cfg.watchedMode];
        });

        panel.querySelector('#p91-btn-pick').addEventListener('click', startElementPicker);

        panel.querySelector('#p91-btn-kw').addEventListener('click', (e) => {
            const cur = cfg.blacklistWords.join(', ');
            const input = prompt('輸入要過濾隱藏的標題或作者關鍵字（多個請用逗號分隔）：', cur);
            if (input === null) return;
            cfg.blacklistWords = input.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
            saveCfg();
            enhanceVideoCards();
            e.target.textContent = `🚫 關鍵字 (${cfg.blacklistWords.length})`;
            showToast(`✅ 已更新 ${cfg.blacklistWords.length} 個過濾關鍵字`);
        });
    }

    // ==================== 10. 啟動與動態監聽 ====================
    injectBaseStyles();
    applyRootFlags();
    installAdHooks();

    function checkBottomAndLoad() {
        if (!cfg.infiniteScroll || infLoading || infDone || !infNextUrl) return;
        const bar = document.getElementById('p91-infinite-bar');
        if (bar) {
            const rect = bar.getBoundingClientRect();
            if (rect.top <= window.innerHeight + 900) {
                loadNextPage(false);
                return;
            }
        }
        const docHeight = Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
        if (window.innerHeight + window.scrollY >= docHeight - 900) {
            loadNextPage(false);
        }
    }

    function boot() {
        if (!document.body) {
            setTimeout(boot, 50);
            return;
        }
        installSearchInterceptor();
        bypassSearchCooldown();
        createFloatingPanel();
        cleanAdsOnPage();
        enhanceVideoCards();
        setupInfiniteScroll();
        enhancePlayerPage();
        applyCustomHiddenRules();

        setInterval(cleanAdsOnPage, 2000);

        let scrollThrottle = null;
        const onScrollOrTouch = () => {
            if (scrollThrottle) return;
            scrollThrottle = setTimeout(() => {
                scrollThrottle = null;
                checkBottomAndLoad();
            }, 180);
        };
        window.addEventListener('scroll', onScrollOrTouch, { passive: true });
        window.addEventListener('touchmove', onScrollOrTouch, { passive: true });

        let timer = null;
        const ignoredMutSelector = '#p91-float-panel, #p91-picker-bar, #p91-player-bar, #p91-player-clock, #p91-seek-hud, #p91-toast, #p91-search-retry-bar, #p91-feed-overlay, #p91-feed-drawer, .p91-thumb-box, .p91-preview-video, .vjs-control-bar, .vjs-loading-spinner, .vjs-text-track-display';
        const obs = new MutationObserver((mutations) => {
            if (feedOpen) return;
            const relevant = mutations.some((m) => {
                const el = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
                return el && !el.closest(ignoredMutSelector);
            });
            if (!relevant) return;
            clearTimeout(timer);
            timer = setTimeout(() => {
                bypassSearchCooldown();
                cleanAdsOnPage();
                enhanceVideoCards();
                setupInfiniteScroll();
                enhancePlayerPage();
                applyCustomHiddenRules();
            }, 300);
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.addEventListener('resize', applyRootFlags);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
