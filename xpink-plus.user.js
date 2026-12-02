// ==UserScript==
// @name         Xpink-video 全能增強：已看過標記 / 潔淨封面 / 橫豎屏與AI篩選 / 有聲預覽 / 抖音模式
// @namespace    https://xpink-video.com/
// @version      1.5.1
// @description  為 xpink-video.com 打造已看過記錄與隱藏、移除原站封面下載鈕與右上角元素、持續標示橫豎屏與AI分類（跨頁與下一頁無縫接續）、點封面一下有聲預覽再點直接進抖音模式（橫滑快轉可上下調範圍）與去廣告。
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
    let lastLocationHref = location.href;

    // 無限滾動狀態
    let infNextUrl = '';
    let infLoading = false;
    let infDone = false;
    let infLoadedPages = 1;
    let infObserver = null;
    let autoPullBurst = 0;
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

    const orientCache = new Map();
    const streamCache = new Map(); // pageUrl -> streamUrl
    const pageMetaCache = new Map(); // pageUrl -> { streamUrl, isAi }
    const hlsInstances = new Map();

    // 背景影片探測佇列（直接從影片串流偵測橫豎屏與 AI）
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

    function ensureCardBadgeGroup(mediaBox) {
        if (!mediaBox) return null;
        let group = mediaBox.querySelector(':scope > .xp-badge-group');
        if (!group) {
            group = document.createElement('div');
            group.className = 'xp-badge-group';
            mediaBox.appendChild(group);
        }
        return group;
    }

    function applyCardBadges(card, { orient, isAi } = {}) {
        if (!card) return;
        const mediaBox = card.querySelector('.xp-media-box');
        const group = ensureCardBadgeGroup(mediaBox);

        if (isAi) {
            card.dataset.xpAi = '1';
            if (group && !group.querySelector('.xp-badge.ai')) {
                const aiBadge = document.createElement('span');
                aiBadge.className = 'xp-badge ai';
                aiBadge.textContent = '🤖 AI';
                group.appendChild(aiBadge);
            }
        }

        if (orient) {
            card.dataset.xpOrient = orient;
            if (group) {
                let orientBadge = group.querySelector('.xp-badge.orient');
                if (!orientBadge) {
                    orientBadge = document.createElement('span');
                    orientBadge.className = 'xp-badge orient';
                    group.prepend(orientBadge);
                }
                orientBadge.classList.toggle('portrait', orient === 'portrait');
                orientBadge.textContent = orient === 'portrait' ? '📱 豎屏' : '📺 橫屏';
            }
        }
    }

    function applyCardWatchedUI(card) {
        if (!card) return;
        const watched = isWatchedUrl(card.dataset.xpUrl);
        card.dataset.xpWatched = watched ? '1' : '0';

        const mediaBox = card.querySelector('.xp-media-box');
        const group = ensureCardBadgeGroup(mediaBox);
        if (!group) return;

        let badge = group.querySelector('.xp-badge.watched');
        if (watched) {
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'xp-badge watched';
                badge.textContent = '✓ 已看過';
                group.appendChild(badge);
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

        /* 隱藏原站封面的下載按鈕與右上角角標／功能鈕 */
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

        /* 封面左上角徽章群組（橫豎屏 + AI + 已看過；右上角維持完全乾淨） */
        .xp-badge-group {
            position: absolute !important;
            top: 7px !important;
            left: 7px !important;
            z-index: 18 !important;
            display: flex !important;
            flex-wrap: wrap !important;
            align-items: center !important;
            gap: 4px !important;
            max-width: calc(100% - 14px) !important;
            pointer-events: none !important;
        }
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
            background: rgba(15, 23, 42, 0.88) !important;
            border-color: rgba(52, 211, 153, 0.65) !important;
            color: #6ee7b7 !important;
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

    // ==================== 2. 廣告與封面多餘按鈕（下載鈕、右上角角標）清理 ====================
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

    // 隱藏原站封面的下載按鈕與右上角角標／按鈕（絕不影響腳本自身左上角徽章）
    function cleanCardOverlays(card, mediaBox, coverImg) {
        if (!card || !mediaBox || !coverImg) return;
        const mRect = mediaBox.getBoundingClientRect();
        const hasMediaRect = mRect.width > 30 && mRect.height > 30;

        card.querySelectorAll('a, button, span, div, i').forEach((el) => {
            if (el === card || el === mediaBox || el === coverImg) return;
            if (el.contains(coverImg)) return;
            if (
                el.classList.contains('xp-badge-group') ||
                el.classList.contains('xp-badge') ||
                el.classList.contains('xp-cover-clean-hidden') ||
                el.closest('.xp-badge-group, .xp-inline-preview')
            ) return;

            const tag = el.tagName;
            const cls = typeof el.className === 'string' ? el.className : '';
            const idStr = el.id || '';
            const titleAttr = el.getAttribute('title') || '';
            const ariaAttr = el.getAttribute('aria-label') || '';
            const hrefAttr = el.getAttribute('href') || '';
            const onclickAttr = el.getAttribute('onclick') || '';
            const shortText = (el.textContent || '').replace(/\s+/g, ' ').trim();

            // 1. 移除下載按鈕或下載連結
            const isDownloadControl =
                el.hasAttribute('download') ||
                DOWNLOAD_ATTR_RE.test(`${cls} ${idStr} ${titleAttr} ${ariaAttr} ${hrefAttr} ${onclickAttr}`) ||
                ((tag === 'A' || tag === 'BUTTON') && shortText.length <= 16 && /(?:下載|下载|download|保存|儲存|dl)/i.test(shortText));

            if (isDownloadControl) {
                el.classList.add('xp-cover-clean-hidden');
                return;
            }

            // 2. 移除疊在封面上的下載圖示按鈕與右上角所有原站元素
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

    function hydrateLazyMedia(root) {
        if (!root) return;
        root.querySelectorAll('img').forEach((img) => {
            const lazySrc =
                img.getAttribute('data-src') ||
                img.getAttribute('data-original') ||
                img.getAttribute('data-lazy-src') ||
                img.getAttribute('data-lazy') ||
                img.getAttribute('data-echo') ||
                '';
            const curSrc = img.getAttribute('src') || '';
            if (lazySrc && (!curSrc || curSrc.startsWith('data:') || /blank|placeholder|loading/i.test(curSrc))) {
                img.src = lazySrc;
            }
            const lazySrcset = img.getAttribute('data-srcset') || '';
            if (lazySrcset && !img.getAttribute('srcset')) {
                img.setAttribute('srcset', lazySrcset);
            }
            img.loading = 'eager';
            img.referrerPolicy = 'no-referrer';
        });
    }

    // ==================== 3. 跨網域串流解析與直接從影片偵測方向 / AI ====================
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

    function detectVideoStreamOrient(streamUrl) {
        if (!streamUrl) return Promise.resolve('');
        if (orientCache.has(streamUrl)) return Promise.resolve(orientCache.get(streamUrl));

        const fromUrl = parseOrientFromUrl(streamUrl);
        if (fromUrl) {
            orientCache.set(streamUrl, fromUrl);
            return Promise.resolve(fromUrl);
        }

        return new Promise((resolve) => {
            const v = document.createElement('video');
            v.preload = 'metadata';
            v.muted = true;
            v.playsInline = true;
            v.referrerPolicy = 'no-referrer';

            let done = false;
            const finish = (val) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                try {
                    v.pause();
                    v.removeAttribute('src');
                    v.load();
                } catch {}
                if (val) orientCache.set(streamUrl, val);
                resolve(val);
            };

            const timer = setTimeout(() => finish(''), 5500);
            v.addEventListener('loadedmetadata', () => {
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                    finish(v.videoWidth >= v.videoHeight ? 'landscape' : 'portrait');
                } else {
                    finish('');
                }
            });
            v.addEventListener('error', () => finish(''));

            if (/\.m3u8(?:\?|$|#)/i.test(streamUrl) && !v.canPlayType('application/vnd.apple.mpegurl')) {
                ensureHlsLibrary().then((HlsLib) => {
                    if (done) return;
                    if (HlsLib && HlsLib.isSupported()) {
                        const hls = new HlsLib({ autoStartLoad: true, maxBufferLength: 2 });
                        hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
                            const lvl = hls.levels?.[0];
                            if (lvl && lvl.width > 0 && lvl.height > 0) {
                                try { hls.destroy(); } catch {}
                                finish(lvl.width >= lvl.height ? 'landscape' : 'portrait');
                            }
                        });
                        hls.on(HlsLib.Events.ERROR, (_e, d) => {
                            if (d?.fatal) {
                                try { hls.destroy(); } catch {}
                                finish('');
                            }
                        });
                        hls.loadSource(streamUrl);
                        hls.attachMedia(v);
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

    // ==================== 4. 完整網格卡片定位（相容即時 DOM 與下一頁 DOMParser） ====================
    function getAbsHref(a, baseUrl = location.href) {
        if (!a) return '';
        const raw = a.getAttribute('href') || '';
        if (!raw || raw.startsWith('#') || raw.startsWith('javascript:')) return '';
        try {
            return new URL(raw, baseUrl).href;
        } catch {
            return '';
        }
    }

    function isLikelyAvatarOrIconImg(img) {
        if (!img) return true;
        const cls = (typeof img.className === 'string' ? img.className : '') + ' ' + (img.getAttribute('alt') || '');
        const src = (
            img.getAttribute('src') ||
            img.getAttribute('data-src') ||
            img.getAttribute('data-original') ||
            ''
        ).toLowerCase();
        if (/(?:avatar|profile|icon|logo|emoji|badge|flag)/i.test(cls)) return true;
        if (/(?:avatar|profile_images|icon|logo|favicon)/i.test(src)) return true;
        const attrW = parseInt(img.getAttribute('width') || '0', 10);
        const attrH = parseInt(img.getAttribute('height') || '0', 10);
        if ((attrW > 0 && attrW < 60) || (attrH > 0 && attrH < 60)) return true;
        return false;
    }

    function isLikelyVideoLink(a, baseUrl = location.href, isDetached = false) {
        if (!a) return false;
        if (
