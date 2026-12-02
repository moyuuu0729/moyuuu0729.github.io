// ==UserScript==
// @name         Xpink-video 全能增強：已看過標記 / 潔淨封面 / 橫豎屏與片長標示 / AI篩選 / 有聲預覽 / 抖音模式
// @namespace    https://xpink-video.com/
// @version      1.5.2
// @description  為 xpink-video.com 打造已看過記錄與隱藏（僅抖音播放計入）、移除原站下載鈕與右上角雜物、封面右上角顯示橫豎屏與右下角顯示片長、直接從影片偵測方向與AI分類、無空位緊密排版、點封面有聲預覽再點進抖音模式與去廣告。
// @match        *://*.xpink-video.com/*
// @match        *://xpink-video.com/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @run-at       document-start
// @updateURL    https://moyuuu0729.github.io/xpink-plus.user.js
// @downloadURL  https://moyuuu0729.github.io/xpink-plus.user.js
// ==/UserScript==

(function () {
    'use strict';

    if (window.self !== window.top) return;

    const CFG_KEY = 'xpink_plus_cfg_v1';
    const WATCHED_KEY = 'xpink_plus_watched_v1';
    const MAX_WATCHED_ITEMS = 3000;

    const DEFAULT_CFG = {
        blockAds: true,
        infiniteScroll: true,
        orientFilter: 'all',  // 'all' | 'landscape' | 'portrait'
        aiFilter: 'all',      // 'all' | 'only' | 'exclude'
        watchedMode: 'mark',  // 'mark' | 'dim' | 'hide'
        playbackRate: 1.0,
        feedMuted: false,
        panelCollapsed: false
    };

    // AI 影片精準偵測規則（支援無標題卡片，從網址、標籤、內頁中繼資料與帳號比對）
    const AI_DETECT_RE = /(?:^|[^a-zA-Z0-9])(?:ai|aigc|deepfake|sora|kling|runway|luma|pika|hailuo|midjourney|flux|comfyui|stable\s*diffusion)(?:[^a-zA-Z0-9]|$)|(?:ai[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]|[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]ai)|(?:(?:^|[^a-zA-Z0-9])ai[_-][a-zA-Z0-9]+|[a-zA-Z0-9]+[_-]ai(?:[^a-zA-Z0-9]|$))|(?:人工智慧|人工智能|深度偽造|深度伪造)/i;

    const DOWNLOAD_ATTR_RE = /(?:download|dl[-_]?btn|save[-_]?btn|btn[-_]?dl|下載|下载|ダウンロード|保存)/i;
    const AD_DOMAIN_RE = /(?:exoclick|juicyads|trafficjunky|tsyndicate|realsrv|popads|adtng|adsco|onclickalgo|acscdn|twinrdsrv|stripchat|chaturbate|livejasmin|bongacams|doubleclick|googlesyndication|propellerads|adsterra|hilltopads)/i;
    const AD_MODAL_TEXT_RE = /(?:下载\s*app|下載\s*app|立即下载|立即下載|广告|廣告|赞助|贊助|博彩|澳门|澳門|彩票|同城|约炮|約炮|点击进入|點擊進入)/i;

    let cfg = loadCfg();
    let watchedSet = loadWatchedSet();
    let watchedSaveTimer = null;
    let lastAdToastTs = 0;
    let lastTouchTs = 0;
    let lastInlineScrubTs = 0;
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
    let feedNextUrl = '';
    let feedLoadingMore = false;
    const feedVisitedUrls = new Set();

    const orientCache = new Map();     // imageUrl -> 'landscape' | 'portrait'
    const videoMetaCache = new Map();  // streamUrl -> { orient, duration }
    const streamCache = new Map();     // pageUrl -> streamUrl
    const pageMetaCache = new Map();   // pageUrl -> { streamUrl, isAi }
    const hlsInstances = new Map();

    // 背景影片探測佇列（直接從影片串流偵測橫豎屏、片長與 AI）
    const probeQueue = [];
    let activeProbes = 0;
    const MAX_CONCURRENT_PROBES = 3;

    function injectNoReferrerMeta() {
        const head = document.head || document.documentElement;
        if (!head || document.getElementById('xp-no-referrer')) return;
        const meta = document.createElement('meta');
        meta.id = 'xp-no-referrer';
        meta.name = 'referrer';
        meta.content = 'no-referrer';
        head.appendChild(meta);
    }
    injectNoReferrerMeta();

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

    function normalizeVideoKey(url) {
        if (!url) return '';
        try {
            const u = new URL(url, location.origin);
            u.hash = '';
            return u.href;
        } catch {
            return String(url).split('#')[0];
        }
    }

    function loadWatchedSet() {
        try {
            const raw = GM_getValue(WATCHED_KEY, null);
            if (!raw) return new Set();
            const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
            return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x) : []);
        } catch {
            return new Set();
        }
    }

    function saveWatchedSet() {
        clearTimeout(watchedSaveTimer);
        watchedSaveTimer = setTimeout(() => {
            try {
                let arr = Array.from(watchedSet);
                if (arr.length > MAX_WATCHED_ITEMS) {
                    arr = arr.slice(arr.length - MAX_WATCHED_ITEMS);
                    watchedSet = new Set(arr);
                }
                GM_setValue(WATCHED_KEY, arr);
            } catch {}
        }, 250);
    }

    function isWatchedUrl(url) {
        const key = normalizeVideoKey(url);
        return Boolean(key && watchedSet.has(key));
    }

    function applyCardWatchedUI(card) {
        if (!card) return;
        const watched = isWatchedUrl(card.dataset.xpUrl);
        card.dataset.xpWatched = watched ? '1' : '0';

        const mediaBox = card.querySelector('.xp-media-box');
        if (!mediaBox) return;

        let badge = mediaBox.querySelector('.xp-watched-badge');
        if (watched) {
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'xp-watched-badge';
                badge.textContent = '✓ 已看過';
                mediaBox.appendChild(badge);
            }
        } else if (badge) {
            badge.remove();
        }
    }

    function markAsWatched(url) {
        const key = normalizeVideoKey(url);
        if (!key) return;
        const isNew = !watchedSet.has(key);
        if (isNew) {
            watchedSet.add(key);
            saveWatchedSet();
        }
        document.querySelectorAll('.xp-card-wrap').forEach((card) => {
            if (normalizeVideoKey(card.dataset.xpUrl) === key) {
                applyCardWatchedUI(card);
            }
        });
        if (isNew) applyRootFlags();
    }

    function clearAllWatched() {
        if (watchedSet.size === 0) {
            showToast('目前沒有已看過紀錄');
            return;
        }
        if (!confirm(`確定要清除全部 ${watchedSet.size} 筆「已看過」紀錄嗎？`)) return;
        watchedSet.clear();
        try { GM_setValue(WATCHED_KEY, []); } catch {}
        document.querySelectorAll('.xp-card-wrap').forEach((card) => applyCardWatchedUI(card));
        applyRootFlags();
        showToast('🗑 已清除所有已看過紀錄');
    }

    function getAiCountOnPage() {
        return document.querySelectorAll('.xp-card-wrap[data-xp-ai="1"]').length;
    }

    function getWatchedCountOnPage() {
        return document.querySelectorAll('.xp-card-wrap[data-xp-watched="1"]').length;
    }

    function getOrientLabel(mode = cfg.orientFilter) {
        if (mode === 'landscape') return '📺 只看橫屏';
        if (mode === 'portrait') return '📱 只看豎屏';
        return '📐 全部方向';
    }

    function getAiFilterLabel(mode = cfg.aiFilter) {
        const aiCnt = getAiCountOnPage();
        const suffix = aiCnt > 0 ? ` (${aiCnt})` : '';
        if (mode === 'only') return `🤖 只看 AI${suffix}`;
        if (mode === 'exclude') return `🚫 排除 AI${suffix}`;
        return `🤖 全部類型${suffix}`;
    }

    function getWatchedLabel(mode = cfg.watchedMode) {
        const cnt = getWatchedCountOnPage();
        const suffix = cnt > 0 ? ` (${cnt})` : '';
        if (mode === 'dim') return `🌫️ 淡化已看${suffix}`;
        if (mode === 'hide') return `🙈 隱藏已看${suffix}`;
        return `✓ 標記已看${suffix}`;
    }

    function detectIsAiVideo(text, extraUrls = []) {
        if (text && AI_DETECT_RE.test(String(text))) return true;
        for (const u of extraUrls) {
            if (/(?:\/tag\/ai(?:\/|$|\?)|\/category\/ai(?:\/|$|\?)|[?&](?:tag|q|keyword|s)=ai(?:&|$))/i.test(String(u))) {
                return true;
            }
        }
        return false;
    }

    function formatSec(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
    }

    // ==================== 1. 樣式注入 ====================
    const BASE_CSS = `
        /* 廣告隱藏 */
        html[data-xp-ads="true"] [id^="ad_"],
        html[data-xp-ads="true"] [id*="_ad_"],
        html[data-xp-ads="true"] [class*="ad-banner"],
        html[data-xp-ads="true"] [class*="ad_banner"],
        html[data-xp-ads="true"] [class*="adsbox"],
        html[data-xp-ads="true"] [class*="sponsor"],
        html[data-xp-ads="true"] [class*="popup-ad"],
        html[data-xp-ads="true"] [class*="ad-modal"],
        html[data-xp-ads="true"] [class*="interstitial"],
        html[data-xp-ads="true"] ins,
        html[data-xp-ads="true"] iframe[src*="exoclick"],
        html[data-xp-ads="true"] iframe[src*="juicyads"],
        html[data-xp-ads="true"] iframe[src*="trafficjunky"],
        html[data-xp-ads="true"] iframe[src*="tsyndicate"],
        html[data-xp-ads="true"] iframe[src*="popads"],
        html[data-xp-ads="true"] iframe[src*="adsterra"],
        html[data-xp-ads="true"] .xp-ad-hidden {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            width: 0 !important;
            height: 0 !important;
            pointer-events: none !important;
        }

        /* 隱藏原站封面的下載按鈕與原站右上角雜物 */
        .xp-card-wrap a[download],
        .xp-card-wrap a[href*="download"],
        .xp-card-wrap a[href*="/dl/"],
        .xp-card-wrap [class*="download" i]:not([class^="xp-"]),
        .xp-card-wrap [id*="download" i]:not([id^="xp-"]),
        .xp-card-wrap button[title*="下載"],
        .xp-card-wrap button[title*="下载"],
        .xp-card-wrap button[title*="Download" i],
        .xp-card-wrap a[title*="下載"],
        .xp-card-wrap a[title*="下载"],
        .xp-card-wrap a[title*="Download" i],
        .xp-card-wrap .xp-cover-clean-hidden {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            width: 0 !important;
            height: 0 !important;
            pointer-events: none !important;
        }

        /* 卡片外層網格項目（直接隱藏整格不留空白空位） */
        .xp-card-wrap {
            position: relative !important;
            transition: opacity 0.2s ease, filter 0.2s ease;
        }
        html[data-xp-orient="landscape"] .xp-card-wrap:not([data-xp-orient="landscape"]),
        html[data-xp-orient="portrait"] .xp-card-wrap:not([data-xp-orient="portrait"]),
        html[data-xp-ai="only"] .xp-card-wrap:not([data-xp-ai="1"]),
        html[data-xp-ai="exclude"] .xp-card-wrap[data-xp-ai="1"],
        html[data-xp-watched="hide"] .xp-card-wrap[data-xp-watched="1"]:not(.xp-previewing) {
            display: none !important;
        }
        html[data-xp-watched="dim"] .xp-card-wrap[data-xp-watched="1"]:not(.xp-previewing) {
            opacity: 0.42 !important;
            filter: grayscale(0.4) !important;
        }
        html[data-xp-watched="dim"] .xp-card-wrap[data-xp-watched="1"]:not(.xp-previewing):hover {
            opacity: 0.9 !important;
            filter: none !important;
        }

        /* 封面左上角：已看過徽章 */
        .xp-watched-badge {
            position: absolute !important;
            top: 7px !important;
            left: 7px !important;
            z-index: 18 !important;
            padding: 2px 7px !important;
            border-radius: 6px !important;
            background: rgba(15, 23, 42, 0.88) !important;
            border: 1px solid rgba(52, 211, 153, 0.65) !important;
            color: #6ee7b7 !important;
            font-size: 11px !important;
            font-weight: 700 !important;
            line-height: 1.3 !important;
            pointer-events: none !important;
            backdrop-filter: blur(4px);
            white-space: nowrap !important;
        }

        /* 封面右上角：橫豎屏標示 */
        .xp-orient-badge {
            position: absolute !important;
            top: 7px !important;
            right: 7px !important;
            z-index: 18 !important;
            padding: 2px 7px !important;
            border-radius: 6px !important;
            background: rgba(15, 17, 23, 0.86) !important;
            border: 1px solid rgba(255, 255, 255, 0.22) !important;
            color: #f8fafc !important;
            font-size: 11px !important;
            font-weight: 700 !important;
            line-height: 1.3 !important;
            pointer-events: none !important;
            backdrop-filter: blur(4px);
            white-space: nowrap !important;
        }
        .xp-orient-badge.portrait {
            background: rgba(236, 72, 153, 0.92) !important;
            border-color: transparent !important;
        }

        /* 封面右下角：影片片長標示 */
        .xp-duration-badge {
            position: absolute !important;
            bottom: 7px !important;
            right: 7px !important;
            z-index: 18 !important;
            padding: 2px 7px !important;
            border-radius: 6px !important;
            background: rgba(10, 12, 18, 0.86) !important;
            border: 1px solid rgba(255, 255, 255, 0.2) !important;
            color: #ffffff !important;
            font-size: 11px !important;
            font-weight: 700 !important;
            line-height: 1.3 !important;
            font-variant-numeric: tabular-nums !important;
            pointer-events: none !important;
            backdrop-filter: blur(4px);
            white-space: nowrap !important;
        }

        /* 抽屜標籤樣式 */
        .xp-badge {
            padding: 2px 7px !important;
            border-radius: 6px !important;
            background: rgba(15, 17, 23, 0.86) !important;
            border: 1px solid rgba(255, 255, 255, 0.22) !important;
            color: #f8fafc !important;
            font-size: 11px !important;
            font-weight: 700 !important;
            line-height: 1.3 !important;
            backdrop-filter: blur(4px);
            white-space: nowrap !important;
        }
        .xp-badge.portrait {
            background: rgba(236, 72, 153, 0.92) !important;
            border-color: transparent !important;
        }
        .xp-badge.ai {
            background: linear-gradient(135deg, #06b6d4, #6366f1) !important;
            border-color: transparent !important;
            color: #ffffff !important;
        }
        .xp-badge.watched {
            background: rgba(16, 185, 129, 0.9) !important;
            border-color: transparent !important;
            color: #ffffff !important;
        }

        /* 列表卡片內嵌預覽與進度條覆蓋層（點一下有聲預覽、再點一下直接進抖音模式） */
        .xp-inline-preview {
            position: absolute !important;
            inset: 0 !important;
            z-index: 25 !important;
            background: #000 !important;
            display: flex !important;
            flex-direction: column !important;
            justify-content: flex-end !important;
            overflow: hidden !important;
            border-radius: inherit !important;
            cursor: pointer !important;
        }
        .xp-inline-preview video {
            position: absolute !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            object-fit: contain !important;
            background: #000 !important;
            pointer-events: none !important;
        }
        .xp-inline-status {
            position: absolute !important;
            top: 50% !important;
            left: 50% !important;
            transform: translate(-50%, -50%) !important;
            z-index: 3 !important;
            padding: 4px 10px !important;
            border-radius: 999px !important;
            background: rgba(15, 17, 23, 0.88) !important;
            color: #fff !important;
            font-size: 11px !important;
            font-weight: 700 !important;
            white-space: nowrap !important;
            pointer-events: none !important;
        }
        .xp-inline-bar {
            position: relative !important;
            z-index: 4 !important;
            display: flex !important;
            align-items: center !important;
            gap: 6px !important;
            padding: 6px 8px !important;
            background: linear-gradient(to top, rgba(0, 0, 0, 0.92), rgba(0, 0, 0, 0.45)) !important;
            cursor: default !important;
        }
        .xp-inline-range {
            flex: 1 !important;
            height: 5px !important;
            accent-color: #ec4899 !important;
            cursor: pointer !important;
            margin: 0 !important;
        }
        .xp-inline-time {
            font-size: 10.5px !important;
            font-weight: 700 !important;
            color: #f8fafc !important;
            font-variant-numeric: tabular-nums !important;
            white-space: nowrap !important;
        }

        /* 無限滾動狀態條（預設隱藏，僅載入中或錯誤重試時出現） */
        #xp-infinite-bar {
            display: none;
            align-items: center;
            justify-content: center;
            gap: 10px;
            margin: 16px auto 28px;
            max-width: 680px;
            padding: 12px 16px;
            border-radius: 12px;
            background: rgba(20, 23, 34, 0.92);
            border: 1px solid rgba(236, 72, 153, 0.45);
            color: #f3f4f6;
            font-size: 13px;
            font-weight: 700;
        }

        /* 懸浮控制面板 */
        #xp-float-panel {
            position: fixed;
            right: 12px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483640;
            width: min(315px, calc(100vw - 24px));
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
        #xp-float-panel.collapsed { width: auto; border-radius: 999px; }
        #xp-float-panel.collapsed .xp-panel-body { display: none; }
        .xp-panel-head {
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
        .xp-panel-body {
            padding: 10px 12px 12px;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .xp-grid-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 6px;
        }
        .xp-btn {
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
        .xp-btn:active { transform: scale(0.96); }
        .xp-btn.accent {
            background: linear-gradient(135deg, #ec4899, #8b5cf6);
            border-color: transparent;
            color: #fff;
        }
        .xp-btn.ai-on {
            background: linear-gradient(135deg, #06b6d4, #6366f1);
            border-color: transparent;
            color: #fff;
        }
        .xp-btn.on {
            background: rgba(236, 72, 153, 0.32);
            border-color: rgba(244, 114, 182, 0.78);
            color: #fff;
        }
        .xp-btn.ok-on {
            background: rgba(16, 185, 129, 0.28);
            border-color: rgba(52, 211, 153, 0.75);
            color: #ecfdf5;
        }

        /* ==================== 抖音模式全螢幕視窗 ==================== */
        #xp-feed-overlay,
        #xp-feed-overlay *,
        #xp-feed-drawer,
        #xp-feed-drawer * {
            box-sizing: border-box !important;
        }
        #xp-feed-overlay {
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
        .xp-feed-track {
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
        .xp-feed-track.dragging { transition: none; }
        .xp-feed-slide {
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
        .xp-feed-poster {
            position: absolute;
            top: 52px;
            bottom: 136px;
            left: 0;
            right: 0;
            width: 100%;
            height: auto;
            object-fit: contain;
            opacity: 0.5;
            pointer-events: none;
            z-index: 1;
            transition: opacity 0.2s ease;
        }
        .xp-feed-video {
            position: relative;
            z-index: 2;
            width: 100%;
            height: 100%;
            max-height: 100%;
            object-fit: contain;
            background: transparent;
            pointer-events: none;
        }
        .xp-feed-status {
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
        .xp-feed-status a {
            color: #f9a8d4;
            text-decoration: underline;
            margin-left: 6px;
        }
        .xp-feed-center-icon {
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
        .xp-feed-center-icon.show {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1);
        }

        /* 頂部工具列 */
        #xp-feed-topbar {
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
        #xp-feed-topbar::-webkit-scrollbar { display: none; }
        .xp-fbtn {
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
        .xp-fbtn.active {
            background: rgba(236, 72, 153, 0.38);
            border-color: #ec4899;
            color: #fff;
        }
        .xp-fbtn.ai-active {
            background: linear-gradient(135deg, #06b6d4, #6366f1);
            border-color: transparent;
            color: #fff;
        }
        .xp-fbtn.ok-active {
            background: rgba(16, 185, 129, 0.36);
            border-color: #34d399;
            color: #ecfdf5;
        }

        /* 底部控制列與進度條 */
        #xp-feed-bottom-dock {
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
        #xp-feed-meta { font-size: 11.5px; font-weight: 700; color: #cbd5e1; }
        #xp-feed-title {
            font-size: 13.5px;
            font-weight: 700;
            color: #fff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .xp-feed-scrub-row { display: flex; align-items: center; gap: 8px; }
        #xp-feed-range { flex: 1; height: 6px; accent-color: #ec4899; cursor: pointer; margin: 0; }
        #xp-feed-time {
            flex-shrink: 0;
            font-size: 11px;
            font-weight: 700;
            color: #e5e7eb;
            font-variant-numeric: tabular-nums;
            min-width: 82px;
            text-align: right;
        }
        .xp-feed-ctrl-row {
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
        .xp-feed-ctrl-row::-webkit-scrollbar { display: none; }
        .xp-fcbtn {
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
        .xp-fcbtn.accent {
            background: linear-gradient(135deg, #ec4899, #8b5cf6);
            border-color: transparent;
            color: #fff;
        }

        /* 快轉即時畫面預覽浮窗 */
        #xp-seek-preview {
            position: fixed;
            top: 38%;
            left: 50%;
            transform: translate(-50%, -50%);
            z-index: 36;
            display: none;
            flex-direction: column;
            align-items: center;
            gap: 6px;
            padding: 8px 10px;
            border-radius: 12px;
            background: rgba(12, 14, 20, 0.94);
            border: 1px solid rgba(236, 72, 153, 0.65);
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.75);
            pointer-events: none;
        }
        #xp-seek-preview.show { display: flex; }
        #xp-seek-canvas {
            width: 176px;
            height: 100px;
            border-radius: 8px;
            background: #000;
            object-fit: contain;
        }
        #xp-seek-label {
            font-size: 12px;
            font-weight: 800;
            color: #fff;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
        }

        #xp-feed-hud {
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
        #xp-feed-hud.show { opacity: 1; }

        /* 選集抽屜 */
        #xp-feed-drawer {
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
        #xp-feed-drawer.open { display: block !important; }
        .xp-drawer-head {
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
        .xp-drawer-scroll {
            position: absolute !important;
            top: calc(52px + env(safe-area-inset-top, 0px)) !important;
            left: 0; right: 0; bottom: 0;
            overflow-y: auto !important;
            overflow-x: hidden !important;
            -webkit-overflow-scrolling: touch !important;
            touch-action: pan-y !important;
            padding: 10px 10px calc(40px + env(safe-area-inset-bottom, 0px)) !important;
        }
        .xp-drawer-grid {
            display: grid !important;
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            grid-auto-rows: max-content !important;
            gap: 10px !important;
            width: 100% !important;
            height: auto !important;
        }
        @media (min-width: 641px) {
            .xp-drawer-grid { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; }
        }
        .xp-drawer-item {
            position: relative !important;
            display: block !important;
            border-radius: 8px !important;
            overflow: hidden !important;
            background: #141720 !important;
            border: 2px solid transparent !important;
            cursor: pointer !important;
        }
        .xp-drawer-item.active { border-color: #ec4899 !important; }
        .xp-drawer-item.watched { opacity: 0.72 !important; }
        .xp-drawer-thumb {
            position: relative !important;
            display: block !important;
            width: 100% !important;
            height: 0 !important;
            padding-bottom: 56.25% !important;
            background: #07080c !important;
            overflow: hidden !important;
        }
        .xp-drawer-thumb img {
            position: absolute !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            object-fit: contain !important;
            display: block !important;
        }
        .xp-drawer-idx {
            position: absolute !important;
            top: 4px; left: 4px; z-index: 2;
            padding: 1px 6px;
            border-radius: 4px;
            background: rgba(0, 0, 0, 0.78);
            color: #fff;
            font-size: 10px;
            font-weight: 800;
        }
        .xp-drawer-tags {
            position: absolute !important;
            top: 4px; right: 4px; z-index: 2;
            display: flex;
            gap: 3px;
        }
        .xp-drawer-dur {
            position: absolute !important;
            bottom: 4px; right: 4px; z-index: 2;
            padding: 1px 5px;
            border-radius: 4px;
            background: rgba(0, 0, 0, 0.8);
            color: #fff;
            font-size: 10px;
            font-weight: 700;
            font-variant-numeric: tabular-nums;
        }
        .xp-drawer-caption {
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
        .xp-drawer-footer {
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

        #xp-toast {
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
        #xp-toast.show { opacity: 1; }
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
        root.dataset.xpAds = cfg.blockAds ? 'true' : 'false';
        root.dataset.xpInfinite = cfg.infiniteScroll ? 'true' : 'false';
        root.dataset.xpOrient = cfg.orientFilter || 'all';
        root.dataset.xpAi = cfg.aiFilter || 'all';
        root.dataset.xpWatched = cfg.watchedMode || 'mark';

        const orientBtn = document.getElementById('xp-btn-orient');
        if (orientBtn) {
            orientBtn.textContent = getOrientLabel();
            orientBtn.classList.toggle('on', cfg.orientFilter !== 'all');
        }
        const aiBtn = document.getElementById('xp-btn-ai');
        if (aiBtn) {
            aiBtn.textContent = getAiFilterLabel();
            aiBtn.classList.toggle('ai-on', cfg.aiFilter === 'only');
            aiBtn.classList.toggle('on', cfg.aiFilter === 'exclude');
        }
        const watchedBtn = document.getElementById('xp-btn-watched');
        if (watchedBtn) {
            watchedBtn.textContent = getWatchedLabel();
            watchedBtn.classList.toggle('ok-on', cfg.watchedMode === 'dim');
            watchedBtn.classList.toggle('on', cfg.watchedMode === 'hide');
        }
        const feedAiBtn = document.getElementById('xp-feed-ai-btn');
        if (feedAiBtn) {
            feedAiBtn.textContent = getAiFilterLabel();
        }
        const feedWatchedBtn = document.getElementById('xp-feed-watched-btn');
        if (feedWatchedBtn) {
            feedWatchedBtn.textContent = getWatchedLabel();
            feedWatchedBtn.classList.toggle('ok-active', cfg.watchedMode === 'dim');
            feedWatchedBtn.classList.toggle('active', cfg.watchedMode === 'hide');
        }
    }

    function showToast(msg) {
        if (!document.body) return;
        let el = document.getElementById('xp-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'xp-toast';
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

    // ==================== 2. 廣告與封面多餘按鈕（下載鈕、原站右上角雜物）清理 ====================
    function isExternalAdUrl(rawUrl) {
        const str = String(rawUrl || '').trim();
        if (!str || str === 'about:blank' || str.startsWith('javascript:')) return true;
        if (str.startsWith('#') || str.startsWith('blob:') || str.startsWith('data:')) return false;
        try {
            const targetHost = new URL(str, location.origin).hostname;
            if (AD_DOMAIN_RE.test(targetHost)) return true;
            if (/(?:twimg\.com|xpink-video\.com)$/i.test(targetHost)) return false;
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
            if (typeof win.open === 'function' && !win.__xpOpenHooked) {
                const origOpen = win.open.bind(win);
                win.open = function (url, target, features) {
                    if (cfg.blockAds && isExternalAdUrl(url)) {
                        notifyAdBlocked('🛡️ 已攔截彈窗廣告');
                        return null;
                    }
                    return origOpen(url, target, features);
                };
                win.__xpOpenHooked = true;
            }
            if (win.document && typeof win.document.createElement === 'function' && !win.document.__xpCreateHooked) {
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
                win.document.__xpCreateHooked = true;
            }
        });
    }

    function cleanAdsOnPage() {
        if (!cfg.blockAds || feedOpen || document.hidden) return;
        let removedOverlay = false;

        document.querySelectorAll('div, section, aside, a, dialog').forEach((el) => {
            if (el.id?.startsWith('xp-') || el.classList.contains('xp-ad-hidden')) return;
            if (el.closest('#xp-float-panel, #xp-feed-overlay, #xp-feed-drawer')) return;
            if (el.querySelector('video, header, nav, main, .xp-card-wrap')) return;

            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed') return;

            const z = parseInt(cs.zIndex, 10) || 0;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            const isFullscreen = rect.width >= window.innerWidth * 0.75 && rect.height >= window.innerHeight * 0.5;
            const isBanner = z >= 15 && (rect.width >= window.innerWidth * 0.6 || rect.height <= 150);
            const hasExtLink = Array.from(el.querySelectorAll('a[href]')).some((a) => isExternalAdUrl(a.href));
            const hasAdText = AD_MODAL_TEXT_RE.test(el.textContent || '');
            const looksLikeAd = isFullscreen || hasExtLink || hasAdText || /popup|modal|overlay|interstitial|float_ad/i.test(String(el.className || '') + String(el.id || ''));

            if (looksLikeAd || (isBanner && el.querySelector('img'))) {
                el.classList.add('xp-ad-hidden');
                removedOverlay = true;
            }
        });

        if (removedOverlay && !feedOpen) {
            if (getComputedStyle(document.body).overflow === 'hidden') document.body.style.overflow = '';
            if (getComputedStyle(document.documentElement).overflow === 'hidden') document.documentElement.style.overflow = '';
        }
    }

    // 隱藏原站封面的下載按鈕與原站右上角角標／按鈕（保留腳本自建徽章）
    function cleanCardOverlays(card, mediaBox, coverImg) {
        if (!card || !mediaBox || !coverImg) return;
        const mRect = mediaBox.getBoundingClientRect();
        const hasMediaRect = mRect.width > 30 && mRect.height > 30;

        card.querySelectorAll('a, button, span, div, i').forEach((el) => {
            if (el === card || el === mediaBox || el === coverImg) return;
            if (el.contains(coverImg)) return;
            if (Array.from(el.classList).some((c) => c.startsWith('xp-'))) return;
            if (el.closest('.xp-inline-preview')) return;

            const tag = el.tagName;
            const cls = typeof el.className === 'string' ? el.className : '';
            const idStr = el.id || '';
            const titleAttr = el.getAttribute('title') || '';
            const ariaAttr = el.getAttribute('aria-label') || '';
            const hrefAttr = el.getAttribute('href') || '';
            const onclickAttr = el.getAttribute('onclick') || '';
            const shortText = (el.textContent || '').replace(/\s+/g, ' ').trim();

            const isDownloadControl =
                el.hasAttribute('download') ||
                DOWNLOAD_ATTR_RE.test(`${cls} ${idStr} ${titleAttr} ${ariaAttr} ${hrefAttr} ${onclickAttr}`) ||
                ((tag === 'A' || tag === 'BUTTON') && shortText.length <= 16 && /(?:下載|下载|download|保存|儲存|dl)/i.test(shortText));

            if (isDownloadControl) {
                el.classList.add('xp-cover-clean-hidden');
                return;
            }

            const cs = getComputedStyle(el);
            const isOverlay = cs.position === 'absolute' || cs.position === 'fixed';
            if (!isOverlay) return;

            if (mediaBox.contains(el) && (tag === 'A' || tag === 'BUTTON')) {
                const eRect = el.getBoundingClientRect();
                if (!hasMediaRect || eRect.width < mRect.width * 0.75 || eRect.height < mRect.height * 0.75) {
                    el.classList.add('xp-cover-clean-hidden');
                    return;
                }
            }

            if (hasMediaRect) {
                const eRect = el.getBoundingClientRect();
                if (eRect.width > 0 && eRect.height > 0 && (eRect.width < mRect.width * 0.8 || eRect.height < mRect.height * 0.8)) {
                    const inTopRight =
                        eRect.top >= mRect.top - 12 &&
                        eRect.top <= mRect.top + mRect.height * 0.42 &&
                        eRect.right >= mRect.left + mRect.width * 0.55 &&
                        eRect.right <= mRect.right + 12;

                    if (inTopRight) {
                        el.classList.add('xp-cover-clean-hidden');
                    }
                }
            }
        });
    }

    // ==================== 3. 跨網域串流解析與直接從影片偵測方向 / 片長 / AI ====================
    function ensureHlsLibrary() {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (window.Hls || pageWin?.Hls) return Promise.resolve(window.Hls || pageWin.Hls);
        return new Promise((resolve) => {
            const existing = document.getElementById('xp-hls-lib');
            if (existing) {
                existing.addEventListener('load', () => resolve(window.Hls || pageWin?.Hls || null), { once: true });
                return;
            }
            const sc = document.createElement('script');
            sc.id = 'xp-hls-lib';
            sc.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
            sc.onload = () => resolve(window.Hls || pageWin?.Hls || null);
            sc.onerror = () => resolve(null);
            (document.head || document.documentElement).appendChild(sc);
        });
    }

    function parseOrientFromUrl(url) {
        if (!url) return '';
        const m = String(url).match(/\/(\d{3,4})x(\d{3,4})(?:\/|\.|_|\?|$)/);
        if (m) {
            const w = parseInt(m[1], 10);
            const h = parseInt(m[2], 10);
            if (w > 0 && h > 0) return w >= h ? 'landscape' : 'portrait';
        }
        return '';
    }

    // 直接載入影片中繼資料，同時取得真實橫豎屏與片長
    function detectVideoStreamMeta(streamUrl) {
        if (!streamUrl) return Promise.resolve({ orient: '', duration: '' });
        if (videoMetaCache.has(streamUrl)) return Promise.resolve(videoMetaCache.get(streamUrl));

        const urlOrient = parseOrientFromUrl(streamUrl);

        return new Promise((resolve) => {
            const v = document.createElement('video');
            v.preload = 'metadata';
            v.muted = true;
            v.playsInline = true;
            v.referrerPolicy = 'no-referrer';

            let hlsObj = null;
            let done = false;
            const finish = (orientVal, durSec) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                if (hlsObj) {
                    try { hlsObj.destroy(); } catch {}
                    hlsObj = null;
                }
                try {
                    v.pause();
                    v.removeAttribute('src');
                    v.load();
                } catch {}
                const finalOrient = orientVal || urlOrient;
                const finalDur = Number.isFinite(durSec) && durSec > 0 ? formatSec(durSec) : '';
                const result = { orient: finalOrient, duration: finalDur };
                if (finalOrient || finalDur) videoMetaCache.set(streamUrl, result);
                resolve(result);
            };

            const timer = setTimeout(() => finish(urlOrient, NaN), 6000);
            v.addEventListener('loadedmetadata', () => {
                const o = (v.videoWidth > 0 && v.videoHeight > 0)
                    ? (v.videoWidth >= v.videoHeight ? 'landscape' : 'portrait')
                    : urlOrient;
                finish(o, v.duration);
            });
            v.addEventListener('error', () => finish(urlOrient, NaN));

            if (/\.m3u8(?:\?|$|#)/i.test(streamUrl) && !v.canPlayType('application/vnd.apple.mpegurl')) {
                ensureHlsLibrary().then((HlsLib) => {
                    if (done) return;
                    if (HlsLib && HlsLib.isSupported()) {
                        let parsedOrient = urlOrient;
                        hlsObj = new HlsLib({ autoStartLoad: true, maxBufferLength: 2 });
                        hlsObj.on(HlsLib.Events.MANIFEST_PARSED, () => {
                            const lvl = hlsObj?.levels?.[0];
                            if (lvl && lvl.width > 0 && lvl.height > 0) {
                                parsedOrient = lvl.width >= lvl.height ? 'landscape' : 'portrait';
                            }
                        });
                        hlsObj.on(HlsLib.Events.LEVEL_LOADED, (_e, data) => {
                            const dur = data?.details?.totalduration;
                            if (Number.isFinite(dur) && dur > 0) {
                                finish(parsedOrient, dur);
                            }
                        });
                        hlsObj.on(HlsLib.Events.ERROR, (_e, d) => {
                            if (d?.fatal) finish(parsedOrient, NaN);
                        });
                        hlsObj.loadSource(streamUrl);
                        hlsObj.attachMedia(v);
                    } else {
                        v.src = streamUrl;
                    }
                });
            } else {
                v.src = streamUrl;
            }
        });
    }

    function detectImageOrient(url) {
        if (!url) return Promise.resolve('');
        if (orientCache.has(url)) return Promise.resolve(orientCache.get(url));
        return new Promise((resolve) => {
            const img = new Image();
            img.referrerPolicy = 'no-referrer';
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

    function extractStreamAndMetaFromHtml(html, baseUrl) {
        const normalized = html
            .replace(/\\u002f/gi, '/')
            .replace(/\\\//g, '/')
            .replace(/&amp;/g, '&');

        let streamUrl = '';

        const directMatches = normalized.match(/(?:https?:)?\/\/[^"'\s<>]+\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>]*)?/gi) || [];
        const mp4Hit = directMatches.find((u) => /\.mp4(?:\?|$)/i.test(u) && !AD_DOMAIN_RE.test(u));
        if (mp4Hit) {
            try { streamUrl = new URL(mp4Hit, baseUrl).href; } catch {}
        }
        if (!streamUrl) {
            for (const u of directMatches) {
                try {
                    const abs = new URL(u, baseUrl).href;
                    if (!AD_DOMAIN_RE.test(abs)) {
                        streamUrl = abs;
                        break;
                    }
                } catch {}
            }
        }

        const doc = new DOMParser().parseFromString(html, 'text/html');
        if (!streamUrl) {
            const vEl = doc.querySelector('video source[src], video[data-source], video[src], [data-video-url], [data-src*=".mp4"], [data-src*=".m3u8"]');
            const vSrc = vEl?.getAttribute('src') || vEl?.getAttribute('data-source') || vEl?.getAttribute('data-video-url') || vEl?.getAttribute('data-src') || '';
            if (vSrc && !vSrc.startsWith('blob:') && !AD_DOMAIN_RE.test(vSrc)) {
                try { streamUrl = new URL(vSrc, baseUrl).href; } catch {}
            }
        }

        if (!streamUrl) {
            const b64Re = /["']([A-Za-z0-9+/=]{28,})["']/g;
            let m;
            while ((m = b64Re.exec(html)) !== null) {
                try {
                    const dec = atob(m[1]);
                    const hit = dec.match(/https?:\/\/[^\s"'<>]+\.(?:mp4|m3u8|webm)(?:\?[^\s"'<>]*)?/i);
                    if (hit && !AD_DOMAIN_RE.test(hit[0])) {
                        streamUrl = hit[0];
                        break;
                    }
                } catch {}
            }
        }

        const metaTexts = [
            doc.title || '',
            doc.querySelector('meta[name="keywords"]')?.getAttribute('content') || '',
            doc.querySelector('meta[name="description"]')?.getAttribute('content') || '',
            doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || '',
            doc.body?.textContent || ''
        ].join(' ');
        const hrefs = Array.from(doc.querySelectorAll('a[href]')).map((a) => a.getAttribute('href') || '');
        const isAi = detectIsAiVideo(`${metaTexts} ${baseUrl}`, hrefs);

        return { streamUrl, isAi };
    }

    function resolveViaGM(targetUrl) {
        return new Promise((resolve) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                resolve(null);
                return;
            }
            let settled = false;
            const done = (val) => {
                if (settled) return;
                settled = true;
                resolve(val);
            };

            const req = GM_xmlhttpRequest({
                method: 'GET',
                url: targetUrl,
                headers: { 'Referer': '' },
                timeout: 8000,
                onreadystatechange(res) {
                    const fUrl = res.finalUrl || '';
                    if (fUrl && /\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(fUrl)) {
                        try { req.abort(); } catch {}
                        done({ streamUrl: fUrl, isAi: detectIsAiVideo(`${targetUrl} ${fUrl}`) });
                    }
                },
                onload(res) {
                    const fUrl = res.finalUrl || targetUrl;
                    if (/\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(fUrl)) {
                        done({ streamUrl: fUrl, isAi: detectIsAiVideo(`${targetUrl} ${fUrl}`) });
                        return;
                    }
                    const parsed = extractStreamAndMetaFromHtml(res.responseText || '', fUrl);
                    done(parsed);
                },
                onerror() { done(null); },
                ontimeout() { done(null); }
            });
        });
    }

    async function resolvePageMetaAndStream(pageUrl) {
        if (!pageUrl) return { streamUrl: '', isAi: false };
        if (pageMetaCache.has(pageUrl)) return pageMetaCache.get(pageUrl);

        if (/\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(pageUrl)) {
            const resObj = { streamUrl: pageUrl, isAi: detectIsAiVideo(pageUrl) };
            streamCache.set(pageUrl, pageUrl);
            pageMetaCache.set(pageUrl, resObj);
            return resObj;
        }

        const gmRes = await resolveViaGM(pageUrl);
        if (gmRes && (gmRes.streamUrl || gmRes.isAi)) {
            if (gmRes.streamUrl) streamCache.set(pageUrl, gmRes.streamUrl);
            pageMetaCache.set(pageUrl, gmRes);
            return gmRes;
        }

        try {
            const res = await fetch(pageUrl, { credentials: 'include', redirect: 'follow' });
            if (res.ok) {
                const finalUrl = res.url || pageUrl;
                if (/\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(finalUrl)) {
                    const resObj = { streamUrl: finalUrl, isAi: detectIsAiVideo(`${pageUrl} ${finalUrl}`) };
                    streamCache.set(pageUrl, finalUrl);
                    pageMetaCache.set(pageUrl, resObj);
                    return resObj;
                }
                const html = await res.text();
                const parsed = extractStreamAndMetaFromHtml(html, finalUrl);
                if (parsed.streamUrl) streamCache.set(pageUrl, parsed.streamUrl);
                pageMetaCache.set(pageUrl, parsed);
                return parsed;
            }
        } catch {}

        const empty = { streamUrl: '', isAi: detectIsAiVideo(pageUrl) };
        pageMetaCache.set(pageUrl, empty);
        return empty;
    }

    async function resolveStreamUrl(item) {
        if (item.source) return item.source;
        if (streamCache.has(item.url)) return streamCache.get(item.url);
        const meta = await resolvePageMetaAndStream(item.url);
        return meta.streamUrl || '';
    }

    async function attachVideoSource(videoEl, streamUrl, keyId = null, onReadyPlay = null) {
        if (!videoEl || !streamUrl) return 'none';
        if (keyId !== null && hlsInstances.has(keyId)) {
            try { hlsInstances.get(keyId).destroy(); } catch {}
            hlsInstances.delete(keyId);
        }

        videoEl.referrerPolicy = 'no-referrer';
        videoEl.removeAttribute('crossorigin');

        const isHls = /\.m3u8(?:\?|$|#)/i.test(streamUrl);
        if (isHls && !videoEl.canPlayType('application/vnd.apple.mpegurl')) {
            const HlsLib = await ensureHlsLibrary();
            if (HlsLib && HlsLib.isSupported()) {
                const hls = new HlsLib({ enableWorker: true });
                hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
                    if (typeof onReadyPlay === 'function') onReadyPlay(videoEl);
                });
                hls.loadSource(streamUrl);
                hls.attachMedia(videoEl);
                if (keyId !== null) hlsInstances.set(keyId, hls);
                return 'hls';
            }
        }
        videoEl.src = streamUrl;
        videoEl.load();
        return 'native';
    }

    // ==================== 4. 完整網格卡片定位與直接從影片偵測 ====================
    function countVideoLinks(el) {
        let count = 0;
        for (const a of el.querySelectorAll('a[href]')) {
            if (isExternalAdUrl(a.href)) continue;
            const img = a.querySelector('img');
            if (!img) continue;
            const rect = img.getBoundingClientRect();
            if (rect.width === 0 || rect.width >= 60) count++;
            if (count > 1) return count;
        }
        return count;
    }

    function findGridItemContainer(a) {
        let cur = a;
        while (cur && cur.parentElement && cur.parentElement !== document.body && cur.parentElement !== document.documentElement) {
            const parent = cur.parentElement;
            const pTag = parent.tagName;
            if (pTag === 'MAIN' || pTag === 'SECTION' || pTag === 'HEADER' || pTag === 'NAV' || pTag === 'FOOTER') {
                break;
            }
            if (countVideoLinks(parent) > 1) {
                return cur;
            }
            cur = parent;
        }
        return a.closest('article, .card, .item, .video-item, .twi, li') || a.parentElement || a;
    }

    function isLikelyVideoLink(a) {
        if (!a || !a.href) return false;
        if (a.closest('#xp-float-panel, #xp-feed-overlay, #xp-feed-drawer, header, nav, footer')) return false;
        if (a.hasAttribute('download') || DOWNLOAD_ATTR_RE.test(a.getAttribute('href') || '')) return false;
        if (isExternalAdUrl(a.href)) return false;
        const img = a.querySelector('img');
        if (!img) return false;
        const rect = img.getBoundingClientRect();
        if (rect.width > 0 && rect.width < 60) return false;
        return true;
    }

    function extractCardInfo(card, a, img, baseUrl = location.href) {
        let url = '';
        try { url = new URL(a.getAttribute('href'), baseUrl).href; } catch {}

        const rawPoster = img.getAttribute('src') || img.dataset?.src || img.getAttribute('data-src') || img.dataset?.original || '';
        let poster = '';
        if (rawPoster) {
            try { poster = new URL(rawPoster, baseUrl).href; } catch { poster = rawPoster; }
        }

        const inlineVideo = card.querySelector('video[data-source], video source[src], video[src]');
        const rawSource = inlineVideo?.getAttribute('data-source') || inlineVideo?.getAttribute('src') || a.dataset?.video || card.dataset?.video || '';
        let source = '';
        if (rawSource && !rawSource.startsWith('blob:')) {
            try { source = new URL(rawSource, baseUrl).href; } catch { source = rawSource; }
        }

        const textParts = [];
        const cardHrefs = [];
        let domDuration = '';

        card.querySelectorAll('a[href]').forEach((link) => {
            if (link.closest('.xp-inline-preview') || link.classList.contains('xp-cover-clean-hidden')) return;
            const h = link.getAttribute('href') || '';
            if (h) cardHrefs.push(h);
            const t = (link.getAttribute('title') || link.textContent || '').trim();
            if (t) textParts.push(t);
        });
        card.querySelectorAll('h1, h2, h3, h4, p, span, div').forEach((node) => {
            if (node.closest('.xp-inline-preview')) return;
            if (Array.from(node.classList).some((c) => c.startsWith('xp-'))) return;
            if (node.children.length === 0) {
                const t = (node.textContent || '').trim();
                if (t) {
                    if (!domDuration && /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(t)) {
                        domDuration = t;
                    }
                    textParts.push(t);
                }
            }
        });

        const titleEl = card.querySelector('h1, h2, h3, h4, .title, [class*="title"]');
        const title = (
            a.getAttribute('title') ||
            titleEl?.textContent ||
            textParts.find((t) => t.length >= 2 && !/^\d{1,2}:\d{2}/.test(t)) ||
            img.getAttribute('alt') ||
            url.split('/').filter(Boolean).pop() ||
            '影片'
        ).replace(/\s+/g, ' ').trim();

        const combinedText = `${title} ${textParts.join(' ')} ${img.getAttribute('alt') || ''} ${url}`;
        const isAi = detectIsAiVideo(combinedText, cardHrefs);

        return {
            url,
            poster,
            source,
            title,
            isAi,
            orient: card.dataset?.xpOrient || '',
            duration: card.dataset?.xpDuration || domDuration || ''
        };
    }

    // 更新卡片資料屬性與封面標示（右上角：橫豎屏、右下角：片長）
    function applyCardMeta(card, { orient, isAi, duration } = {}) {
        if (!card) return;
        const mediaBox = card.querySelector('.xp-media-box');

        if (isAi) card.dataset.xpAi = '1';

        if (orient) {
            card.dataset.xpOrient = orient;
            if (mediaBox) {
                let ob = mediaBox.querySelector('.xp-orient-badge');
                if (!ob) {
                    ob = document.createElement('span');
                    ob.className = 'xp-orient-badge';
                    mediaBox.appendChild(ob);
                }
                ob.classList.toggle('portrait', orient === 'portrait');
                ob.textContent = orient === 'portrait' ? '📱 豎屏' : '📺 橫屏';
            }
        }

        if (duration) {
            card.dataset.xpDuration = duration;
            if (mediaBox) {
                let db = mediaBox.querySelector('.xp-duration-badge');
                if (!db) {
                    db = document.createElement('span');
                    db.className = 'xp-duration-badge';
                    mediaBox.appendChild(db);
                }
                db.textContent = duration;
            }
        }
    }

    function syncCardMetaByUrl(url, meta) {
        const key = normalizeVideoKey(url);
        if (!key) return;
        document.querySelectorAll('.xp-card-wrap').forEach((card) => {
            if (normalizeVideoKey(card.dataset.xpUrl) === key) {
                applyCardMeta(card, meta);
            }
        });
    }

    function enqueueVideoProbe(task) {
        probeQueue.push(task);
        pumpProbeQueue();
    }

    function pumpProbeQueue() {
        while (activeProbes < MAX_CONCURRENT_PROBES && probeQueue.length > 0) {
            const task = probeQueue.shift();
            if (!task || !task.card?.isConnected) continue;
            activeProbes++;
            runVideoProbe(task).finally(() => {
                activeProbes--;
                pumpProbeQueue();
            });
        }
    }

    async function runVideoProbe({ card, info }) {
        try {
            let streamUrl = info.source || '';
            let pageAi = info.isAi;

            if (!streamUrl) {
                const meta = await resolvePageMetaAndStream(info.url);
                streamUrl = meta.streamUrl || '';
                if (meta.isAi) pageAi = true;
            }

            if (streamUrl) {
                info.source = streamUrl;
                streamCache.set(info.url, streamUrl);
                if (detectIsAiVideo(streamUrl)) pageAi = true;

                // 先從網址解析度立即更新一次橫豎屏，再非同步抓取真實片長與解析度
                const quickOrient = parseOrientFromUrl(streamUrl);
                if (quickOrient && card.isConnected) {
                    info.orient = quickOrient;
                    applyCardMeta(card, { orient: quickOrient, isAi: pageAi });
                }

                const vMeta = await detectVideoStreamMeta(streamUrl);
                if (vMeta.orient) info.orient = vMeta.orient;
                if (vMeta.duration) info.duration = vMeta.duration;
            }

            if (pageAi) info.isAi = true;
            if (card.isConnected) {
                applyCardMeta(card, { orient: info.orient, isAi: info.isAi, duration: info.duration });
                applyRootFlags();
            }
        } catch {}
    }

    // ==================== 5. 列表卡片強化與原地有聲預覽（只預覽不算已看過） ====================
    function closeAllInlinePreviews(exceptContainer = null) {
        document.querySelectorAll('.xp-inline-preview').forEach((box) => {
            if (exceptContainer && box.parentElement === exceptContainer) return;
            const parentCard = box.closest('.xp-card-wrap');
            if (parentCard) parentCard.classList.remove('xp-previewing');
            const v = box.querySelector('video');
            if (v) {
                try { v.pause(); v.removeAttribute('src'); v.load(); } catch {}
            }
            box.remove();
        });
    }

    async function openInlineCardPreview(card, mediaBox, item, triggerMode = 'click') {
        if (!mediaBox || mediaBox.querySelector('.xp-inline-preview')) return;
        closeAllInlinePreviews(mediaBox);

        if (card) card.classList.add('xp-previewing');

        const wrap = document.createElement('div');
        wrap.className = 'xp-inline-preview';
        wrap.dataset.xpTrigger = triggerMode;
        wrap.innerHTML = `
            <video playsinline webkit-playsinline referrerpolicy="no-referrer" preload="metadata" loop></video>
            <div class="xp-inline-status">⏳ 載入預覽...</div>
            <div class="xp-inline-bar">
                <input type="range" class="xp-inline-range" min="0" max="1000" value="0">
                <span class="xp-inline-time">00:00 / 00:00</span>
            </div>
        `;

        const video = wrap.querySelector('video');
        const statusEl = wrap.querySelector('.xp-inline-status');
        const barEl = wrap.querySelector('.xp-inline-bar');
        const rangeEl = wrap.querySelector('.xp-inline-range');
        const timeEl = wrap.querySelector('.xp-inline-time');

        video.muted = false;
        video.volume = 1;
        if (triggerMode === 'click') {
            try { video.load(); } catch {}
        }

        ['click', 'pointerdown', 'touchstart', 'touchend'].forEach((evt) => {
            barEl.addEventListener(evt, (e) => {
                e.stopPropagation();
                if (evt === 'click') e.preventDefault();
            });
        });

        mediaBox.appendChild(wrap);

        let scrubbing = false;
        rangeEl.addEventListener('pointerdown', () => { scrubbing = true; });
        rangeEl.addEventListener('input', () => {
            if (Number.isFinite(video.duration) && video.duration > 0) {
                const target = (Number(rangeEl.value) / 1000) * video.duration;
                timeEl.textContent = `${formatSec(target)} / ${formatSec(video.duration)}`;
            }
        });
        const commitInlineSeek = () => {
            if (Number.isFinite(video.duration) && video.duration > 0) {
                video.currentTime = (Number(rangeEl.value) / 1000) * video.duration;
            }
            scrubbing = false;
            lastInlineScrubTs = Date.now();
        };
        rangeEl.addEventListener('change', commitInlineSeek);
        rangeEl.addEventListener('pointerup', commitInlineSeek);

        video.addEventListener('loadedmetadata', () => {
            const metaUpdate = {};
            if (video.videoWidth > 0 && video.videoHeight > 0) {
                metaUpdate.orient = video.videoWidth >= video.videoHeight ? 'landscape' : 'portrait';
                item.orient = metaUpdate.orient;
            }
            if (Number.isFinite(video.duration) && video.duration > 0) {
                metaUpdate.duration = formatSec(video.duration);
                item.duration = metaUpdate.duration;
            }
            if (card && (metaUpdate.orient || metaUpdate.duration)) {
                applyCardMeta(card, metaUpdate);
            }
        });

        video.addEventListener('timeupdate', () => {
            if (!scrubbing && Number.isFinite(video.duration) && video.duration > 0) {
                rangeEl.value = String(Math.round((video.currentTime / video.duration) * 1000));
                timeEl.textContent = `${formatSec(video.currentTime)} / ${formatSec(video.duration)}`;
            }
        });
        video.addEventListener('playing', () => {
            statusEl.style.display = 'none';
        });
        video.addEventListener('error', () => {
            statusEl.textContent = '⚠️ 串流無法播放';
        });

        const playWithSound = (v) => {
            v.muted = false;
            v.volume = 1;
            v.play().catch((err) => {
                if (!wrap.isConnected || (err && err.name === 'AbortError')) return;
                v.muted = true;
                v.play().catch(() => {});
            });
        };

        const streamUrl = item.source || streamCache.get(item.url) || await resolveStreamUrl(item);
        if (!wrap.isConnected) return;

        if (!streamUrl) {
            statusEl.textContent = '⚠️ 無法解析串流';
            return;
        }

        const mode = await attachVideoSource(video, streamUrl, null, playWithSound);
        if (mode !== 'hls') {
            playWithSound(video);
        }
    }

    function enhanceCardsOnPage() {
        document.querySelectorAll('a[href]').forEach((a) => {
            if (!isLikelyVideoLink(a)) return;
            const img = a.querySelector('img');
            const card = findGridItemContainer(a);
            if (!card) return;

            const mediaBox = img.parentElement || a;

            if (card.dataset.xpEnhanced === '1') {
                cleanCardOverlays(card, mediaBox, img);
                return;
            }

            card.dataset.xpEnhanced = '1';
            card.classList.add('xp-card-wrap');
            mediaBox.classList.add('xp-media-box');
            if (getComputedStyle(mediaBox).position === 'static') {
                mediaBox.style.position = 'relative';
            }

            cleanCardOverlays(card, mediaBox, img);
            setTimeout(() => {
                if (card.isConnected) cleanCardOverlays(card, mediaBox, img);
            }, 400);

            const info = extractCardInfo(card, a, img, location.href);
            card.dataset.xpUrl = info.url;
            card.dataset.xpTitle = info.title;
            card.dataset.xpPoster = info.poster;
            card.dataset.xpAi = info.isAi ? '1' : '0';
            if (info.source) streamCache.set(info.url, info.source);

            applyCardWatchedUI(card);

            if (img.complete && img.naturalWidth > 0) {
                const initOrient = img.naturalWidth >= img.naturalHeight ? 'landscape' : 'portrait';
                applyCardMeta(card, { orient: initOrient, isAi: info.isAi, duration: info.duration });
            } else {
                img.loading = 'eager';
                applyCardMeta(card, { orient: '', isAi: info.isAi, duration: info.duration });
                detectImageOrient(info.poster || img.src).then((imgOrient) => {
                    if (!card.dataset.xpOrient && imgOrient) {
                        applyCardMeta(card, { orient: imgOrient, isAi: info.isAi });
                    }
                });
            }

            enqueueVideoProbe({ card, info });

            const onCoverClick = (e) => {
                e.preventDefault();
                e.stopPropagation();

                if (e.target.closest('.xp-inline-bar') || Date.now() - lastInlineScrubTs < 260) {
                    return;
                }

                const activeWrap = mediaBox.querySelector('.xp-inline-preview');
                if (!activeWrap) {
                    openInlineCardPreview(card, mediaBox, info, 'click');
                } else {
                    const startItem = Object.assign({}, info, {
                        orient: card.dataset.xpOrient || info.orient,
                        duration: card.dataset.xpDuration || info.duration,
                        isAi: card.dataset.xpAi === '1' || info.isAi,
                        source: streamCache.get(info.url) || info.source
                    });
                    openFeedMode(startItem);
                }
            };

            a.addEventListener('click', onCoverClick, true);
            if (!a.contains(mediaBox)) {
                mediaBox.addEventListener('click', onCoverClick, true);
            }

            let hoverTimer = null;
            mediaBox.addEventListener('mouseenter', () => {
                if (Date.now() - lastTouchTs < 800) return;
                hoverTimer = setTimeout(() => {
                    if (!mediaBox.querySelector('.xp-inline-preview')) {
                        openInlineCardPreview(card, mediaBox, info, 'hover');
                    }
                }, 420);
            });
            mediaBox.addEventListener('mouseleave', () => {
                clearTimeout(hoverTimer);
                const activeWrap = mediaBox.querySelector('.xp-inline-preview');
                if (activeWrap && activeWrap.dataset.xpTrigger === 'hover') {
                    closeAllInlinePreviews();
                }
            });
        });

        applyRootFlags();
    }

    // ==================== 6. 滑到底部自動載入下一頁 ====================
    function findNextPageUrl(doc, baseUrl) {
        const selectors = [
            'a[rel="next"][href]',
            '.pagination a.next-page[href]',
            '.pagination a.next[href]',
            'a.next[href]'
        ];
        for (const sel of selectors) {
            const el = doc.querySelector(sel);
            const raw = el?.getAttribute('href') || '';
            if (raw && raw !== '#' && !raw.startsWith('javascript:')) {
                try { return new URL(raw, baseUrl).href; } catch {}
            }
        }

        for (const a of doc.querySelectorAll('a[href]')) {
            const txt = (a.textContent || '').trim();
            const href = a.getAttribute('href') || '';
            if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
            if (/^(?:»|›|>>|下一[页頁]|次へ|next)$/i.test(txt)) {
                try { return new URL(href, baseUrl).href; } catch {}
            }
        }

        try {
            const u = new URL(baseUrl);
            const m = u.pathname.match(/\/page[-/](\d+)/i);
            const curPage = m ? parseInt(m[1], 10) : (parseInt(u.searchParams.get('page') || '1', 10) || 1);
            const nextPage = curPage + 1;
            for (const a of doc.querySelectorAll('a[href]')) {
                const raw = a.getAttribute('href') || '';
                if (raw.includes(`page-${nextPage}`) || raw.includes(`page/${nextPage}`) || raw.includes(`page=${nextPage}`)) {
                    return new URL(raw, baseUrl).href;
                }
            }
        } catch {}
        return '';
    }

    function setInfiniteBar(visible, html = '') {
        const bar = document.getElementById('xp-infinite-bar');
        if (!bar) return;
        if (!visible || !cfg.infiniteScroll) {
            bar.style.display = 'none';
            bar.innerHTML = '';
            return;
        }
        bar.style.display = 'flex';
        bar.innerHTML = html;
    }

    async function loadNextPageOnSite(force = false) {
        if ((!cfg.infiniteScroll && !force) || infLoading || infDone) return false;

        const firstCard = document.querySelector('.xp-card-wrap');
        const listContainer = firstCard?.parentElement;
        if (!listContainer) return false;

        if (!infNextUrl) infNextUrl = findNextPageUrl(document, location.href);
        if (!infNextUrl || infVisitedUrls.has(infNextUrl)) {
            infDone = true;
            setInfiniteBar(false);
            return false;
        }

        const targetUrl = infNextUrl;
        infLoading = true;
        setInfiniteBar(true, `⏳ 正在載入第 ${infLoadedPages + 1} 頁...`);

        try {
            const res = await fetch(targetUrl, { credentials: 'include' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');

            const existingUrls = new Set(
                Array.from(document.querySelectorAll('.xp-card-wrap')).map((el) => el.dataset.xpUrl).filter(Boolean)
            );

            const candidateCards = [];
            doc.querySelectorAll('a[href]').forEach((a) => {
                if (!isLikelyVideoLink(a)) return;
                const card = findGridItemContainer(a);
                if (!card || candidateCards.includes(card)) return;
                let abs = '';
                try { abs = new URL(a.getAttribute('href'), targetUrl).href; } catch {}
                if (abs && !existingUrls.has(abs)) {
                    existingUrls.add(abs);
                    candidateCards.push(card);
                }
            });

            if (candidateCards.length === 0) {
                infDone = true;
                setInfiniteBar(false);
                return false;
            }

            const frag = document.createDocumentFragment();
            candidateCards.forEach((c) => frag.appendChild(document.importNode(c, true)));
            listContainer.appendChild(frag);

            infVisitedUrls.add(targetUrl);
            infLoadedPages++;
            infNextUrl = findNextPageUrl(doc, targetUrl);

            cleanAdsOnPage();
            enhanceCardsOnPage();

            if (!infNextUrl || infVisitedUrls.has(infNextUrl)) {
                infDone = true;
            }
            setInfiniteBar(false);
            return true;
        } catch {
            setInfiniteBar(true, `⚠️ 第 ${infLoadedPages + 1} 頁載入失敗 <button type="button" id="xp-inf-retry" class="xp-btn accent" style="padding:3px 10px;">點擊重試</button>`);
            document.getElementById('xp-inf-retry')?.addEventListener('click', () => loadNextPageOnSite(false));
            return false;
        } finally {
            infLoading = false;
        }
    }

    function setupInfiniteScroll() {
        const firstCard = document.querySelector('.xp-card-wrap');
        const listContainer = firstCard?.parentElement;
        if (!listContainer) return;

        infVisitedUrls.add(location.href);
        if (!infNextUrl && !infDone) infNextUrl = findNextPageUrl(document, location.href);

        let bar = document.getElementById('xp-infinite-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'xp-infinite-bar';
            listContainer.insertAdjacentElement('afterend', bar);
        }

        if (!infNextUrl) {
            infDone = true;
            setInfiniteBar(false);
            return;
        }

        if (!infObserver && 'IntersectionObserver' in window) {
            infObserver = new IntersectionObserver((entries) => {
                if (entries.some((e) => e.isIntersecting)) loadNextPageOnSite(false);
            }, { rootMargin: '900px 0px' });
            infObserver.observe(bar);
        }
    }

    // ==================== 7. 抖音模式（已看過篩選＋橫滑快轉可上下調範圍＋指定起始影片） ====================
    function passFeedFilters(item) {
        if (cfg.aiFilter === 'only' && !item.isAi) return false;
        if (cfg.aiFilter === 'exclude' && item.isAi) return false;
        if (cfg.orientFilter !== 'all' && item.orient && item.orient !== cfg.orientFilter) return false;
        if (cfg.watchedMode === 'hide' && isWatchedUrl(item.url)) return false;
        return true;
    }

    function collectFeedItemsFromDoc(doc, baseUrl, existingUrls = new Set()) {
        const items = [];
        doc.querySelectorAll('a[href]').forEach((a) => {
            if (!isLikelyVideoLink(a)) return;
            const img = a.querySelector('img');
            const card = findGridItemContainer(a);
            if (!card) return;

            const info = extractCardInfo(card, a, img, baseUrl);
            if (!info.url || existingUrls.has(info.url)) return;
            existingUrls.add(info.url);

            if (doc === document) {
                if (card.dataset.xpOrient) info.orient = card.dataset.xpOrient;
                if (card.dataset.xpDuration) info.duration = card.dataset.xpDuration;
                if (card.dataset.xpAi === '1') info.isAi = true;
            }
            if (streamCache.has(info.url)) info.source = streamCache.get(info.url);
            else if (info.source) streamCache.set(info.url, info.source);

            items.push(info);
        });
        return items;
    }

    async function fetchFeedNextPage(targetUrl, existingUrls) {
        try {
            const res = await fetch(targetUrl, { credentials: 'include' });
            if (!res.ok) return { items: [], nextUrl: '' };
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const nextUrl = findNextPageUrl(doc, targetUrl);
            let raw = collectFeedItemsFromDoc(doc, targetUrl, existingUrls);

            if (cfg.orientFilter !== 'all' && raw.length > 0) {
                await Promise.all(raw.map(async (it) => {
                    if (!it.orient && it.poster) it.orient = await detectImageOrient(it.poster);
                }));
            }
            const items = raw.filter(passFeedFilters);
            return { items, nextUrl };
        } catch {
            return { items: [], nextUrl: '' };
        }
    }

    function updateFeedClock() {
        const el = document.getElementById('xp-feed-clock');
        if (!el) return;
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        el.textContent = feedClockShowSeconds
            ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
            : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function openFeedMode(startItem = null) {
        if (feedOpen) return;
        const targetStart = startItem && typeof startItem === 'object' && startItem.url ? startItem : null;

        closeAllInlinePreviews();
        enhanceCardsOnPage();
        document.querySelectorAll('video').forEach((v) => { try { v.pause(); } catch {} });

        feedOpen = true;
        feedIndex = 0;
        feedItems = [];
        feedNextUrl = '';
        feedVisitedUrls.clear();
        document.documentElement.style.overflow = 'hidden';

        const overlay = document.createElement('div');
        overlay.id = 'xp-feed-overlay';
        overlay.innerHTML = `
            <div id="xp-feed-topbar">
                <button type="button" id="xp-feed-close" class="xp-fbtn">✕ 退出</button>
                <button type="button" id="xp-feed-watched-btn" class="xp-fbtn ${cfg.watchedMode === 'hide' ? 'active' : (cfg.watchedMode === 'dim' ? 'ok-active' : '')}">${getWatchedLabel()}</button>
                <button type="button" id="xp-feed-ai-btn" class="xp-fbtn ${cfg.aiFilter === 'only' ? 'ai-active' : (cfg.aiFilter === 'exclude' ? 'active' : '')}">${getAiFilterLabel()}</button>
                <button type="button" id="xp-feed-orient-btn" class="xp-fbtn ${cfg.orientFilter !== 'all' ? 'active' : ''}">${getOrientLabel()}</button>
                <button type="button" id="xp-feed-drawer-btn" class="xp-fbtn">☰ 選集</button>
                <span id="xp-feed-counter" class="xp-fbtn">0 / 0</span>
                <button type="button" id="xp-feed-clock" class="xp-fbtn">00:00</button>
            </div>
            <div id="xp-feed-track" class="xp-feed-track"></div>
            <div id="xp-seek-preview">
                <canvas id="xp-seek-canvas" width="320" height="180"></canvas>
                <div id="xp-seek-label">00:00</div>
            </div>
            <div id="xp-feed-bottom-dock">
                <div id="xp-feed-meta"></div>
                <div id="xp-feed-title"></div>
                <div class="xp-feed-scrub-row">
                    <input type="range" id="xp-feed-range" min="0" max="1000" value="0" />
                    <span id="xp-feed-time">00:00 / 00:00</span>
                </div>
                <div class="xp-feed-ctrl-row">
                    <button type="button" class="xp-fcbtn" data-fseek="-10">⏪ -10s</button>
                    <button type="button" class="xp-fcbtn accent" id="xp-fc-play">⏯ 播放</button>
                    <button type="button" class="xp-fcbtn" data-fseek="10">+10s ⏩</button>
                    <button type="button" class="xp-fcbtn" id="xp-fc-speed">${cfg.playbackRate}x</button>
                    <button type="button" class="xp-fcbtn" id="xp-fc-mute">${cfg.feedMuted ? '🔇 靜音' : '🔊 有聲'}</button>
                    <button type="button" class="xp-fcbtn" id="xp-fc-fs">⛶ 全螢幕</button>
                    <button type="button" class="xp-fcbtn" id="xp-fc-orig">🔗 原頁</button>
                </div>
            </div>
            <div id="xp-feed-hud"></div>
        `;
        document.body.appendChild(overlay);

        document.getElementById('xp-feed-drawer')?.remove();
        const drawerEl = document.createElement('div');
        drawerEl.id = 'xp-feed-drawer';
        drawerEl.innerHTML = `
            <div class="xp-drawer-head">
                <span id="xp-drawer-title">播放選集 (0)</span>
                <button type="button" id="xp-drawer-close" class="xp-fbtn">✕ 關閉</button>
            </div>
            <div id="xp-drawer-scroll" class="xp-drawer-scroll">
                <div id="xp-drawer-grid" class="xp-drawer-grid"></div>
            </div>
        `;
        document.body.appendChild(drawerEl);

        ['touchstart', 'touchmove', 'touchend', 'wheel'].forEach((evt) => {
            drawerEl.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
        });

        const topbar = overlay.querySelector('#xp-feed-topbar');
        const bottomDock = overlay.querySelector('#xp-feed-bottom-dock');
        const track = overlay.querySelector('#xp-feed-track');
        const hud = overlay.querySelector('#xp-feed-hud');
        const counterEl = overlay.querySelector('#xp-feed-counter');
        const metaEl = overlay.querySelector('#xp-feed-meta');
        const titleEl = overlay.querySelector('#xp-feed-title');
        const rangeEl = overlay.querySelector('#xp-feed-range');
        const timeEl = overlay.querySelector('#xp-feed-time');
        const watchedBtn = overlay.querySelector('#xp-feed-watched-btn');
        const aiBtn = overlay.querySelector('#xp-feed-ai-btn');
        const orientBtn = overlay.querySelector('#xp-feed-orient-btn');
        const seekPreviewBox = overlay.querySelector('#xp-seek-preview');
        const seekCanvas = overlay.querySelector('#xp-seek-canvas');
        const seekLabel = overlay.querySelector('#xp-seek-label');
        const seekCtx = seekCanvas.getContext('2d');
        const drawerScroll = drawerEl.querySelector('#xp-drawer-scroll');
        const drawerGrid = drawerEl.querySelector('#xp-drawer-grid');

        [topbar, bottomDock].forEach((bar) => {
            ['touchstart', 'touchmove', 'touchend'].forEach((evt) => {
                bar.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
            });
        });

        let scrubbing = false;
        let hudTimer = null;
        let lastNavDir = 1;

        const getSlides = () => Array.from(track.querySelectorAll(':scope > .xp-feed-slide'));
        const getSlide = (i) => getSlides()[i] || null;
        const getCurrentVideo = () => getSlide(feedIndex)?.querySelector('video') || null;

        const showHud = (text, ms = 700) => {
            hud.textContent = text;
            hud.classList.add('show');
            clearTimeout(hudTimer);
            if (ms > 0) hudTimer = setTimeout(() => hud.classList.remove('show'), ms);
        };

        const updateSeekPreview = (video, targetSec, rangeSec = null) => {
            if (!video || !Number.isFinite(video.duration)) return;
            seekPreviewBox.classList.add('show');
            const rangeSuffix = rangeSec ? ` · 範圍 ${rangeSec}s (↕調範圍)` : '';
            seekLabel.textContent = `${formatSec(targetSec)} / ${formatSec(video.duration)}${rangeSuffix}`;
            try {
                if (video.videoWidth > 0 && video.videoHeight > 0) {
                    seekCtx.fillStyle = '#000';
                    seekCtx.fillRect(0, 0, seekCanvas.width, seekCanvas.height);
                    const ratio = Math.min(seekCanvas.width / video.videoWidth, seekCanvas.height / video.videoHeight);
                    const dw = video.videoWidth * ratio;
                    const dh = video.videoHeight * ratio;
                    seekCtx.drawImage(video, (seekCanvas.width - dw) / 2, (seekCanvas.height - dh) / 2, dw, dh);
                }
            } catch {}
        };

        const hideSeekPreview = () => {
            seekPreviewBox.classList.remove('show');
        };

        const tryPlayVideo = (v) => {
            if (!v || !feedOpen) return;
            const wantMuted = Boolean(cfg.feedMuted);
            v.muted = wantMuted;
            v.playbackRate = Number(cfg.playbackRate) || 1.0;
            delete v.dataset.xpTempMuted;
            v.play().catch((err) => {
                if (!feedOpen || (err && err.name === 'AbortError')) return;
                if (!wantMuted) {
                    v.muted = true;
                    v.dataset.xpTempMuted = '1';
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
            if (isWatchedUrl(item.url)) parts.push('✓ 已看過');
            if (item.isAi) parts.push('🤖 AI 影片');
            if (item.orient === 'portrait') parts.push('📱 豎屏');
            else if (item.orient === 'landscape') parts.push('📺 橫屏');
            if (item.duration) parts.push(`⏱ ${item.duration}`);
            metaEl.textContent = parts.join(' · ') || '🎬 影片';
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
            const item = feedItems[idx];
            if (item) {
                const metaUpdate = {};
                if (video.videoWidth > 0 && video.videoHeight > 0) {
                    metaUpdate.orient = video.videoWidth >= video.videoHeight ? 'landscape' : 'portrait';
                    item.orient = metaUpdate.orient;
                }
                if (Number.isFinite(video.duration) && video.duration > 0) {
                    metaUpdate.duration = formatSec(video.duration);
                    item.duration = metaUpdate.duration;
                }
                if (metaUpdate.orient || metaUpdate.duration) {
                    syncCardMetaByUrl(item.url, metaUpdate);
                    if (idx === feedIndex) syncBottomDock(item);
                }
            }

            if (!feedOpen || idx !== feedIndex || cfg.orientFilter === 'all') return false;
            if (!video.videoWidth || !video.videoHeight) return false;
            const orient = video.videoWidth >= video.videoHeight ? 'landscape' : 'portrait';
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
            const st = slide?.querySelector('.xp-feed-status');
            if (!st) return;
            st.innerHTML = `${msg} <a href="${item.url}" target="_blank" rel="noopener">🔗 原頁觀看</a>`;
            st.style.pointerEvents = 'auto';
            st.style.display = 'block';
        };

        const buildSlide = (item, idx) => {
            const slide = document.createElement('div');
            slide.className = 'xp-feed-slide';
            slide.innerHTML = `
                ${item.poster ? `<img class="xp-feed-poster" referrerpolicy="no-referrer" src="${item.poster}" alt="" />` : ''}
                <video class="xp-feed-video" playsinline webkit-playsinline referrerpolicy="no-referrer" preload="metadata" loop></video>
                <div class="xp-feed-status">⏳ 正在載入影片...</div>
                <div class="xp-feed-center-icon">▶</div>
            `;
            const video = slide.querySelector('video');
            const posterEl = slide.querySelector('.xp-feed-poster');
            const statusEl = slide.querySelector('.xp-feed-status');

            video.addEventListener('loadedmetadata', () => checkOrientAndSkip(idx, video));
            video.addEventListener('playing', () => {
                if (statusEl) statusEl.style.display = 'none';
                if (posterEl) posterEl.style.opacity = '0';
                markAsWatched(item.url);
                if (idx === feedIndex) syncBottomDock(item);
            });
            video.addEventListener('waiting', () => {
                if (idx === feedIndex && statusEl) {
                    statusEl.textContent = '⏳ 緩衝中...';
                    statusEl.style.display = 'block';
                }
            });
            video.addEventListener('error', () => {
                if (idx === feedIndex) {
                    const code = video.error ? ` (${video.error.code})` : '';
                    showSlideError(slide, item, `⚠️ 串流無法播放${code}`);
                }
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
            let footer = drawerGrid.querySelector('.xp-drawer-footer');
            if (!footer) {
                footer = document.createElement('button');
                footer.type = 'button';
                footer.className = 'xp-drawer-footer';
                footer.addEventListener('click', () => loadMoreFeed(6));
                drawerGrid.appendChild(footer);
            }
            footer.textContent = text;
            footer.disabled = !clickable;
            footer.style.opacity = clickable ? '1' : '0.65';
        };

        const renderDrawer = (appendOnly = false) => {
            const filterTag = cfg.aiFilter === 'only' ? ' · 🤖 AI 專區' : (cfg.aiFilter === 'exclude' ? ' · 排除 AI' : '');
            drawerEl.querySelector('#xp-drawer-title').textContent = `播放選集${filterTag} (${feedItems.length})`;
            if (!appendOnly) drawerGrid.innerHTML = '';

            const existingFooter = drawerGrid.querySelector('.xp-drawer-footer');
            const existingCount = drawerGrid.querySelectorAll('.xp-drawer-item').length;
            const frag = document.createDocumentFragment();

            for (let idx = existingCount; idx < feedItems.length; idx++) {
                const item = feedItems[idx];
                const watched = isWatchedUrl(item.url);
                const cell = document.createElement('div');
                cell.className = `xp-drawer-item ${idx === feedIndex ? 'active' : ''}${watched ? ' watched' : ''}`;
                cell.innerHTML = `
                    <div class="xp-drawer-thumb">
                        ${item.poster ? `<img referrerpolicy="no-referrer" src="${item.poster}" loading="lazy" alt="" />` : ''}
                        <span class="xp-drawer-idx">#${idx + 1}</span>
                        <div class="xp-drawer-tags">
                            ${watched ? '<span class="xp-badge watched">✓</span>' : ''}
                            ${item.isAi ? '<span class="xp-badge ai">AI</span>' : ''}
                            ${item.orient ? `<span class="xp-badge ${item.orient === 'portrait' ? 'portrait' : ''}">${item.orient === 'portrait' ? '豎' : '橫'}</span>` : ''}
                        </div>
                        ${item.duration ? `<span class="xp-drawer-dur">${item.duration}</span>` : ''}
                    </div>
                    <div class="xp-drawer-caption"></div>
                `;
                cell.querySelector('.xp-drawer-caption').textContent = item.title;
                cell.addEventListener('click', () => {
                    drawerEl.classList.remove('open');
                    goToSlide(idx);
                });
                frag.appendChild(cell);
            }

            if (existingFooter) drawerGrid.insertBefore(frag, existingFooter);
            else drawerGrid.appendChild(frag);

            drawerGrid.querySelectorAll('.xp-drawer-item').forEach((el, i) => el.classList.toggle('active', i === feedIndex));
            const hasMore = Boolean(feedNextUrl && !feedVisitedUrls.has(feedNextUrl));
            updateDrawerFooter(hasMore ? '📥 點此載入下一頁（或往下滑自動載入）' : `🏁 已載入全部（共 ${feedItems.length} 部）`, hasMore);
        };

        const loadMoreFeed = async (maxPages = 6) => {
            if (feedLoadingMore || !feedNextUrl || feedVisitedUrls.has(feedNextUrl)) return false;
            feedLoadingMore = true;
            if (drawerEl.classList.contains('open')) updateDrawerFooter('⏳ 正在載入下一頁...', false);

            try {
                const existingUrls = new Set(feedItems.map((it) => it.url));
                let added = 0;
                let attempts = 0;
                while (feedNextUrl && !feedVisitedUrls.has(feedNextUrl) && attempts < maxPages) {
                    attempts++;
                    const urlToFetch = feedNextUrl;
                    feedVisitedUrls.add(urlToFetch);
                    const { items, nextUrl } = await fetchFeedNextPage(urlToFetch, existingUrls);
                    feedNextUrl = nextUrl;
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
                feedLoadingMore = false;
            }
        };

        const rebuildFeedList = async (preferredStartItem = null) => {
            hlsInstances.forEach((h) => { try { h.destroy(); } catch {} });
            hlsInstances.clear();
            track.innerHTML = '';
            feedItems = [];
            feedIndex = 0;
            feedVisitedUrls.clear();

            const existing = new Set();
            let raw = collectFeedItemsFromDoc(document, location.href, existing);
            if (cfg.orientFilter !== 'all') {
                await Promise.all(raw.map(async (it) => { if (!it.orient && it.poster) it.orient = await detectImageOrient(it.poster); }));
            }
            feedItems = raw.filter(passFeedFilters);
            feedNextUrl = infNextUrl || findNextPageUrl(document, location.href);
            feedVisitedUrls.add(location.href);

            let startIdx = 0;
            if (preferredStartItem && preferredStartItem.url) {
                startIdx = feedItems.findIndex((it) => it.url === preferredStartItem.url);
                if (startIdx === -1) {
                    feedItems.unshift(Object.assign({}, preferredStartItem));
                    startIdx = 0;
                }
            }

            if (feedItems.length === 0 && feedNextUrl) {
                showHud('⏳ 正在跨頁搜尋符合條件的影片...', 0);
                await loadMoreFeed(8);
                hud.classList.remove('show');
            }

            if (!feedOpen) return;
            if (feedItems.length === 0) {
                counterEl.textContent = '0 / 0';
                syncBottomDock(null);
                showHud('⚠️ 找不到符合目前篩選條件的影片', 1800);
                return;
            }
            goToSlide(startIdx, true);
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
                        const p = sl.querySelector('.xp-feed-poster');
                        if (p) p.style.opacity = '0.5';
                        delete sl.dataset.loaded;
                    }
                }
            });

            const slide = getSlide(idx);
            const video = slide?.querySelector('video');
            const statusEl = slide?.querySelector('.xp-feed-status');
            if (!video) return;

            bindProgress(video);
            if (slide.dataset.loaded !== '1') {
                if (statusEl) {
                    statusEl.textContent = '⏳ 正在解析串流...';
                    statusEl.style.pointerEvents = 'none';
                    statusEl.style.display = 'block';
                }
                const streamUrl = item.source || streamCache.get(item.url) || await resolveStreamUrl(item);
                if (!feedOpen || idx !== feedIndex) return;

                if (!streamUrl) {
                    showSlideError(slide, item, '⚠️ 無法解析此影片串流');
                    return;
                }
                slide.dataset.loaded = '1';
                const mode = await attachVideoSource(video, streamUrl, idx, tryPlayVideo);
                if (mode !== 'hls') tryPlayVideo(video);
            } else {
                if (!checkOrientAndSkip(idx, video)) tryPlayVideo(video);
            }

            if (idx + 1 < feedItems.length) resolveStreamUrl(feedItems[idx + 1]).catch(() => {});
            if (idx >= feedItems.length - 3) loadMoreFeed(4);
        };

        const goToSlide = (targetIdx, instant = false) => {
            syncSlidesDOM();
            if (!feedItems.length) return;
            const clamped = Math.max(0, Math.min(targetIdx, feedItems.length - 1));
            if (clamped !== feedIndex) lastNavDir = clamped > feedIndex ? 1 : -1;
            feedIndex = clamped;
            if (instant) {
                track.classList.add('dragging');
                track.style.transform = `translate3d(0, -${feedIndex * 100}%, 0)`;
                void track.offsetHeight;
                track.classList.remove('dragging');
            } else {
                track.classList.remove('dragging');
                track.style.transform = `translate3d(0, -${feedIndex * 100}%, 0)`;
            }
            counterEl.textContent = `${feedIndex + 1} / ${feedItems.length}`;
            activateSlide(feedIndex);
        };
        feedGoToSlide = goToSlide;

        const SCRUB_RANGES = [15, 30, 60, 90, 180, 300, 600];
        const DEFAULT_RANGE_IDX = 3;
        let scrubRangeIdx = DEFAULT_RANGE_IDX;
        let hAnchorX = 0;
        let hAnchorY = 0;
        let currentScrubTarget = 0;

        let tStartX = 0, tStartY = 0, gesture = null, scrubStart = 0, lastTap = 0;
        track.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            tStartX = e.touches[0].clientX;
            tStartY = e.touches[0].clientY;
            gesture = null;
            scrubStart = getCurrentVideo()?.currentTime || 0;
            currentScrubTarget = scrubStart;
        }, { passive: true });

        track.addEventListener('touchmove', (e) => {
            if (e.touches.length !== 1) return;
            const curX = e.touches[0].clientX;
            const curY = e.touches[0].clientY;
            const dx = curX - tStartX;
            const dy = curY - tStartY;
            if (!gesture) {
                if (Math.hypot(dx, dy) < 12) return;
                gesture = Math.abs(dy) >= Math.abs(dx) ? 'v' : 'h';
                if (gesture === 'v') {
                    track.classList.add('dragging');
                } else {
                    scrubRangeIdx = DEFAULT_RANGE_IDX;
                    hAnchorX = curX;
                    hAnchorY = curY;
                    currentScrubTarget = scrubStart;
                }
            }
            if (gesture === 'v') {
                const off = (feedIndex === 0 && dy > 0) || (feedIndex === feedItems.length - 1 && dy < 0) ? dy * 0.28 : dy;
                track.style.transform = `translate3d(0, calc(-${feedIndex * 100}% + ${off}px), 0)`;
            } else if (gesture === 'h') {
                const v = getCurrentVideo();
                if (v && Number.isFinite(v.duration)) {
                    const dyStep = curY - hAnchorY;
                    const STEP_PX = 42;
                    if (Math.abs(dyStep) >= STEP_PX) {
                        const steps = Math.trunc(-dyStep / STEP_PX);
                        const nextIdx = Math.max(0, Math.min(SCRUB_RANGES.length - 1, scrubRangeIdx + steps));
                        if (nextIdx !== scrubRangeIdx) {
                            scrubRangeIdx = nextIdx;
                            scrubStart = currentScrubTarget;
                            hAnchorX = curX;
                        }
                        hAnchorY = curY;
                    }

                    const activeRange = SCRUB_RANGES[scrubRangeIdx];
                    const dxFromAnchor = curX - hAnchorX;
                    const delta = Math.round((dxFromAnchor / Math.max(240, window.innerWidth)) * activeRange);
                    currentScrubTarget = Math.max(0, Math.min(v.duration, scrubStart + delta));
                    updateSeekPreview(v, currentScrubTarget, activeRange);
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
                hideSeekPreview();
                const v = getCurrentVideo();
                if (v && Number.isFinite(v.duration)) {
                    v.currentTime = currentScrubTarget;
                }
            } else if (Math.hypot(dx, dy) < 10 && !e.target.closest('button, input, a')) {
                const v = getCurrentVideo();
                const icon = getSlide(feedIndex)?.querySelector('.xp-feed-center-icon');
                if (v) {
                    if (v.dataset.xpTempMuted === '1') {
                        v.muted = Boolean(cfg.feedMuted);
                        delete v.dataset.xpTempMuted;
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
            if (v && Number.isFinite(v.duration)) {
                const target = (Number(rangeEl.value) / 1000) * v.duration;
                timeEl.textContent = `${formatSec(target)} / ${formatSec(v.duration)}`;
                updateSeekPreview(v, target);
            }
        });
        const commitScrub = () => {
            const v = getCurrentVideo();
            if (v && Number.isFinite(v.duration)) v.currentTime = (Number(rangeEl.value) / 1000) * v.duration;
            scrubbing = false;
            hideSeekPreview();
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

        overlay.querySelector('#xp-fc-play').addEventListener('click', () => {
            const v = getCurrentVideo();
            if (v) v.paused ? v.play().catch(() => {}) : v.pause();
        });

        overlay.querySelector('#xp-fc-speed').addEventListener('click', (e) => {
            const speeds = [0.75, 1.0, 1.25, 1.5, 2.0];
            cfg.playbackRate = speeds[(speeds.indexOf(cfg.playbackRate) + 1) % speeds.length];
            saveCfg();
            e.target.textContent = `${cfg.playbackRate}x`;
            const v = getCurrentVideo();
            if (v) v.playbackRate = cfg.playbackRate;
        });

        overlay.querySelector('#xp-fc-mute').addEventListener('click', (e) => {
            cfg.feedMuted = !cfg.feedMuted;
            saveCfg();
            e.target.textContent = cfg.feedMuted ? '🔇 靜音' : '🔊 有聲';
            const v = getCurrentVideo();
            if (v) { v.muted = cfg.feedMuted; delete v.dataset.xpTempMuted; }
        });

        overlay.querySelector('#xp-fc-fs').addEventListener('click', () => {
            const v = getCurrentVideo();
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            else if (overlay.requestFullscreen) overlay.requestFullscreen().catch(() => {});
            else if (v?.webkitEnterFullscreen) v.webkitEnterFullscreen();
        });

        overlay.querySelector('#xp-fc-orig').addEventListener('click', () => {
            const item = feedItems[feedIndex];
            if (item?.url) window.open(item.url, '_blank', 'noopener');
        });

        watchedBtn.addEventListener('click', () => {
            const seq = ['mark', 'dim', 'hide'];
            cfg.watchedMode = seq[(seq.indexOf(cfg.watchedMode) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            showHud(`已看過設定：${getWatchedLabel()}`, 1000);
            rebuildFeedList(null);
        });

        aiBtn.addEventListener('click', () => {
            const seq = ['all', 'only', 'exclude'];
            cfg.aiFilter = seq[(seq.indexOf(cfg.aiFilter) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            aiBtn.textContent = getAiFilterLabel();
            aiBtn.classList.toggle('ai-active', cfg.aiFilter === 'only');
            aiBtn.classList.toggle('active', cfg.aiFilter === 'exclude');
            rebuildFeedList(null);
        });

        orientBtn.addEventListener('click', () => {
            const seq = ['all', 'landscape', 'portrait'];
            cfg.orientFilter = seq[(seq.indexOf(cfg.orientFilter) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            orientBtn.textContent = getOrientLabel();
            orientBtn.classList.toggle('active', cfg.orientFilter !== 'all');
            rebuildFeedList(null);
        });

        overlay.querySelector('#xp-feed-drawer-btn').addEventListener('click', () => {
            renderDrawer(false);
            drawerEl.classList.add('open');
        });
        drawerEl.querySelector('#xp-drawer-close').addEventListener('click', () => drawerEl.classList.remove('open'));
        drawerScroll.addEventListener('scroll', () => {
            if (drawerScroll.scrollTop + drawerScroll.clientHeight >= drawerScroll.scrollHeight - 280) loadMoreFeed(4);
        }, { passive: true });

        overlay.querySelector('#xp-feed-close').addEventListener('click', closeFeedMode);
        overlay.querySelector('#xp-feed-clock').addEventListener('click', () => {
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
        rebuildFeedList(targetStart);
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
        document.getElementById('xp-feed-overlay')?.remove();
        document.getElementById('xp-feed-drawer')?.remove();
    }

    document.addEventListener('keydown', (e) => {
        if (!feedOpen || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
        const v = document.querySelectorAll('#xp-feed-track > .xp-feed-slide')[feedIndex]?.querySelector('video');
        if (e.key === 'Escape') closeFeedMode();
        else if (e.key === 'ArrowDown' && feedIndex < feedItems.length - 1) feedGoToSlide?.(feedIndex + 1);
        else if (e.key === 'ArrowUp' && feedIndex > 0) feedGoToSlide?.(feedIndex - 1);
        else if (e.key === 'ArrowLeft' && v) v.currentTime = Math.max(0, v.currentTime - 5);
        else if (e.key === 'ArrowRight' && v && Number.isFinite(v.duration)) v.currentTime = Math.min(v.duration, v.currentTime + 5);
        else if (e.code === 'Space' && v) { e.preventDefault(); v.paused ? v.play().catch(() => {}) : v.pause(); }
    });

    // ==================== 8. 懸浮控制面板 ====================
    function createFloatingPanel() {
        if (!document.body || document.getElementById('xp-float-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'xp-float-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        panel.innerHTML = `
            <div class="xp-panel-head" id="xp-panel-head">
                <span>⚡ Xpink 增強 v1.5.2</span>
                <div style="display:flex;gap:5px;">
                    <button type="button" id="xp-btn-feed-mini" class="xp-btn accent" style="padding:3px 8px;font-size:11px;">🎬 抖音</button>
                    <button type="button" id="xp-panel-toggle" class="xp-btn" style="padding:3px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="xp-panel-body">
                <button type="button" id="xp-btn-feed" class="xp-btn accent" style="width:100%;padding:8px;font-size:13px;">🎬 進入抖音上下滑動模式</button>
                <div class="xp-grid-2">
                    <button type="button" id="xp-btn-ai" class="xp-btn ${cfg.aiFilter === 'only' ? 'ai-on' : (cfg.aiFilter === 'exclude' ? 'on' : '')}">${getAiFilterLabel()}</button>
                    <button type="button" id="xp-btn-orient" class="xp-btn ${cfg.orientFilter !== 'all' ? 'on' : ''}">${getOrientLabel()}</button>
                    <button type="button" id="xp-btn-watched" class="xp-btn ${cfg.watchedMode === 'hide' ? 'on' : (cfg.watchedMode === 'dim' ? 'ok-on' : '')}">${getWatchedLabel()}</button>
                    <button type="button" id="xp-btn-clear-watched" class="xp-btn">🗑 清除已看</button>
                    <button type="button" id="xp-btn-inf" class="xp-btn ${cfg.infiniteScroll ? 'on' : ''}">♾️ 無限滾動</button>
                    <button type="button" id="xp-btn-ads" class="xp-btn ${cfg.blockAds ? 'on' : ''}">🛡️ 去廣告</button>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        const head = panel.querySelector('#xp-panel-head');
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

        panel.querySelector('#xp-btn-feed').addEventListener('click', () => openFeedMode(null));
        panel.querySelector('#xp-btn-feed-mini').addEventListener('click', () => openFeedMode(null));

        panel.querySelector('#xp-panel-toggle').addEventListener('click', () => {
            cfg.panelCollapsed = !cfg.panelCollapsed;
            saveCfg();
            panel.classList.toggle('collapsed', cfg.panelCollapsed);
            panel.querySelector('#xp-panel-toggle').textContent = cfg.panelCollapsed ? '展開' : '收合';
        });

        panel.querySelector('#xp-btn-ai').addEventListener('click', () => {
            const seq = ['all', 'only', 'exclude'];
            cfg.aiFilter = seq[(seq.indexOf(cfg.aiFilter) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            showToast(`AI 分類篩選：${getAiFilterLabel()}`);
        });

        panel.querySelector('#xp-btn-orient').addEventListener('click', () => {
            const seq = ['all', 'landscape', 'portrait'];
            cfg.orientFilter = seq[(seq.indexOf(cfg.orientFilter) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            showToast(`方向篩選：${getOrientLabel()}`);
        });

        panel.querySelector('#xp-btn-watched').addEventListener('click', () => {
            const seq = ['mark', 'dim', 'hide'];
            cfg.watchedMode = seq[(seq.indexOf(cfg.watchedMode) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            showToast(`已看過設定：${getWatchedLabel()}`);
        });

        panel.querySelector('#xp-btn-clear-watched').addEventListener('click', clearAllWatched);

        panel.querySelector('#xp-btn-inf').addEventListener('click', (e) => {
            cfg.infiniteScroll = !cfg.infiniteScroll;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.infiniteScroll);
            if (!cfg.infiniteScroll) setInfiniteBar(false);
            else if (!infDone) loadNextPageOnSite(false);
        });

        panel.querySelector('#xp-btn-ads').addEventListener('click', (e) => {
            cfg.blockAds = !cfg.blockAds;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.blockAds);
            if (cfg.blockAds) cleanAdsOnPage();
        });
    }

    // ==================== 9. 啟動與監聽 ====================
    injectStyles();
    applyRootFlags();
    installAdHooks();

    function checkBottomAndLoad() {
        if (!cfg.infiniteScroll || infLoading || infDone || !infNextUrl || feedOpen) return;
        const bar = document.getElementById('xp-infinite-bar');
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
        injectNoReferrerMeta();
        createFloatingPanel();
        cleanAdsOnPage();
        enhanceCardsOnPage();
        setupInfiniteScroll();
        setInterval(cleanAdsOnPage, 1500);

        document.addEventListener('touchstart', () => {
            lastTouchTs = Date.now();
        }, { passive: true, capture: true });

        // 點擊卡片以外空白處時關閉預覽
        document.addEventListener('click', (e) => {
            if (feedOpen) return;
            if (!e.target.closest('.xp-card-wrap')) {
                closeAllInlinePreviews();
            }
        });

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
                enhanceCardsOnPage();
                setupInfiniteScroll();
            }, 350);
        });
        obs.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
})();
