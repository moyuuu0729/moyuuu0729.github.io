// ==UserScript==
// @name         Bad.news 全能增強：去廣告 / 橫豎屏分類 / 四大分類直選 / 抖音模式
// @namespace    https://bad.news/
// @version      1.2.0
// @description  為 bad.news 打造去廣告（含頁面式跳出蓋板廣告）、橫豎屏自動偵測與篩選、首頁/長視頻/日本AV/H動漫分類直選、全螢幕抖音連刷模式（三層動態串流嗅探）與零變形選集抽屜。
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

    // 若是在背景隱藏嗅探 iframe 內執行，不重複建立懸浮面板
    if (window.self !== window.top) return;

    const CFG_KEY = 'badnews_plus_cfg_v1';

    const DEFAULT_CFG = {
        blockAds: true,
        darkOptimize: true,
        orientFilter: 'all', // 'all' | 'landscape' | 'portrait'
        playbackRate: 1.0,
        feedMuted: false,
        panelCollapsed: false
    };

    const CATEGORY_DEFS = [
        { id: 'current', label: '目前頁面', fallback: '', matchRe: null },
        { id: 'home', label: '首頁', fallback: '/', matchRe: /^首[页頁]$|^home$/i },
        { id: 'long', label: '長視頻', fallback: '/long', matchRe: /长视频|長視頻/i },
        { id: 'av', label: '日本AV', fallback: '/av', matchRe: /日本\s*AV/i },
        { id: 'dm', label: 'H動漫', fallback: '/dm', matchRe: /H\s*动漫|H\s*動漫|里番/i }
    ];

    const AD_DOMAIN_RE = /(?:exoclick|juicyads|trafficjunky|tsyndicate|realsrv|popads|adtng|adsco|onclickalgo|acscdn|twinrdsrv|stripchat|chaturbate|livejasmin|bongacams|doubleclick|googlesyndication|propellerads|adsterra|hilltopads)/i;
    const AD_MODAL_TEXT_RE = /(?:下载\s*app|下載\s*app|立即下载|立即下載|广告|廣告|赞助|贊助|博彩|澳门|澳門|彩票|同城|约炮|約炮|免费观看|免費觀看|点击进入|點擊進入)/i;

    let cfg = loadCfg();
    let adShieldUntil = 0;
    let lastAdToastTs = 0;
    let toastTimer = null;

    let feedOpen = false;
    let feedItems = [];
    let feedIndex = 0;
    let feedClockTimer = null;
    let feedProgressTimer = null;
    let feedGoToSlide = null;
    let feedClockShowSeconds = false;
    let feedCurrentCat = 'current';
    let feedNextUrl = '';
    let feedLoadingMore = false;
    const feedVisitedUrls = new Set();

    const orientCache = new Map();
    const streamCache = new Map(); // url -> { type: 'video'|'iframe', src: string }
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
        try {
            GM_setValue(CFG_KEY, cfg);
        } catch {}
    }

    function getOrientLabel(mode = cfg.orientFilter) {
        if (mode === 'landscape') return '📺 只看橫屏';
        if (mode === 'portrait') return '📱 只看豎屏';
        return '📐 全部方向';
    }

    function resolveCategoryUrl(catId) {
        if (catId === 'current') return location.href;
        const def = CATEGORY_DEFS.find((c) => c.id === catId);
        if (!def) return location.origin;

        if (def.matchRe) {
            const links = Array.from(document.querySelectorAll('header a[href], nav a[href], .nav a[href], a[href]'));
            for (const a of links) {
                if (a.closest('#bn-float-panel, #bn-feed-overlay, #bn-feed-drawer')) continue;
                const txt = (a.textContent || '').replace(/\s+/g, ' ').trim();
                if (def.matchRe.test(txt)) {
                    try {
                        const u = new URL(a.getAttribute('href'), location.origin);
                        if (u.hostname.endsWith('bad.news')) return u.href;
                    } catch {}
                }
            }
        }
        return new URL(def.fallback, location.origin).href;
    }

    // ==================== 1. 樣式注入 ====================
    const BASE_CSS = `
        html[data-bn-ads="true"] [id^="ad_"],
        html[data-bn-ads="true"] [id*="_ad_"],
        html[data-bn-ads="true"] [class*="ad-banner"],
        html[data-bn-ads="true"] [class*="ad_banner"],
        html[data-bn-ads="true"] [class*="adsbox"],
        html[data-bn-ads="true"] [class*="sponsor"],
        html[data-bn-ads="true"] [class*="app-download"],
        html[data-bn-ads="true"] [class*="popup-ad"],
        html[data-bn-ads="true"] [class*="ad-modal"],
        html[data-bn-ads="true"] [class*="interstitial"],
        html[data-bn-ads="true"] ins,
        html[data-bn-ads="true"] iframe[src*="exoclick"],
        html[data-bn-ads="true"] iframe[src*="juicyads"],
        html[data-bn-ads="true"] iframe[src*="trafficjunky"],
        html[data-bn-ads="true"] iframe[src*="tsyndicate"],
        html[data-bn-ads="true"] iframe[src*="popads"],
        html[data-bn-ads="true"] iframe[src*="adsterra"],
        html[data-bn-ads="true"] .bn-ad-hidden {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            width: 0 !important;
            height: 0 !important;
            pointer-events: none !important;
        }

        html[data-bn-dark="true"] video {
            border-radius: 10px !important;
            background: #000 !important;
            max-width: 100% !important;
        }

        .bn-card-wrap { position: relative !important; }
        .bn-orient-badge {
            position: absolute !important;
            top: 6px !important;
            right: 6px !important;
            z-index: 15 !important;
            padding: 2px 7px !important;
            border-radius: 6px !important;
            background: rgba(15, 17, 23, 0.85) !important;
            border: 1px solid rgba(255, 255, 255, 0.2) !important;
            color: #f8fafc !important;
            font-size: 11px !important;
            font-weight: 700 !important;
            line-height: 1.3 !important;
            pointer-events: none !important;
            backdrop-filter: blur(4px);
        }
        .bn-orient-badge.portrait {
            background: rgba(236, 72, 153, 0.9) !important;
            border-color: transparent !important;
        }
        html[data-bn-orient="landscape"] .bn-card-wrap:not([data-bn-orient="landscape"]),
        html[data-bn-orient="portrait"] .bn-card-wrap:not([data-bn-orient="portrait"]) {
            display: none !important;
        }

        #bn-float-panel {
            position: fixed;
            right: 12px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483640;
            width: min(310px, calc(100vw - 24px));
            border-radius: 16px;
            background: rgba(17, 20, 29, 0.95);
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
            gap: 8px;
        }
        .bn-cat-row, .bn-grid-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 6px;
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
            background: rgba(236, 72, 153, 0.3);
            border-color: rgba(244, 114, 182, 0.75);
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
        .bn-feed-iframe {
            position: relative;
            z-index: 3;
            width: 100%;
            height: 100%;
            border: none;
            background: #000;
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

        #bn-feed-cat-panel {
            position: fixed;
            top: calc(50px + env(safe-area-inset-top, 0px));
            left: 10px;
            right: 10px;
            z-index: 38;
            background: rgba(16, 19, 28, 0.96);
            border: 1px solid rgba(236, 72, 153, 0.5);
            border-radius: 14px;
            padding: 10px;
            display: none;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 8px;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.75);
        }
        #bn-feed-cat-panel.open { display: grid; }
        .bn-cat-pill {
            padding: 9px 8px;
            border-radius: 10px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.06);
            color: #e5e7eb;
            font-size: 13px;
            font-weight: 700;
            text-align: center;
            cursor: pointer;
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
        root.dataset.bnDark = cfg.darkOptimize ? 'true' : 'false';
        root.dataset.bnOrient = cfg.orientFilter || 'all';

        const orientBtn = document.getElementById('bn-btn-orient');
        if (orientBtn) {
            orientBtn.textContent = getOrientLabel();
            orientBtn.classList.toggle('on', cfg.orientFilter !== 'all');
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

        window.addEventListener('click', (e) => {
            if (!cfg.blockAds || feedOpen) return;
            const target = e.target;
            if (!target || target.nodeType !== 1) return;
            if (target.closest('#bn-float-panel, #bn-feed-overlay, #bn-feed-drawer')) return;
            const extLink = target.closest('a[target="_blank"]');
            if (extLink && isExternalAdUrl(extLink.href)) {
                e.preventDefault();
                e.stopPropagation();
                extLink.classList.add('bn-ad-hidden');
                notifyAdBlocked('🛡️ 已阻擋外部廣告連結');
            }
        }, true);
    }

    function cleanAdsOnPage() {
        if (!cfg.blockAds || feedOpen || document.hidden) return;
        let removedOverlay = false;

        document.querySelectorAll('div, section, aside, a, dialog').forEach((el) => {
            if (el.id?.startsWith('bn-') || el.classList.contains('bn-ad-hidden')) return;
            if (el.closest('#bn-float-panel, #bn-feed-overlay, #bn-feed-drawer')) return;
            if (el.querySelector('video, header, nav, main, .bn-card-wrap')) return;

            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed') return;

            const z = parseInt(cs.zIndex, 10) || 0;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            const isFullscreenOverlay = rect.width >= window.innerWidth * 0.8 && rect.height >= window.innerHeight * 0.6;
            const isBanner = z >= 20 && (rect.width >= window.innerWidth * 0.6 || rect.height <= 150);
            const hasExtLink = Array.from(el.querySelectorAll('a[href]')).some((a) => isExternalAdUrl(a.href));
            const hasAdText = AD_MODAL_TEXT_RE.test(el.textContent || '');
            const looksLikeModal = z >= 50 && (isFullscreenOverlay || hasExtLink || hasAdText || /modal|popup|dialog|overlay|layer|mask|ad/i.test(String(el.className || '') + String(el.id || '')));

            if (looksLikeModal || (isBanner && (hasExtLink || hasAdText || el.querySelector('img')))) {
                el.classList.add('bn-ad-hidden');
                removedOverlay = true;
            }
        });

        if (removedOverlay && !feedOpen) {
            if (getComputedStyle(document.body).overflow === 'hidden') document.body.style.overflow = '';
            if (getComputedStyle(document.documentElement).overflow === 'hidden') document.documentElement.style.overflow = '';
        }

        document.querySelectorAll('a[href]').forEach((a) => {
            if (a.closest('#bn-float-panel, #bn-feed-overlay, #bn-feed-drawer, nav, header')) return;
            if (isExternalAdUrl(a.href) && a.querySelector('img')) {
                const box = a.parentElement;
                if (box && box.children.length <= 2 && !box.querySelector('video')) {
                    box.classList.add('bn-ad-hidden');
                } else {
                    a.classList.add('bn-ad-hidden');
                }
            }
        });
    }

    // ==================== 3. 橫豎屏偵測與卡片強化 ====================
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

    function isLikelyVideoLink(a) {
        if (!a || !a.href) return false;
        if (a.closest('#bn-float-panel, #bn-feed-overlay, #bn-feed-drawer, header, nav, footer')) return false;
        if (isExternalAdUrl(a.href)) return false;
        const img = a.querySelector('img');
        if (!img) return false;
        const rect = img.getBoundingClientRect();
        if (rect.width > 0 && rect.width < 60) return false;
        return true;
    }

    function extractTitleFromCard(card, a, img) {
        const t =
            a.getAttribute('title') ||
            card.querySelector('h1, h2, h3, h4, .title, [class*="title"]')?.textContent ||
            a.textContent ||
            img.getAttribute('alt') ||
            img.getAttribute('title') ||
            '';
        return t.replace(/\s+/g, ' ').trim() || '未命名影片';
    }

    function enhanceCardsOnPage() {
        document.querySelectorAll('a[href]').forEach((a) => {
            if (!isLikelyVideoLink(a)) return;
            const img = a.querySelector('img');
            const card = a.closest('article, .card, .item, .video-item, li') || a.parentElement;
            if (!card || card.dataset.bnEnhanced === '1') return;

            card.dataset.bnEnhanced = '1';
            card.classList.add('bn-card-wrap');

            const poster = img.getAttribute('src') || img.dataset.src || img.getAttribute('data-src') || img.dataset.original || '';
            const title = extractTitleFromCard(card, a, img);

            card.dataset.bnHref = a.href;
            card.dataset.bnTitle = title;
            card.dataset.bnPoster = poster;

            // 若卡片內本身就有 <video> 直接快取串流
            const inlineVideo = card.querySelector('video, video source');
            const inlineSrc = inlineVideo?.currentSrc || inlineVideo?.getAttribute('src') || inlineVideo?.dataset?.src || '';
            if (inlineSrc && !inlineSrc.startsWith('blob:') && !AD_DOMAIN_RE.test(inlineSrc)) {
                try { streamCache.set(a.href, { type: 'video', src: new URL(inlineSrc, location.href).href }); } catch {}
            }

            const applyOrient = (orient) => {
                if (!orient) return;
                card.dataset.bnOrient = orient;
                const targetBox = img.parentElement || card;
                if (getComputedStyle(targetBox).position === 'static') {
                    targetBox.style.position = 'relative';
                }
                let badge = targetBox.querySelector('.bn-orient-badge');
                if (!badge) {
                    badge = document.createElement('span');
                    badge.className = 'bn-orient-badge';
                    targetBox.appendChild(badge);
                }
                badge.classList.toggle('portrait', orient === 'portrait');
                badge.textContent = orient === 'portrait' ? '📱 豎屏' : '📺 橫屏';
            };

            if (img.complete && img.naturalWidth > 0) {
                applyOrient(img.naturalWidth >= img.naturalHeight ? 'landscape' : 'portrait');
            } else {
                img.loading = 'eager';
                detectImageOrient(poster || img.src).then(applyOrient);
            }
        });
    }

    // ==================== 4. 三層串流解析引擎 ====================
    function formatSec(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
    }

    function findNextPageUrl(doc, baseUrl) {
        for (const a of doc.querySelectorAll('a[href]')) {
            const txt = (a.textContent || '').trim();
            const href = a.getAttribute('href') || '';
            if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
            if (/^(?:»|›|>>|下一[页頁]|next)$/i.test(txt)) {
                try { return new URL(href, baseUrl).href; } catch {}
            }
        }
        try {
            const u = new URL(baseUrl);
            const m = u.pathname.match(/\/page-(\d+)/i);
            const curPage = m ? parseInt(m[1], 10) : (parseInt(u.searchParams.get('page') || '1', 10) || 1);
            const nextPage = curPage + 1;
            for (const a of doc.querySelectorAll('a[href]')) {
                const raw = a.getAttribute('href') || '';
                if (raw.includes(`page-${nextPage}`) || raw.includes(`page=${nextPage}`)) {
                    return new URL(raw, baseUrl).href;
                }
            }
        } catch {}
        return '';
    }

    function collectFeedItemsFromDoc(doc, baseUrl, existingUrls = new Set()) {
        const items = [];
        doc.querySelectorAll('a[href]').forEach((a) => {
            if (a.closest('#bn-float-panel, #bn-feed-overlay, #bn-feed-drawer, header, nav, footer')) return;
            const img = a.querySelector('img');
            if (!img) return;
            let absUrl = '';
            try { absUrl = new URL(a.getAttribute('href'), baseUrl).href; } catch { return; }
            if (isExternalAdUrl(absUrl) || existingUrls.has(absUrl)) return;

            let poster = img.getAttribute('src') || img.dataset.src || img.getAttribute('data-src') || img.dataset.original || '';
            if (poster) {
                try { poster = new URL(poster, baseUrl).href; } catch {}
            }
            const card = a.closest('article, .card, .item, .video-item, li') || a.parentElement;
            const title = extractTitleFromCard(card || a, a, img);
            const orient = card?.dataset?.bnOrient || '';

            existingUrls.add(absUrl);
            items.push({ url: absUrl, title, poster, orient });
        });
        return items;
    }

    async function fetchFeedPage(targetUrl, existingUrls) {
        try {
            const res = await fetch(targetUrl, { credentials: 'include' });
            if (!res.ok) return { items: [], nextUrl: '' };
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const nextUrl = findNextPageUrl(doc, targetUrl);
            let items = collectFeedItemsFromDoc(doc, targetUrl, existingUrls);

            if (cfg.orientFilter !== 'all' && items.length > 0) {
                await Promise.all(items.map(async (it) => {
                    if (!it.orient) it.orient = await detectImageOrient(it.poster);
                }));
                items = items.filter((it) => it.orient === cfg.orientFilter);
            }
            return { items, nextUrl };
        } catch {
            return { items: [], nextUrl: '' };
        }
    }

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

    function extractMediaFromHtml(html, baseUrl) {
        const normalized = html
            .replace(/\\u002f/gi, '/')
            .replace(/\\\//g, '/')
            .replace(/&amp;/g, '&');

        // 1. 完整或免協定 m3u8 / mp4 / webm
        const directMatches = normalized.match(/(?:https?:)?\/\/[^"'\s<>]+\.(?:m3u8|mp4|webm)(?:\?[^"'\s<>]*)?/gi) || [];
        for (const u of directMatches) {
            try {
                const abs = new URL(u, baseUrl).href;
                if (!AD_DOMAIN_RE.test(abs)) return { type: 'video', src: abs };
            } catch {}
        }

        // 2. 相對路徑串流 "/...m3u8" 或 "/...mp4"
        const relMatches = normalized.match(/["'](\/[^"'\s<>]+\.(?:m3u8|mp4|webm)(?:\?[^"'\s<>]*)?)["']/gi) || [];
        for (const raw of relMatches) {
            const path = raw.slice(1, -1);
            try {
                const abs = new URL(path, baseUrl).href;
                if (!AD_DOMAIN_RE.test(abs)) return { type: 'video', src: abs };
            } catch {}
        }

        // 3. 常見 JSON 欄位（例如 "play_url", "video_url", "m3u8", "src"）
        const jsonRe = /"(?:play_url|video_url|m3u8|mp4|stream_url|hls|videoUrl|playUrl)"\s*:\s*"([^"]+)"/gi;
        let jm;
        while ((jm = jsonRe.exec(normalized)) !== null) {
            if (jm[1] && !jm[1].startsWith('blob:') && !AD_DOMAIN_RE.test(jm[1])) {
                try {
                    return { type: 'video', src: new URL(jm[1], baseUrl).href };
                } catch {}
            }
        }

        // 4. Base64 解碼
        const b64Re = /["']([A-Za-z0-9+/=]{28,})["']/g;
        let m;
        while ((m = b64Re.exec(html)) !== null) {
            try {
                const dec = atob(m[1]);
                const hit = dec.match(/https?:\/\/[^\s"'<>]+\.(?:m3u8|mp4|webm)(?:\?[^\s"'<>]*)?/i);
                if (hit && !AD_DOMAIN_RE.test(hit[0])) return { type: 'video', src: hit[0] };
            } catch {}
        }

        // 5. DOM 內的 video / source / data-src
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const vEl = doc.querySelector('video source[src], video[src], [data-video-url], [data-src*=".m3u8"], [data-src*=".mp4"]');
        const vSrc = vEl?.getAttribute('src') || vEl?.getAttribute('data-video-url') || vEl?.getAttribute('data-src') || '';
        if (vSrc && !vSrc.startsWith('blob:') && !AD_DOMAIN_RE.test(vSrc)) {
            try { return { type: 'video', src: new URL(vSrc, baseUrl).href }; } catch {}
        }

        // 6. 內嵌 iframe 播放器
        const ifr = Array.from(doc.querySelectorAll('iframe[src]')).find((f) => {
            const s = f.getAttribute('src') || '';
            return s && !s.startsWith('about:') && !AD_DOMAIN_RE.test(s);
        });
        if (ifr) {
            try { return { type: 'iframe', src: new URL(ifr.getAttribute('src'), baseUrl).href }; } catch {}
        }

        return null;
    }

    // 第 3 層：同源隱藏 iframe 讓網站自己的 JS 跑起來，直接攔截真實 m3u8/mp4 請求
    function sniffStreamViaHiddenIframe(pageUrl, timeoutMs = 6500) {
        return new Promise((resolve) => {
            let settled = false;
            const ifr = document.createElement('iframe');
            ifr.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:360px;height:200px;opacity:0;pointer-events:none;z-index:-1;';
            ifr.setAttribute('aria-hidden', 'true');

            let pollTimer = null;
            let hardTimer = null;

            const finish = (result) => {
                if (settled) return;
                settled = true;
                clearInterval(pollTimer);
                clearTimeout(hardTimer);
                try {
                    ifr.contentDocument?.querySelectorAll('video, audio').forEach((m) => {
                        try { m.pause(); m.muted = true; m.removeAttribute('src'); } catch {}
                    });
                } catch {}
                try { ifr.src = 'about:blank'; } catch {}
                ifr.remove();
                resolve(result || null);
            };

            const checkUrl = (raw, base) => {
                if (!raw || typeof raw !== 'string') return;
                const clean = raw.replace(/\\u002f/gi, '/').replace(/\\\//g, '/').trim();
                if (clean.startsWith('blob:') || AD_DOMAIN_RE.test(clean)) return;
                if (/\.(?:m3u8|mp4|webm)(?:\?|$|#)/i.test(clean)) {
                    try {
                        const abs = new URL(clean, base || pageUrl).href;
                        if (!AD_DOMAIN_RE.test(abs)) finish({ type: 'video', src: abs });
                    } catch {}
                }
            };

            const hookWindow = (win) => {
                if (!win || win.__bnSniffHooked) return;
                win.__bnSniffHooked = true;
                try {
                    if (typeof win.fetch === 'function') {
                        const origFetch = win.fetch.bind(win);
                        win.fetch = function (input, init) {
                            const reqUrl = typeof input === 'string' ? input : (input?.url || '');
                            checkUrl(reqUrl, win.location?.href || pageUrl);
                            return origFetch(input, init);
                        };
                    }
                    if (win.XMLHttpRequest && win.XMLHttpRequest.prototype) {
                        const origOpen = win.XMLHttpRequest.prototype.open;
                        win.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
                            checkUrl(String(url || ''), win.location?.href || pageUrl);
                            return origOpen.call(this, method, url, ...rest);
                        };
                    }
                } catch {}
            };

            const scanDoc = () => {
                if (settled) return;
                try {
                    const win = ifr.contentWindow;
                    const doc = ifr.contentDocument;
                    if (win) hookWindow(win);
                    if (!doc) return;

                    doc.querySelectorAll('video, audio').forEach((m) => {
                        m.muted = true;
                        m.volume = 0;
                    });

                    // 1. 檢查已生成的 <video> / <source>
                    for (const v of doc.querySelectorAll('video, video source')) {
                        const s = v.currentSrc || v.getAttribute('src') || v.dataset?.src || '';
                        if (s && !s.startsWith('blob:') && !AD_DOMAIN_RE.test(s)) {
                            try {
                                finish({ type: 'video', src: new URL(s, doc.baseURI || pageUrl).href });
                                return;
                            } catch {}
                        }
                    }

                    // 2. 檢查網路資源紀錄（可抓到 hook 前或 hls.js 發出的 m3u8/mp4）
                    if (win?.performance?.getEntriesByType) {
                        const entries = win.performance.getEntriesByType('resource') || [];
                        for (const entry of entries) {
                            checkUrl(entry.name, doc.baseURI || pageUrl);
                            if (settled) return;
                        }
                    }

                    // 3. 若頁內出現播放器 iframe
                    const innerIfr = Array.from(doc.querySelectorAll('iframe[src]')).find((f) => {
                        const s = f.getAttribute('src') || '';
                        return s && !s.startsWith('about:') && !AD_DOMAIN_RE.test(s) && /player|embed|play|video|m3u8|hls/i.test(s);
                    });
                    if (innerIfr) {
                        try {
                            finish({ type: 'iframe', src: new URL(innerIfr.getAttribute('src'), doc.baseURI || pageUrl).href });
                            return;
                        } catch {}
                    }
                } catch {}
            };

            ifr.addEventListener('load', scanDoc);
            document.body.appendChild(ifr);
            ifr.src = pageUrl;

            pollTimer = setInterval(scanDoc, 300);
            hardTimer = setTimeout(() => {
                try {
                    const doc = ifr.contentDocument;
                    const anyIfr = doc && Array.from(doc.querySelectorAll('iframe[src]')).find((f) => {
                        const s = f.getAttribute('src') || '';
                        return s && !s.startsWith('about:') && !AD_DOMAIN_RE.test(s);
                    });
                    if (anyIfr) {
                        finish({ type: 'iframe', src: new URL(anyIfr.getAttribute('src'), doc.baseURI || pageUrl).href });
                        return;
                    }
                } catch {}
                finish(null);
            }, timeoutMs);
        });
    }

    async function resolveStreamUrl(item, allowIframeSniff = true) {
        if (streamCache.has(item.url)) return streamCache.get(item.url);

        // 第 2 層：靜態 HTML 解析
        try {
            const res = await fetch(item.url, { credentials: 'include' });
            if (res.ok) {
                const html = await res.text();
                let found = extractMediaFromHtml(html, item.url);
                if (found && found.type === 'iframe') {
                    try {
                        const ifrRes = await fetch(found.src, { credentials: 'include' });
                        if (ifrRes.ok) {
                            const inner = extractMediaFromHtml(await ifrRes.text(), found.src);
                            if (inner && inner.type === 'video') found = inner;
                        }
                    } catch {}
                }
                if (found && found.type === 'video') {
                    streamCache.set(item.url, found);
                    return found;
                }
            }
        } catch {}

        // 第 3 層：同源背景真實執行嗅探（僅針對目前正在看的那部）
        if (allowIframeSniff) {
            const sniffed = await sniffStreamViaHiddenIframe(item.url, 6500);
            if (sniffed) {
                streamCache.set(item.url, sniffed);
                return sniffed;
            }
        }

        return null;
    }

    async function attachStream(videoEl, streamUrl, slideIdx, onReadyPlay, onFatalError) {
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
                    if (data?.fatal && feedOpen && slideIdx === feedIndex && typeof onFatalError === 'function') {
                        onFatalError();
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
        enhanceCardsOnPage();
        document.querySelectorAll('video').forEach((v) => { try { v.pause(); } catch {} });

        feedOpen = true;
        feedCurrentCat = startCat;
        feedIndex = 0;
        feedItems = [];
        feedNextUrl = '';
        feedVisitedUrls.clear();

        document.documentElement.style.overflow = 'hidden';

        const getCatLabel = (id) => CATEGORY_DEFS.find((c) => c.id === id)?.label || '分類';

        const overlay = document.createElement('div');
        overlay.id = 'bn-feed-overlay';
        overlay.innerHTML = `
            <div id="bn-feed-topbar">
                <button type="button" id="bn-feed-close" class="bn-fbtn">✕ 退出</button>
                <button type="button" id="bn-feed-cat-btn" class="bn-fbtn">📂 ${getCatLabel(feedCurrentCat)}</button>
                <button type="button" id="bn-feed-orient-btn" class="bn-fbtn ${cfg.orientFilter !== 'all' ? 'active' : ''}">${getOrientLabel()}</button>
                <button type="button" id="bn-feed-drawer-btn" class="bn-fbtn">☰ 選集</button>
                <span id="bn-feed-counter" class="bn-fbtn">0 / 0</span>
                <button type="button" id="bn-feed-clock" class="bn-fbtn">00:00</button>
            </div>
            <div id="bn-feed-cat-panel">
                ${CATEGORY_DEFS.map((c) => `<button type="button" class="bn-cat-pill ${c.id === feedCurrentCat ? 'active' : ''}" data-cat="${c.id}">${c.label}</button>`).join('')}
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
        const orientBtn = overlay.querySelector('#bn-feed-orient-btn');
        const drawerScroll = drawerEl.querySelector('#bn-drawer-scroll');
        const drawerGrid = drawerEl.querySelector('#bn-drawer-grid');

        [topbar, bottomDock].forEach((bar) => {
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
            metaEl.textContent = item.orient === 'portrait' ? '📱 豎屏' : (item.orient === 'landscape' ? '📺 橫屏' : '🎬 影片');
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
                if (idx === feedIndex && video.style.display !== 'none') {
                    showSlideError(slide, item, '⚠️ 串流載入失敗');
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
            let footer = drawerGrid.querySelector('.bn-drawer-footer');
            if (!footer) {
                footer = document.createElement('button');
                footer.type = 'button';
                footer.className = 'bn-drawer-footer';
                footer.addEventListener('click', () => loadMoreFeed(4));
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
            const hasMore = Boolean(feedNextUrl && !feedVisitedUrls.has(feedNextUrl));
            updateDrawerFooter(hasMore ? '📥 點此載入下一頁（或往下滑自動載入）' : `🏁 已載入全部（共 ${feedItems.length} 部）`, hasMore);
        };

        const loadMoreFeed = async (maxPages = 4) => {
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
                    const { items, nextUrl } = await fetchFeedPage(urlToFetch, existingUrls);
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

        const switchCategory = async (catId) => {
            catPanel.classList.remove('open');
            feedCurrentCat = catId;
            catBtn.textContent = `📂 ${getCatLabel(catId)}`;
            catPanel.querySelectorAll('.bn-cat-pill').forEach((b) => b.classList.toggle('active', b.dataset.cat === catId));

            hlsInstances.forEach((h) => { try { h.destroy(); } catch {} });
            hlsInstances.clear();
            track.innerHTML = '';
            feedItems = [];
            feedIndex = 0;
            feedVisitedUrls.clear();

            if (catId === 'current') {
                const existing = new Set();
                let raw = collectFeedItemsFromDoc(document, location.href, existing);
                if (cfg.orientFilter !== 'all') {
                    await Promise.all(raw.map(async (it) => { if (!it.orient) it.orient = await detectImageOrient(it.poster); }));
                    raw = raw.filter((it) => it.orient === cfg.orientFilter);
                }
                feedItems = raw;
                feedNextUrl = findNextPageUrl(document, location.href);
                feedVisitedUrls.add(location.href);
                if (feedItems.length === 0 && feedNextUrl) {
                    showHud('⏳ 正在載入符合條件的影片...', 0);
                    await loadMoreFeed(5);
                    hud.classList.remove('show');
                }
            } else {
                feedNextUrl = resolveCategoryUrl(catId);
                showHud(`⏳ 正在載入「${getCatLabel(catId)}」...`, 0);
                await loadMoreFeed(5);
                hud.classList.remove('show');
            }

            if (!feedOpen) return;
            if (feedItems.length === 0) {
                counterEl.textContent = '0 / 0';
                syncBottomDock(null);
                showHud('⚠️ 找不到符合條件的影片', 1600);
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
                if (v && i !== idx) { try { v.pause(); } catch {} }
            });

            const slide = getSlide(idx);
            const video = slide?.querySelector('video');
            const statusEl = slide?.querySelector('.bn-feed-status');
            if (!video) return;

            bindProgress(video);
            if (slide.dataset.loaded !== '1') {
                if (statusEl) {
                    statusEl.textContent = '⏳ 正在背景嗅探影片串流...';
                    statusEl.style.pointerEvents = 'none';
                    statusEl.style.display = 'block';
                }
                const media = await resolveStreamUrl(item, true);
                if (!feedOpen || idx !== feedIndex) return;

                if (!media) {
                    showSlideError(slide, item, '⚠️ 此頁無可播放串流');
                    return;
                }

                slide.dataset.loaded = '1';
                if (media.type === 'iframe') {
                    video.style.display = 'none';
                    if (statusEl) statusEl.style.display = 'none';
                    const ifr = document.createElement('iframe');
                    ifr.className = 'bn-feed-iframe';
                    ifr.src = media.src;
                    ifr.allowFullscreen = true;
                    ifr.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-presentation');
                    slide.appendChild(ifr);
                } else {
                    const mode = await attachStream(video, media.src, idx, tryPlayVideo, () => {
                        showSlideError(slide, item, '⚠️ 串流播放受限');
                    });
                    if (mode !== 'hls') tryPlayVideo(video);
                }
            } else {
                if (!checkOrientAndSkip(idx, video)) tryPlayVideo(video);
            }

            // 預載下一部只用輕量靜態解析，避免佔用資源
            if (idx + 1 < feedItems.length) resolveStreamUrl(feedItems[idx + 1], false).catch(() => {});
            if (idx >= feedItems.length - 3) loadMoreFeed(3);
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
                if (v && v.style.display !== 'none') {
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
        catPanel.querySelectorAll('.bn-cat-pill').forEach((b) => b.addEventListener('click', () => switchCategory(b.dataset.cat)));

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
            if (drawerScroll.scrollTop + drawerScroll.clientHeight >= drawerScroll.scrollHeight - 280) loadMoreFeed(3);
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

    // ==================== 5. 懸浮控制面板 ====================
    function createFloatingPanel() {
        if (!document.body || document.getElementById('bn-float-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'bn-float-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        panel.innerHTML = `
            <div class="bn-panel-head" id="bn-panel-head">
                <span>⚡ Bad.news 增強 v1.2</span>
                <div style="display:flex;gap:5px;">
                    <button type="button" id="bn-btn-feed-mini" class="bn-btn accent" style="padding:3px 8px;font-size:11px;">🎬 抖音</button>
                    <button type="button" id="bn-panel-toggle" class="bn-btn" style="padding:3px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="bn-panel-body">
                <button type="button" id="bn-btn-feed" class="bn-btn accent" style="width:100%;padding:8px;font-size:13px;">🎬 進入抖音上下滑動模式</button>
                <div class="bn-cat-row">
                    <button type="button" class="bn-btn" data-jump="home">🏠 首頁</button>
                    <button type="button" class="bn-btn" data-jump="long">🎞️ 長視頻</button>
                    <button type="button" class="bn-btn" data-jump="av">🇯🇵 日本AV</button>
                    <button type="button" class="bn-btn" data-jump="dm">🎨 H動漫</button>
                </div>
                <div class="bn-grid-2">
                    <button type="button" id="bn-btn-orient" class="bn-btn ${cfg.orientFilter !== 'all' ? 'on' : ''}">${getOrientLabel()}</button>
                    <button type="button" id="bn-btn-ads" class="bn-btn ${cfg.blockAds ? 'on' : ''}">🛡️ 去廣告</button>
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

        panel.querySelectorAll('[data-jump]').forEach((btn) => {
            btn.addEventListener('click', () => {
                location.href = resolveCategoryUrl(btn.dataset.jump);
            });
        });

        panel.querySelector('#bn-btn-orient').addEventListener('click', () => {
            const seq = ['all', 'landscape', 'portrait'];
            cfg.orientFilter = seq[(seq.indexOf(cfg.orientFilter) + 1) % seq.length];
            saveCfg();
            applyRootFlags();
            showToast(`已切換：${getOrientLabel()}`);
        });

        panel.querySelector('#bn-btn-ads').addEventListener('click', (e) => {
            cfg.blockAds = !cfg.blockAds;
            saveCfg();
            applyRootFlags();
            e.target.classList.toggle('on', cfg.blockAds);
            if (cfg.blockAds) cleanAdsOnPage();
        });
    }

    // ==================== 6. 啟動與監聽 ====================
    injectStyles();
    applyRootFlags();
    installAdHooks();

    function boot() {
        if (!document.body) { setTimeout(boot, 50); return; }
        createFloatingPanel();
        cleanAdsOnPage();
        enhanceCardsOnPage();
        setInterval(cleanAdsOnPage, 1500);

        let timer = null;
        const obs = new MutationObserver(() => {
            if (feedOpen) return;
            clearTimeout(timer);
            timer = setTimeout(() => {
                cleanAdsOnPage();
                enhanceCardsOnPage();
            }, 350);
        });
        obs.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
})();
