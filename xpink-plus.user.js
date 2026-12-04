// ==UserScript==
// @name         Xpink-video 全能增強：已看過標記 / 潔淨封面 / 橫豎屏與AI篩選 / 重載洗牌換片 / 抖音猜你喜歡
// @namespace    https://xpink-video.com/
// @version      1.6.5
// @description  修復收藏頁與抖音模式 video.twimg.com HTTP 403：加入無 Referer CORS fetch、anonymous GM 多組 X/Twitter Referer 輪試、以及依推文 ID 自動刷新最新 MP4/HLS 串流。
// @match        *://*.xpink-video.com/*
// @match        *://xpink-video.com/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @require      https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js
// @connect      *
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    if (window.self !== window.top) return;

    const CFG_KEY = 'xpink_plus_cfg_v1';
    const WATCHED_KEY = 'xpink_plus_watched_v1';
    const PREF_KEY = 'xpink_plus_pref_v1';
    const SHUFFLE_HIST_KEY = 'xpink_plus_shuffle_hist_v1';
    const THUMB_MAP_KEY = 'xpink_plus_thumb_map_v1';
    const MAX_WATCHED_ITEMS = 3000;
    const MAX_THUMB_MAP_ITEMS = 1200;

    const DEFAULT_CFG = {
        blockAds: true,
        infiniteScroll: true,
        shuffleOnReload: true,
        orientFilter: 'all',   // 'all' | 'landscape' | 'portrait'
        aiFilter: 'all',       // 'all' | 'only' | 'exclude'
        watchedMode: 'mark',   // 'mark' | 'dim' | 'hide'
        playbackRate: 1.0,
        feedMuted: false,
        panelCollapsed: false
    };

    const DEFAULT_PREF = {
        orient: { landscape: 0, portrait: 0 },
        ai: { yes: 0, no: 0 },
        tokens: {}
    };

    const AI_DETECT_RE = /(?:^|[^a-zA-Z0-9])(?:ai|aigc|deepfake|sora|kling|runway|luma|pika|hailuo|midjourney|flux|comfyui|stable\s*diffusion)(?:[^a-zA-Z0-9]|$)|(?:ai[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]|[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]ai)|(?:(?:^|[^a-zA-Z0-9])ai[_-][a-zA-Z0-9]+|[a-zA-Z0-9]+[_-]ai(?:[^a-zA-Z0-9]|$))|(?:人工智慧|人工智能|深度偽造|深度伪造)/i;

    const DOWNLOAD_ATTR_RE = /(?:download|dl[-_]?btn|save[-_]?btn|btn[-_]?dl|下載|下载|ダウンロード|保存)/i;
    const KEEP_CTRL_RE = /(?:fav|favorite|bookmark|like|heart|star|play|collect|收藏|喜歡|好き)/i;
    const AD_DOMAIN_RE = /(?:exoclick|juicyads|trafficjunky|tsyndicate|realsrv|popads|adtng|adsco|onclickalgo|acscdn|twinrdsrv|stripchat|chaturbate|livejasmin|bongacams|doubleclick|googlesyndication|propellerads|adsterra|hilltopads)/i;
    const AD_MODAL_TEXT_RE = /(?:下载\s*app|下載\s*app|立即下载|立即下載|广告|廣告|赞助|贊助|博彩|澳门|澳門|彩票|同城|约炮|約炮|点击进入|點擊進入)/i;
    const STOP_TOKEN_RE = /^(?:https?|www|com|net|org|zh|tw|cn|en|jp|video|videos|watch|page|index|html|php|mp4|m3u8|影片|視頻|视频|最新|熱門|热门|推薦|推荐)$/i;

    let cfg = loadCfg();
    let watchedSet = loadWatchedSet();
    let prefData = loadPrefData();
    let thumbMap = loadThumbMap();
    let thumbMapSaveTimer = null;
    let watchedSaveTimer = null;
    let prefSaveTimer = null;
    let lastAdToastTs = 0;
    let lastTouchTs = 0;
    let lastInlineScrubTs = 0;
    let toastTimer = null;

    // 站內 localStorage 反查表（對接原站收藏資料）
    const siteStorageMap = new Map();

    // 重載洗牌與無限滾動狀態
    let initialShuffleTriggered = false;
    let isRefreshingBatch = false;
    let infNextUrl = '';
    let infLoading = false;
    let infDone = false;
    let infLoadedPages = 1;
    let infObserver = null;
    let emptyFilterPageStreak = 0;
    const infVisitedUrls = new Set();

    // 抖音模式與猜你喜歡狀態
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
    const recExtraPool = new Map();

    const orientCache = new Map();
    const streamCache = new Map();
    const streamPendingMap = new Map();
    const pageMetaCache = new Map();
    const hlsInstances = new Map();
    const activeBlobUrls = new Set();
    const tweetRefreshCache = new Map();
    let hlsLoadPromise = null;
    const diagLogs = [];
    function logDiag(msg) {
        const d = new Date();
        const ts = `${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
        diagLogs.push(`[${ts}] ${msg}`);
        if (diagLogs.length > 20) diagLogs.shift();
    }

    // 背景影片探測佇列（視窗優先 + 防卡死超時）
    const probeQueue = [];
    const queuedCardSet = new WeakSet();
    let activeProbes = 0;
    const MAX_CONCURRENT_PROBES = 4;

    function injectNoReferrerMeta() {
        const head = document.head || document.documentElement;
        if (!head) return;
        let meta = document.getElementById('xp-no-referrer');
        if (!meta) {
            meta = document.createElement('meta');
            meta.id = 'xp-no-referrer';
            meta.name = 'referrer';
            meta.content = 'no-referrer';
            head.appendChild(meta);
        } else if (meta.content !== 'no-referrer') {
            meta.content = 'no-referrer';
        }
    }
    injectNoReferrerMeta();

    function isFavoritesPage() {
        const target = `${location.pathname}${location.search}${location.hash}`;
        return /(?:\/fav|\/favorite|\/bookmark|\/like|\/collection|\/collect|\/saved|\/mylist|\/heart|\/keep|\/star|[?&#](?:tab|view|page|type)=(?:fav|favorite|bookmark|like|collect))/i.test(target);
    }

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

    function loadPrefData() {
        try {
            const raw = GM_getValue(PREF_KEY, null);
            if (!raw) return JSON.parse(JSON.stringify(DEFAULT_PREF));
            const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
            return {
                orient: Object.assign({ landscape: 0, portrait: 0 }, obj?.orient || {}),
                ai: Object.assign({ yes: 0, no: 0 }, obj?.ai || {}),
                tokens: Object.assign({}, obj?.tokens || {})
            };
        } catch {
            return JSON.parse(JSON.stringify(DEFAULT_PREF));
        }
    }

    function savePrefData() {
        clearTimeout(prefSaveTimer);
        prefSaveTimer = setTimeout(() => {
            try {
                const entries = Object.entries(prefData.tokens || {})
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 80);
                prefData.tokens = Object.fromEntries(entries);
                GM_setValue(PREF_KEY, prefData);
            } catch {}
        }, 400);
    }

    function extractTokens(text) {
        if (!text) return [];
        const out = new Set();
        const cleaned = String(text).toLowerCase();
        (cleaned.match(/[a-z][a-z0-9_-]{1,18}/g) || []).forEach((w) => {
            if (!STOP_TOKEN_RE.test(w)) out.add(w);
        });
        const cjkChunks = cleaned.match(/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]{2,12}/g) || [];
        cjkChunks.forEach((chunk) => {
            if (chunk.length <= 4) {
                if (!STOP_TOKEN_RE.test(chunk)) out.add(chunk);
            } else {
                for (let i = 0; i <= chunk.length - 2 && out.size < 18; i += 2) {
                    const seg = chunk.slice(i, i + 2);
                    if (!STOP_TOKEN_RE.test(seg)) out.add(seg);
                }
            }
        });
        return Array.from(out).slice(0, 16);
    }

    function recordUserPreference(item) {
        if (!item) return;
        if (item.orient === 'landscape' || item.orient === 'portrait') {
            prefData.orient[item.orient] = (prefData.orient[item.orient] || 0) + 1;
        }
        if (item.isAi) prefData.ai.yes = (prefData.ai.yes || 0) + 1;
        else prefData.ai.no = (prefData.ai.no || 0) + 1;

        const tokens = extractTokens(`${item.title || ''} ${item.url || ''}`);
        tokens.forEach((tk) => {
            prefData.tokens[tk] = (prefData.tokens[tk] || 0) + 1;
        });
        savePrefData();
    }

    function normalizeVideoKey(url) {
        if (!url) return '';
        try {
            const u = new URL(url, location.origin);
            if (!u.hash || u.hash === '#' || !/^#\//.test(u.hash)) {
                u.hash = '';
            }
            return u.href;
        } catch {
            return String(url).split('#')[0];
        }
    }

    function normalizeAssetKey(url) {
        if (!url) return '';
        try {
            const u = new URL(url, location.origin);
            return `${u.origin}${u.pathname}`.toLowerCase();
        } catch {
            return String(url).split('?')[0].split('#')[0].toLowerCase();
        }
    }

    function extractAssetBasename(url) {
        if (!url) return '';
        try {
            const u = new URL(url, location.origin);
            const seg = u.pathname.split('/').filter(Boolean).pop() || '';
            const base = seg.replace(/\.[a-z0-9]{2,5}$/i, '').toLowerCase();
            return base.length >= 6 ? base : '';
        } catch {
            return '';
        }
    }

    // 擷取 Twitter/X 媒體 15~20 位數字 ID（封面與 MP4 串流共用同一個 ID）
    function extractMediaId(str) {
        if (!str) return '';
        const m = String(str).match(/(?:^|[^0-9])(\d{15,20})(?:[^0-9]|$)/);
        return m ? m[1] : '';
    }

    // 擷取 X/Twitter 原始推文 ID（例如 x-2123657071405179044:id:... 或 https://x.com/i/status/2123657071405179044）
    function extractTweetId(str) {
        if (!str) return '';
        const m = String(str).match(/(?:^x-|\/status\/)(\d{15,20})(?:[^0-9]|$)/i);
        return m ? m[1] : '';
    }

    function loadThumbMap() {
        try {
            const raw = GM_getValue(THUMB_MAP_KEY, null);
            if (!raw) return {};
            const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
            return (obj && typeof obj === 'object') ? obj : {};
        } catch {
            return {};
        }
    }

    function saveThumbMap() {
        clearTimeout(thumbMapSaveTimer);
        thumbMapSaveTimer = setTimeout(() => {
            try {
                const keys = Object.keys(thumbMap);
                if (keys.length > MAX_THUMB_MAP_ITEMS) {
                    keys.slice(0, keys.length - MAX_THUMB_MAP_ITEMS).forEach((k) => delete thumbMap[k]);
                }
                GM_setValue(THUMB_MAP_KEY, thumbMap);
            } catch {}
        }, 600);
    }

    function rememberStreamMapping({ poster, pageUrl, streamUrl, orient, isAi, dataId }) {
        if (!streamUrl && !pageUrl) return;
        const entry = {
            s: streamUrl || '',
            p: pageUrl || '',
            o: orient || '',
            a: isAi ? 1 : 0
        };
        const keys = new Set();
        if (poster) {
            const pk = normalizeAssetKey(poster);
            if (pk) keys.add(`img:${pk}`);
            const mid = extractMediaId(poster);
            if (mid) keys.add(`mid:${mid}`);
        }
        if (streamUrl) {
            const mid = extractMediaId(streamUrl);
            if (mid) keys.add(`mid:${mid}`);
        }
        if (pageUrl) {
            const mid = extractMediaId(pageUrl);
            if (mid) keys.add(`mid:${mid}`);
        }
        if (dataId) keys.add(`did:${String(dataId).trim()}`);

        let dirty = false;
        keys.forEach((k) => {
            const prev = thumbMap[k];
            if (!prev || (!prev.s && entry.s) || (!prev.o && entry.o)) {
                thumbMap[k] = {
                    s: entry.s || prev?.s || '',
                    p: entry.p || prev?.p || '',
                    o: entry.o || prev?.o || '',
                    a: entry.a || prev?.a || 0
                };
                dirty = true;
            }
        });
        if (dirty) saveThumbMap();
    }

    function ingestJsonForStreams(parsed) {
        if (!parsed || typeof parsed !== 'object') return;
        const mediaRe = /(?:(?:https?:)?\/\/|\/)[^"'\s<>]+\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>]*)?/i;
        const imgRe = /(?:(?:https?:)?\/\/|\/)[^"'\s<>]+\.(?:jpg|jpeg|png|webp|gif)(?:\?[^"'\s<>]*)?/i;
        const pageRe = /^(?:https?:\/\/[^"'\s<>]*xpink-video\.com|\/)[^\s"'<>]{2,}/i;

        let visited = 0;
        const MAX_VISIT = 8000;
        const walk = (node, depth, parentKey = '') => {
            if (!node || depth > 7 || visited > MAX_VISIT) return;
            visited++;
            if (Array.isArray(node)) {
                for (let j = 0; j < node.length && visited <= MAX_VISIT; j++) {
                    const el = node[j];
                    if (typeof el === 'string' && el.trim()) {
                        const s = el.trim();
                        if (mediaRe.test(s) && !AD_DOMAIN_RE.test(s)) {
                            try {
                                const abs = new URL(s.match(mediaRe)[0], location.origin).href;
                                const mid = extractMediaId(abs);
                                const rec = { streamUrl: abs, pageUrl: '', poster: '', title: '' };
                                if (mid) siteStorageMap.set(`mid:${mid}`, rec);
                                const bn = extractAssetBasename(abs);
                                if (bn) siteStorageMap.set(`bn:${bn}`, rec);
                            } catch {}
                        }
                    } else if (el && typeof el === 'object') {
                        walk(el, depth + 1, '');
                    }
                }
                return;
            }
            if (typeof node !== 'object') return;

            let foundStream = '';
            let foundPoster = '';
            let foundPage = '';
            let foundTitle = '';
            const foundIds = [];
            if (parentKey && parentKey.length <= 40 && !/^(?:items|list|data|results|videos|favorites|bookmarks)$/i.test(parentKey)) {
                foundIds.push(parentKey);
                const pMid = extractMediaId(parentKey);
                if (pMid) foundIds.push(`mid:${pMid}`);
            }

            for (const [fk, fv] of Object.entries(node)) {
                if (typeof fv === 'string' && fv.trim()) {
                    const s = fv.trim();
                    if (!foundStream && (mediaRe.test(s) || (/^(?:video|stream|mp4|hls|play_?url|video_?url|media_?url|source|src)$/i.test(fk) && /^(?:https?:)?\/\/|\//.test(s) && !imgRe.test(s))) && !AD_DOMAIN_RE.test(s)) {
                        const m = s.match(mediaRe);
                        try { foundStream = new URL(m ? m[0] : s, location.origin).href; } catch {}
                    } else if (!foundPoster && (imgRe.test(s) || /thumb|poster|cover|img|pic|image/i.test(fk))) {
                        if (/^(?:https?:)?\/\/|\//.test(s)) {
                            try { foundPoster = new URL(s, location.origin).href; } catch {}
                        }
                    } else if (!foundPage && /url|href|link|page|path|slug/i.test(fk) && !imgRe.test(s)) {
                        if (pageRe.test(s)) {
                            try { foundPage = new URL(s, location.origin).href; } catch {}
                        } else if (/^[a-z0-9_-]+\/[a-z0-9_.-]+/i.test(s)) {
                            try { foundPage = new URL(`/${s}`, location.origin).href; } catch {}
                        }
                    } else if (!foundTitle && /title|name|desc|text|caption/i.test(fk) && s.length < 180) {
                        foundTitle = s;
                    }
                    if (/^(?:id|vid|uid|code|slug|key)$|video_?id|item_?id|tweet_?id|post_?id/i.test(fk) && s.length <= 48) {
                        foundIds.push(s);
                    }
                    const mid = extractMediaId(s);
                    if (mid) foundIds.push(`mid:${mid}`);
                } else if (typeof fv === 'number' && /^(?:id|vid)$|video_?id|item_?id|tweet_?id|post_?id/i.test(fk)) {
                    foundIds.push(String(fv));
                } else if (fv && typeof fv === 'object') {
                    walk(fv, depth + 1, fk);
                }
            }

            if (foundStream || foundPage) {
                const rec = {
                    streamUrl: foundStream,
                    pageUrl: foundPage,
                    poster: foundPoster,
                    title: foundTitle
                };
                if (foundPoster) {
                    const ak = normalizeAssetKey(foundPoster);
                    if (ak) siteStorageMap.set(`img:${ak}`, rec);
                    const bn = extractAssetBasename(foundPoster);
                    if (bn) siteStorageMap.set(`bn:${bn}`, rec);
                }
                if (foundPage) {
                    siteStorageMap.set(`url:${normalizeVideoKey(foundPage)}`, rec);
                }
                if (foundStream) {
                    const sbn = extractAssetBasename(foundStream);
                    if (sbn) siteStorageMap.set(`bn:${sbn}`, rec);
                }
                foundIds.forEach((idVal) => {
                    if (idVal.startsWith('mid:')) siteStorageMap.set(idVal, rec);
                    else siteStorageMap.set(`did:${idVal}`, rec);
                });
            }
        };
        walk(parsed, 0, '');
    }

    // 掃描原站 localStorage 與 sessionStorage（僅讀取影片/收藏對應，跳過驗證類鍵名），讓收藏卡片免爬詳情頁即可秒解串流
    function scanSiteStorageForStreams() {
        const stores = [];
        try { if (window.localStorage) stores.push(window.localStorage); } catch {}
        try { if (window.sessionStorage) stores.push(window.sessionStorage); } catch {}

        for (const st of stores) {
            try {
                for (let i = 0; i < st.length; i++) {
                    const k = st.key(i);
                    if (!k || k.startsWith('xpink_plus_') || /token|auth|session|pass|secret|jwt|cookie/i.test(k)) continue;
                    const raw = (st.getItem(k) || '').trim();
                    if (!raw || raw.length < 10 || raw.length > 1500000) continue;
                    if (raw[0] !== '[' && raw[0] !== '{') continue;
                    try {
                        ingestJsonForStreams(JSON.parse(raw));
                    } catch {}
                }
            } catch {}
        }
    }

    // 被動側錄站內 fetch / XHR 回傳的 JSON（例如 SPA 收藏清單 API），自動補齊串流反查表
    function installApiSniffer() {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        [window, pageWin].forEach((win) => {
            if (!win || win.__xpApiSniffed) return;
            win.__xpApiSniffed = true;

            if (typeof win.fetch === 'function') {
                const origFetch = win.fetch.bind(win);
                win.fetch = function (...args) {
                    const p = origFetch(...args);
                    try {
                        p.then((res) => {
                            if (!res || !res.ok) return;
                            const ct = (res.headers?.get?.('content-type') || '').toLowerCase();
                            if (!ct.includes('json') && !ct.includes('text/plain')) return;
                            res.clone().text().then((txt) => {
                                const trimmed = (txt || '').trim();
                                if (trimmed && (trimmed[0] === '{' || trimmed[0] === '[') && trimmed.length < 1500000) {
                                    try { ingestJsonForStreams(JSON.parse(trimmed)); } catch {}
                                }
                            }).catch(() => {});
                        }).catch(() => {});
                    } catch {}
                    return p;
                };
            }

            if (win.XMLHttpRequest && !win.XMLHttpRequest.prototype.__xpSniffed) {
                win.XMLHttpRequest.prototype.__xpSniffed = true;
                const origSend = win.XMLHttpRequest.prototype.send;
                win.XMLHttpRequest.prototype.send = function (...args) {
                    try {
                        this.addEventListener('load', () => {
                            try {
                                if (this.responseType && this.responseType !== 'text' && this.responseType !== 'json') return;
                                if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
                                    ingestJsonForStreams(this.response);
                                    return;
                                }
                                const txt = (typeof this.responseText === 'string' ? this.responseText : '').trim();
                                if (txt && (txt[0] === '{' || txt[0] === '[') && txt.length < 1500000) {
                                    ingestJsonForStreams(JSON.parse(txt));
                                }
                            } catch {}
                        });
                    } catch {}
                    return origSend.apply(this, args);
                };
            }
        });
    }

    function lookupSavedStream({ url, poster, dataId } = {}) {
        const lookupKeys = [];
        if (url) {
            lookupKeys.push(`url:${normalizeVideoKey(url)}`);
            const mid = extractMediaId(url);
            if (mid) lookupKeys.push(`mid:${mid}`);
            const bn = extractAssetBasename(url);
            if (bn) lookupKeys.push(`bn:${bn}`);
        }
        if (poster) {
            const pk = normalizeAssetKey(poster);
            if (pk) lookupKeys.push(`img:${pk}`);
            const mid = extractMediaId(poster);
            if (mid) lookupKeys.push(`mid:${mid}`);
            const bn = extractAssetBasename(poster);
            if (bn) lookupKeys.push(`bn:${bn}`);
        }
        if (dataId) lookupKeys.push(`did:${String(dataId).trim()}`);

        for (const k of lookupKeys) {
            const sHit = siteStorageMap.get(k);
            if (sHit && (sHit.streamUrl || sHit.pageUrl)) {
                return { streamUrl: sHit.streamUrl || '', pageUrl: sHit.pageUrl || '', orient: '', isAi: false, title: sHit.title || '' };
            }
            const tHit = thumbMap[k];
            if (tHit && (tHit.s || tHit.p)) {
                return { streamUrl: tHit.s || '', pageUrl: tHit.p || '', orient: tHit.o || '', isAi: Boolean(tHit.a), title: '' };
            }
        }
        return null;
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

    function markAsWatched(url, itemForPref = null) {
        const key = normalizeVideoKey(url);
        if (!key) return;
        const isNew = !watchedSet.has(key);
        if (isNew) {
            watchedSet.add(key);
            saveWatchedSet();
            if (itemForPref) recordUserPreference(itemForPref);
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

        .xp-card-wrap {
            position: relative !important;
            transition: opacity 0.2s ease, filter 0.2s ease;
        }
        .xp-media-box {
            position: relative !important;
            display: block !important;
            overflow: hidden !important;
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
        .xp-badge.reason {
            background: rgba(245, 158, 11, 0.9) !important;
            border-color: transparent !important;
            color: #111827 !important;
        }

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
        .xp-inline-status a {
            color: #f9a8d4 !important;
            text-decoration: underline !important;
            margin-left: 4px !important;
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

        #xp-feed-overlay,
        #xp-feed-overlay *,
        #xp-feed-drawer,
        #xp-feed-drawer *,
        #xp-feed-rec-drawer,
        #xp-feed-rec-drawer * {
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
        .xp-fbtn.rec-btn {
            background: linear-gradient(135deg, rgba(245, 158, 11, 0.88), rgba(236, 72, 153, 0.88));
            border-color: transparent;
            color: #fff;
        }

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

        #xp-feed-drawer,
        #xp-feed-rec-drawer {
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
        #xp-feed-drawer.open,
        #xp-feed-rec-drawer.open { display: block !important; }
        .xp-drawer-head {
            position: absolute !important;
            top: 0; left: 0; right: 0;
            height: calc(52px + env(safe-area-inset-top, 0px)) !important;
            padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px !important;
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 8px !important;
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
        .xp-drawer-reason {
            position: absolute !important;
            bottom: 4px; left: 4px; z-index: 2;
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
        .xp-rec-sub {
            font-size: 12px;
            color: #cbd5e1;
            margin: 0 0 10px;
            padding: 8px 10px;
            border-radius: 9px;
            background: rgba(245, 158, 11, 0.12);
            border: 1px solid rgba(245, 158, 11, 0.35);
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
        const shuffleBtn = document.getElementById('xp-btn-shuffle');
        if (shuffleBtn) {
            shuffleBtn.classList.toggle('on', Boolean(cfg.shuffleOnReload));
            shuffleBtn.textContent = cfg.shuffleOnReload ? '🔀 重載洗牌：開' : '🔀 重載洗牌：關';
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

    // ==================== 2. 廣告與封面多餘按鈕清理 ====================
    function isExternalAdUrl(rawUrl, baseUrl = location.origin) {
        const str = String(rawUrl || '').trim();
        if (!str || str === 'about:blank' || str.startsWith('javascript:')) return true;
        if (str.startsWith('#') || str.startsWith('blob:') || str.startsWith('data:')) return false;
        if (/\.(?:mp4|m3u8|webm)(?:\?|$|#)/i.test(str)) return false;
        try {
            const targetHost = new URL(str, baseUrl).hostname;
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
            if (el.closest('#xp-float-panel, #xp-feed-overlay, #xp-feed-drawer, #xp-feed-rec-drawer')) return;
            if (el.querySelector('video, header, nav, main, .xp-card-wrap')) return;

            // 保護原站收藏清單／書籤彈窗（含有多張縮圖或收藏類 class/id 者不當成廣告）
            const sig = `${String(el.className || '')} ${String(el.id || '')}`;
            if (/fav|bookmark|collect|like|playlist|history|drawer|list/i.test(sig)) return;
            if (el.querySelectorAll('img').length >= 2) return;

            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed') return;

            const z = parseInt(cs.zIndex, 10) || 0;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            const isFullscreen = rect.width >= window.innerWidth * 0.75 && rect.height >= window.innerHeight * 0.5;
            const isBanner = z >= 15 && (rect.width >= window.innerWidth * 0.6 || rect.height <= 150);
            const hasExtLink = Array.from(el.querySelectorAll('a[href]')).some((a) => isExternalAdUrl(a.href));
            const hasAdText = AD_MODAL_TEXT_RE.test(el.textContent || '');
            const looksLikeAd = hasExtLink || hasAdText || (isFullscreen && /ad|promo|banner|interstitial/i.test(sig));

            if (looksLikeAd || (isBanner && hasExtLink && el.querySelector('img'))) {
                el.classList.add('xp-ad-hidden');
                removedOverlay = true;
            }
        });

        if (removedOverlay && !feedOpen) {
            if (getComputedStyle(document.body).overflow === 'hidden') document.body.style.overflow = '';
            if (getComputedStyle(document.documentElement).overflow === 'hidden') document.documentElement.style.overflow = '';
        }
    }

    function cleanCardOverlays(card, mediaBox, coverEl) {
        if (!card || !mediaBox || !coverEl) return;
        const mRect = mediaBox.getBoundingClientRect();
        const hasMediaRect = mRect.width > 30 && mRect.height > 30;

        card.querySelectorAll('a, button, span, div, i').forEach((el) => {
            if (el === card || el === mediaBox || el === coverEl) return;
            if (el.contains(coverEl)) return;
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
            const metaStr = `${cls} ${idStr} ${titleAttr} ${ariaAttr} ${hrefAttr} ${onclickAttr}`;

            const isDownloadControl =
                el.hasAttribute('download') ||
                DOWNLOAD_ATTR_RE.test(metaStr) ||
                ((tag === 'A' || tag === 'BUTTON') && shortText.length <= 16 && /(?:下載|下载|download|保存|儲存|dl)/i.test(shortText));

            if (isDownloadControl) {
                el.classList.add('xp-cover-clean-hidden');
                return;
            }

            const isKeepControl = KEEP_CTRL_RE.test(`${metaStr} ${shortText}`);

            const cs = getComputedStyle(el);
            const isOverlay = cs.position === 'absolute' || cs.position === 'fixed';
            if (!isOverlay) return;

            if (hasMediaRect) {
                const eRect = el.getBoundingClientRect();
                if (eRect.width > 0 && eRect.height > 0 && (eRect.width < mRect.width * 0.8 || eRect.height < mRect.height * 0.8)) {
                    const inTopRight =
                        eRect.top >= mRect.top - 12 &&
                        eRect.top <= mRect.top + mRect.height * 0.42 &&
                        eRect.right >= mRect.left + mRect.width * 0.55 &&
                        eRect.right <= mRect.right + 12;

                    if (inTopRight && !isKeepControl) {
                        el.classList.add('xp-cover-clean-hidden');
                    }
                }
            }
        });
    }
    // ==================== 3. 跨網域串流解析、Blob 穿透播放與視窗優先探測 ====================
    function ensureHlsLibrary() {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (typeof Hls !== 'undefined') return Promise.resolve(Hls);
        if (window.Hls || pageWin?.Hls) return Promise.resolve(window.Hls || pageWin.Hls);
        if (hlsLoadPromise) return hlsLoadPromise;

        hlsLoadPromise = new Promise((resolve) => {
            const existing = document.getElementById('xp-hls-lib');
            if (existing) existing.remove();
            const sc = document.createElement('script');
            sc.id = 'xp-hls-lib';
            sc.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
            const timer = setTimeout(() => {
                hlsLoadPromise = null;
                resolve(null);
            }, 8000);
            sc.onload = () => {
                clearTimeout(timer);
                const lib = (typeof Hls !== 'undefined' ? Hls : null) || window.Hls || pageWin?.Hls || null;
                if (!lib) hlsLoadPromise = null;
                resolve(lib);
            };
            sc.onerror = () => {
                clearTimeout(timer);
                sc.remove();
                hlsLoadPromise = null;
                resolve(null);
            };
            (document.head || document.documentElement).appendChild(sc);
        });
        return hlsLoadPromise;
    }

    function createGmHlsLoader(HlsLib, customReferer = '') {
        const BaseLoader = HlsLib.DefaultConfig?.loader;
        if (!BaseLoader || typeof GM_xmlhttpRequest !== 'function') return null;
        return class XpGmLoader extends BaseLoader {
            load(context, config, callbacks) {
                const startTime = performance.now();
                let req = null;
                this._gmAbort = () => { try { req?.abort(); } catch {} };
                const isArrayBuf = context.responseType === 'arraybuffer';
                const headers = {};
                if (customReferer !== null) headers['Referer'] = customReferer;
                if (context.rangeEnd) {
                    headers['Range'] = `bytes=${context.rangeStart || 0}-${context.rangeEnd - 1}`;
                }
                req = GM_xmlhttpRequest({
                    method: 'GET',
                    url: context.url,
                    anonymous: true,
                    responseType: isArrayBuf ? 'arraybuffer' : 'text',
                    headers,
                    timeout: config?.timeout || 15000,
                    onload: (res) => {
                        const endTime = performance.now();
                        const data = isArrayBuf ? res.response : (res.responseText || '');
                        const len = isArrayBuf ? (data?.byteLength || 0) : data.length;
                        const stats = {
                            aborted: false,
                            loaded: len,
                            total: len,
                            retry: 0,
                            chunkCount: 1,
                            bwEstimate: 0,
                            loading: { start: startTime, first: endTime, end: endTime },
                            parsing: { start: 0, end: 0 },
                            buffering: { start: 0, first: 0, end: 0 }
                        };
                        if (res.status >= 200 && res.status < 400 && data) {
                            callbacks.onSuccess({ url: res.finalUrl || context.url, data }, stats, context, null);
                        } else {
                            callbacks.onError({ code: res.status || 0, text: `HTTP ${res.status || 0}` }, context, null, stats);
                        }
                    },
                    onerror: () => callbacks.onError({ code: 0, text: 'GM network error' }, context, null, {}),
                    ontimeout: () => callbacks.onTimeout({}, context, null)
                });
            }
            abort() {
                if (this._gmAbort) this._gmAbort();
                super.abort();
            }
        };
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

    function isPlaceholderImgUrl(url) {
        if (!url) return true;
        const s = String(url).trim();
        return /^data:image\//i.test(s) || /(?:placeholder|blank|loading|spinner|spacer|transparent|1x1)/i.test(s);
    }

    function getImgRealSrc(img, baseUrl = location.href) {
        if (!img) return '';
        const candidates = [
            img.dataset?.src,
            img.getAttribute('data-src'),
            img.dataset?.original,
            img.getAttribute('data-original'),
            img.getAttribute('data-lazy-src'),
            img.getAttribute('data-thumb'),
            img.getAttribute('src')
        ];
        const picked = candidates.find((u) => u && !isPlaceholderImgUrl(u)) || candidates.find(Boolean) || '';
        if (!picked) return '';
        try { return new URL(picked, baseUrl).href; } catch { return picked; }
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

            let hlsObj = null;
            let done = false;
            const finish = (val) => {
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
                        hlsObj = new HlsLib({ autoStartLoad: true, maxBufferLength: 2 });
                        hlsObj.on(HlsLib.Events.MANIFEST_PARSED, () => {
                            const lvl = hlsObj?.levels?.[0];
                            if (lvl && lvl.width > 0 && lvl.height > 0) {
                                finish(lvl.width >= lvl.height ? 'landscape' : 'portrait');
                            }
                        });
                        hlsObj.on(HlsLib.Events.ERROR, (_e, d) => {
                            if (d?.fatal) finish('');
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
        if (!url || isPlaceholderImgUrl(url)) return Promise.resolve('');
        if (orientCache.has(url)) return Promise.resolve(orientCache.get(url));
        return new Promise((resolve) => {
            const img = new Image();
            img.referrerPolicy = 'no-referrer';
            let done = false;
            const finish = (val) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                if (val) orientCache.set(url, val);
                resolve(val);
            };
            const timer = setTimeout(() => finish(''), 3000);
            img.onload = () => {
                if (img.naturalWidth > 40 && img.naturalHeight > 40) {
                    finish(img.naturalWidth >= img.naturalHeight ? 'landscape' : 'portrait');
                } else finish('');
            };
            img.onerror = () => finish('');
            img.src = url;
        });
    }

    function pickBestVideoUrl(candidates, baseUrl) {
        const valid = [];
        for (const raw of candidates) {
            if (!raw || raw.startsWith('blob:') || AD_DOMAIN_RE.test(raw)) continue;
            try {
                const abs = new URL(raw, baseUrl).href;
                if (!AD_DOMAIN_RE.test(abs)) valid.push(abs);
            } catch {}
        }
        if (!valid.length) return '';

        const midMp4 = valid.find((u) => /\.mp4(?:\?|$)/i.test(u) && /(?:720x|x720|1080x|x1080|640x|x640)/i.test(u));
        if (midMp4) return midMp4;

        const non4kMp4 = valid.find((u) => /\.mp4(?:\?|$)/i.test(u) && !/(?:2160x|x2160|3840x|x3840)/i.test(u));
        if (non4kMp4) return non4kMp4;

        const anyMp4 = valid.find((u) => /\.mp4(?:\?|$)/i.test(u));
        if (anyMp4) return anyMp4;

        return valid[0];
    }

    function extractStreamAndMetaFromHtml(html, baseUrl) {
        const normalized = html
            .replace(/\\u002f/gi, '/')
            .replace(/\\\//g, '/')
            .replace(/&amp;/g, '&');

        const candidates = [];
        const directMatches = normalized.match(/(?:https?:)?\/\/[^"'\s<>]+\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>]*)?/gi) || [];
        candidates.push(...directMatches);

        // 支援站內相對路徑的 mp4/m3u8（例如 "/uploads/xxx.mp4"）
        const relMatches = normalized.match(/["'](\/[^"'\s<>]+\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>]*)?)["']/gi) || [];
        relMatches.forEach((rm) => candidates.push(rm.slice(1, -1)));

        // 支援 URL 編碼過後的 mp4/m3u8 網址（例如 https%3A%2F%2Fvideo.twimg.com...）
        const encMatches = normalized.match(/https?%3A%2F%2F[^"'\s<>&]+\.(?:mp4|m3u8|webm)(?:%3F[^"'\s<>]*)?/gi) || [];
        encMatches.forEach((em) => {
            try { candidates.push(decodeURIComponent(em)); } catch {}
        });

        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]').forEach((mEl) => {
            const c = (mEl.getAttribute('content') || '').trim();
            if (c) candidates.push(c);
        });
        doc.querySelectorAll('video source[src], video[data-source], video[src], [data-video-url], [data-video], [data-mp4], [data-hls], [data-stream], [data-src*=".mp4"], [data-src*=".m3u8"]').forEach((vEl) => {
            const vSrc = vEl.getAttribute('src') || vEl.getAttribute('data-source') || vEl.getAttribute('data-video-url') || vEl.getAttribute('data-video') || vEl.getAttribute('data-mp4') || vEl.getAttribute('data-hls') || vEl.getAttribute('data-stream') || vEl.getAttribute('data-src') || '';
            if (vSrc) candidates.push(vSrc);
        });

        const b64Re = /["']([A-Za-z0-9+/=]{28,})["']/g;
        let m;
        while ((m = b64Re.exec(html)) !== null) {
            try {
                const dec = atob(m[1]);
                const hit = dec.match(/https?:\/\/[^\s"'<>]+\.(?:mp4|m3u8|webm)(?:\?[^\s"'<>]*)?/i);
                if (hit) candidates.push(hit[0]);
            } catch {}
        }

        const streamUrl = pickBestVideoUrl(candidates, baseUrl);

        let iframeUrl = '';
        if (!streamUrl) {
            const ifr = Array.from(doc.querySelectorAll('iframe[src]')).find((f) => {
                const s = f.getAttribute('src') || '';
                return s && !s.startsWith('about:') && !AD_DOMAIN_RE.test(s);
            });
            if (ifr) {
                try { iframeUrl = new URL(ifr.getAttribute('src'), baseUrl).href; } catch {}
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

        const selfKey = normalizeVideoKey(baseUrl);
        const relatedSeen = new Set([selfKey]);
        const related = [];
        discoverCardTargets(doc, baseUrl).forEach((t) => {
            const info = extractCardInfo(t, baseUrl);
            const k = normalizeVideoKey(info.url || info.source);
            if (!k || relatedSeen.has(k)) return;
            relatedSeen.add(k);
            info.fromRelated = true;
            related.push(info);
            recExtraPool.set(k, info);
        });

        return { streamUrl, iframeUrl, isAi, related };
    }

    function resolveViaGM(targetUrl) {
        return new Promise((resolve) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                resolve(null);
                return;
            }
            let settled = false;
            let req = null;
            const done = (val) => {
                if (settled) return;
                settled = true;
                clearTimeout(guardTimer);
                resolve(val);
            };

            const guardTimer = setTimeout(() => {
                try { req?.abort(); } catch {}
                done(null);
            }, 8500);

            const isSameOrigin = (() => {
                try { return new URL(targetUrl, location.origin).origin === location.origin; } catch { return false; }
            })();

            try {
                req = GM_xmlhttpRequest({
                    method: 'GET',
                    url: targetUrl,
                    headers: isSameOrigin ? {} : { 'Referer': '' },
                    timeout: 8000,
                    onreadystatechange(res) {
                        const fUrl = res.finalUrl || '';
                        if (fUrl && /\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(fUrl)) {
                            try { req?.abort(); } catch {}
                            done({ streamUrl: fUrl, iframeUrl: '', isAi: detectIsAiVideo(`${targetUrl} ${fUrl}`), related: [] });
                        }
                    },
                    onload(res) {
                        const fUrl = res.finalUrl || targetUrl;
                        if (/\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(fUrl)) {
                            done({ streamUrl: fUrl, iframeUrl: '', isAi: detectIsAiVideo(`${targetUrl} ${fUrl}`), related: [] });
                            return;
                        }
                        const parsed = extractStreamAndMetaFromHtml(res.responseText || '', fUrl);
                        done(parsed);
                    },
                    onerror() { done(null); },
                    ontimeout() { done(null); }
                });
            } catch {
                done(null);
            }
        });
    }

    function normalizeSameSiteUrl(rawUrl) {
        if (!rawUrl) return '';
        try {
            const u = new URL(rawUrl, location.href);
            const curBase = location.hostname.split('.').slice(-2).join('.');
            if (u.hostname.endsWith(curBase) && (u.hostname !== location.hostname || u.protocol !== location.protocol)) {
                return `${location.origin}${u.pathname}${u.search}${u.hash}`;
            }
            return u.href;
        } catch {
            return rawUrl;
        }
    }

    async function resolvePageMetaAndStream(pageUrl) {
        if (!pageUrl) return { streamUrl: '', isAi: false, related: [] };
        const targetUrl = normalizeSameSiteUrl(pageUrl);
        const normPage = normalizeVideoKey(targetUrl);
        const normCur = normalizeVideoKey(location.href);
        if (!normPage || normPage === normCur) return { streamUrl: '', isAi: false, related: [] };

        if (pageMetaCache.has(normPage)) return pageMetaCache.get(normPage);

        if (/\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(targetUrl)) {
            const resObj = { streamUrl: targetUrl, isAi: detectIsAiVideo(targetUrl), related: [] };
            streamCache.set(normPage, targetUrl);
            pageMetaCache.set(normPage, resObj);
            return resObj;
        }

        let merged = { streamUrl: '', isAi: detectIsAiVideo(targetUrl), related: [] };
        const isSameOrigin = (() => {
            try { return new URL(targetUrl, location.origin).origin === location.origin; } catch { return false; }
        })();

        const tryFetchPage = async () => {
            try {
                const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
                const t = ctrl ? setTimeout(() => ctrl.abort(), 7500) : null;
                const res = await fetch(targetUrl, { credentials: 'include', redirect: 'follow', signal: ctrl?.signal });
                if (t) clearTimeout(t);
                if (res.ok) {
                    const finalUrl = res.url || targetUrl;
                    if (/\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(finalUrl)) {
                        merged.streamUrl = finalUrl;
                    } else {
                        const html = await res.text();
                        const parsed = extractStreamAndMetaFromHtml(html, finalUrl);
                        if (parsed.streamUrl) merged.streamUrl = parsed.streamUrl;
                        if (parsed.isAi) merged.isAi = true;
                        if (parsed.related.length && !merged.related.length) merged.related = parsed.related;
                        if (!merged.streamUrl && parsed.iframeUrl) {
                            const inner = await resolveViaGM(parsed.iframeUrl);
                            if (inner?.streamUrl) merged.streamUrl = inner.streamUrl;
                        }
                    }
                }
            } catch {}
        };

        const tryGmPage = async () => {
            const gmRes = await resolveViaGM(targetUrl);
            if (gmRes) {
                if (gmRes.streamUrl) merged.streamUrl = gmRes.streamUrl;
                if (gmRes.isAi) merged.isAi = true;
                if (Array.isArray(gmRes.related) && gmRes.related.length) merged.related = gmRes.related;
                if (!merged.streamUrl && gmRes.iframeUrl) {
                    const inner = await resolveViaGM(gmRes.iframeUrl);
                    if (inner?.streamUrl) merged.streamUrl = inner.streamUrl;
                }
            }
        };

        // 同源頁面優先用瀏覽器原生 fetch（帶完整 Cookie 與 Cloudflare 狀態），失敗才退回 GM_xmlhttpRequest
        if (isSameOrigin) {
            await tryFetchPage();
            if (!merged.streamUrl) await tryGmPage();
        } else {
            await tryGmPage();
            if (!merged.streamUrl) await tryFetchPage();
        }

        if (merged.streamUrl) {
            streamCache.set(normPage, merged.streamUrl);
            streamCache.set(pageUrl, merged.streamUrl);
            pageMetaCache.set(normPage, merged);
            rememberStreamMapping({ pageUrl: targetUrl, streamUrl: merged.streamUrl, isAi: merged.isAi });
        }
        return merged;
    }

    function resolveStreamUrl(item) {
        if (!item) return Promise.resolve('');
        if (item.source) return Promise.resolve(item.source);

        const normKey = normalizeVideoKey(item.url) || item.poster || item.dataId || '';
        if (item.url && streamCache.has(item.url)) return Promise.resolve(streamCache.get(item.url));
        if (normKey && streamCache.has(normKey)) return Promise.resolve(streamCache.get(normKey));
        if (normKey && streamPendingMap.has(normKey)) return streamPendingMap.get(normKey);

        const task = (async () => {
            try {
                // 先查站內 localStorage/sessionStorage、側錄 API 與本腳本記憶表（收藏頁秒解）
                scanSiteStorageForStreams();
                const saved = lookupSavedStream(item);
                if (saved?.streamUrl) {
                    item.source = saved.streamUrl;
                    if (item.url) streamCache.set(item.url, saved.streamUrl);
                    if (normKey) streamCache.set(normKey, saved.streamUrl);
                    return saved.streamUrl;
                }
                if (saved?.pageUrl && !item.url) {
                    item.url = saved.pageUrl;
                }

                if (!item.url) return '';
                const meta = await resolvePageMetaAndStream(item.url);
                if (meta.streamUrl) {
                    item.source = meta.streamUrl;
                    if (normKey) streamCache.set(normKey, meta.streamUrl);
                    rememberStreamMapping({ poster: item.poster, pageUrl: item.url, streamUrl: meta.streamUrl, orient: item.orient, isAi: item.isAi || meta.isAi, dataId: item.dataId });
                }
                return meta.streamUrl || '';
            } finally {
                if (normKey) streamPendingMap.delete(normKey);
            }
        })();

        if (normKey) streamPendingMap.set(normKey, task);
        return task;
    }

    function fetchJsonViaGM(url, timeoutMs = 6500) {
        return new Promise((resolve) => {
            if (!url || typeof GM_xmlhttpRequest !== 'function') {
                resolve({ data: null, status: -1 });
                return;
            }
            let settled = false;
            let req = null;
            const done = (val) => {
                if (settled) return;
                settled = true;
                clearTimeout(guard);
                resolve(val);
            };
            const guard = setTimeout(() => {
                try { req?.abort(); } catch {}
                done({ data: null, status: 0 });
            }, timeoutMs + 1000);
            try {
                req = GM_xmlhttpRequest({
                    method: 'GET',
                    url,
                    anonymous: true,
                    headers: { 'Accept': 'application/json' },
                    timeout: timeoutMs,
                    onload(res) {
                        if (res.status >= 200 && res.status < 300 && res.responseText) {
                            try {
                                done({ data: JSON.parse(res.responseText), status: res.status });
                                return;
                            } catch {}
                        }
                        done({ data: null, status: res.status || 0 });
                    },
                    onerror() { done({ data: null, status: 0 }); },
                    ontimeout() { done({ data: null, status: 0 }); }
                });
            } catch {
                done({ data: null, status: 0 });
            }
        });
    }

    async function fetchFreshTweetStreams(tweetId, failedUrl = '') {
        if (!tweetId) return [];
        if (tweetRefreshCache.has(tweetId)) return tweetRefreshCache.get(tweetId);

        const urls = [];
        const addUrl = (u) => {
            if (!u || typeof u !== 'string') return;
            let clean = u.trim();
            if (clean.startsWith('http://')) clean = clean.replace(/^http:\/\//i, 'https://');
            if (/^https:\/\//i.test(clean) && /\.(?:mp4|m3u8|webm)(?:\?|$|#)/i.test(clean) && !AD_DOMAIN_RE.test(clean) && !urls.includes(clean)) {
                urls.push(clean);
            }
        };

        const endpoints = [
            { name: 'fx', url: `https://api.fxtwitter.com/status/${tweetId}` },
            { name: 'vx', url: `https://api.vxtwitter.com/Twitter/status/${tweetId}` },
            { name: 'syn', url: `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=4` }
        ];

        const epSummary = [];
        for (const ep of endpoints) {
            const { data, status } = await fetchJsonViaGM(ep.url, 6000);
            epSummary.push(`${ep.name}:${status}`);
            if (!data) continue;

            // fxtwitter
            const fxVideos = data?.tweet?.media?.videos || data?.tweet?.media?.all || [];
            if (Array.isArray(fxVideos)) {
                fxVideos.forEach((v) => {
                    if (v?.url) addUrl(v.url);
                    if (Array.isArray(v?.variants)) v.variants.forEach((vr) => addUrl(vr?.url));
                });
            }
            // vxtwitter
            const vxMedia = data?.media_extended || [];
            if (Array.isArray(vxMedia)) {
                vxMedia.forEach((m) => { if (m?.url) addUrl(m.url); });
            }
            if (Array.isArray(data?.mediaURLs)) {
                data.mediaURLs.forEach((u) => addUrl(u));
            }
            // Twitter syndication
            const synMedia = data?.mediaDetails || data?.video?.variants || [];
            if (Array.isArray(synMedia)) {
                synMedia.forEach((m) => {
                    if (m?.src) addUrl(m.src);
                    const vars = m?.video_info?.variants || [];
                    if (Array.isArray(vars)) vars.forEach((vr) => addUrl(vr?.url));
                });
            }

            if (urls.some((u) => u !== failedUrl)) break;
        }

        // 排序：優先「與失敗網址不同的 MP4」，其次「HLS .m3u8」，最後才是其他變體
        urls.sort((a, b) => {
            const score = (u) => {
                let s = 0;
                if (u !== failedUrl) s += 100;
                if (/\.mp4(?:\?|$)/i.test(u)) s += 30;
                else if (/\.m3u8(?:\?|$)/i.test(u)) s += 20;
                if (/(?:720x|x720|1080x|x1080|640x|x640)/i.test(u)) s += 5;
                return s;
            };
            return score(b) - score(a);
        });

        logDiag(`refresh(${tweetId}) [${epSummary.join(',')}] -> ${urls.length} urls${urls[0] === failedUrl ? '(same)' : (urls[0] ? '(new)' : '')}`);
        if (urls.length > 0) tweetRefreshCache.set(tweetId, urls);
        return urls;
    }

    async function fetchBlobViaCorsFetch(url, timeoutMs = 15000) {
        try {
            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
            const res = await fetch(url, {
                method: 'GET',
                mode: 'cors',
                credentials: 'omit',
                referrerPolicy: 'no-referrer',
                signal: ctrl?.signal
            });
            if (timer) clearTimeout(timer);
            if (!res.ok) return { blob: null, status: res.status, detail: `fetch-${res.status}` };
            const blob = await res.blob();
            const bType = String(blob?.type || '').toLowerCase();
            if (blob && blob.size > 1024 && !bType.includes('text/html')) {
                return { blob, status: res.status, detail: 'fetch-ok' };
            }
            return { blob: null, status: res.status, detail: `fetch-empty/${bType}` };
        } catch (e) {
            return { blob: null, status: 0, detail: `fetch-${e?.name || 'err'}` };
        }
    }

    function fetchBlobViaGM(url, timeoutMs = 25000, customHeaders = {}, respType = 'blob') {
        return new Promise((resolve) => {
            if (!url || typeof GM_xmlhttpRequest !== 'function') {
                resolve({ blob: null, status: -1, detail: 'no-GM', srv: '' });
                return;
            }
            let settled = false;
            let req = null;
            const done = (val) => {
                if (settled) return;
                settled = true;
                clearTimeout(guard);
                resolve(val);
            };
            const guard = setTimeout(() => {
                try { req?.abort(); } catch {}
                done({ blob: null, status: 0, detail: 'timeout', srv: '' });
            }, timeoutMs + 1500);
            try {
                req = GM_xmlhttpRequest({
                    method: 'GET',
                    url,
                    anonymous: true,
                    responseType: respType,
                    headers: customHeaders || {},
                    timeout: timeoutMs,
                    onload(res) {
                        const raw = res.response;
                        let blob = null;
                        if (raw instanceof Blob) {
                            blob = raw;
                        } else if (raw instanceof ArrayBuffer && raw.byteLength > 1024) {
                            blob = new Blob([raw], { type: 'video/mp4' });
                        }
                        const bType = String(blob?.type || '').toLowerCase();
                        const srvM = String(res.responseHeaders || '').match(/^server\s*:\s*([^\r\n]+)/im);
                        const srv = srvM ? srvM[1].trim().slice(0, 24) : '';
                        if (res.status >= 200 && res.status < 400 && blob && blob.size > 1024 && !bType.includes('text/html')) {
                            done({ blob, status: res.status, detail: 'ok', srv });
                        } else {
                            done({ blob: null, status: res.status || 0, detail: `HTTP ${res.status || 0}/${bType || 'empty'}`, srv });
                        }
                    },
                    onerror() { done({ blob: null, status: 0, detail: 'gm-error', srv: '' }); },
                    ontimeout() { done({ blob: null, status: 0, detail: 'gm-timeout', srv: '' }); }
                });
            } catch (e) {
                done({ blob: null, status: 0, detail: e?.message || 'gm-throw', srv: '' });
            }
        });
    }

    async function fetchVideoBlobMultiStrategy(cleanUrl, videoEl) {
        const isTwimg = /twimg\.com/i.test(cleanUrl);
        const attempts = [];

        // 1. 先試瀏覽器原生無 Referer CORS fetch（在 Safari/iOS 上能嚴格保證不帶 Referer）
        const cf = await fetchBlobViaCorsFetch(cleanUrl, 15000);
        attempts.push(cf.detail);
        if (cf.blob) return { blob: cf.blob, status: cf.status, detail: attempts.join('>') };
        if (videoEl && !videoEl.isConnected) return { blob: null, status: 0, detail: 'detached' };

        // 2. 依序以 anonymous GM_xmlhttpRequest 嘗試不同 Referer（X 站內 / 完全不帶 / Twitter / 本站）
        const headerList = isTwimg
            ? [
                { tag: 'x', headers: { 'Referer': 'https://x.com/' } },
                { tag: 'none', headers: {} },
                { tag: 'tw', headers: { 'Referer': 'https://twitter.com/' } }
            ]
            : [
                { tag: 'none', headers: {} },
                { tag: 'site', headers: { 'Referer': `${location.origin}/` } }
            ];

        let lastStatus = cf.status || 0;
        let lastSrv = '';
        for (const item of headerList) {
            if (videoEl && !videoEl.isConnected) return { blob: null, status: 0, detail: 'detached' };
            let gm = await fetchBlobViaGM(cleanUrl, 22000, item.headers, 'blob');
            if (!gm.blob && (gm.status === 0 || gm.status === 200)) {
                gm = await fetchBlobViaGM(cleanUrl, 22000, item.headers, 'arraybuffer');
            }
            if (gm.srv) lastSrv = gm.srv;
            attempts.push(`${item.tag}:${gm.status}`);
            if (gm.status) lastStatus = gm.status;
            if (gm.blob) {
                logDiag(`blob ok via ${item.tag} (${attempts.join('>')})`);
                return { blob: gm.blob, status: gm.status, detail: attempts.join('>') };
            }
        }

        const summary = `${attempts.join('>')}${lastSrv ? `[${lastSrv}]` : ''}`;
        logDiag(`all blob fail: ${summary}`);
        return { blob: null, status: lastStatus, detail: summary };
    }

    function revokeVideoBlob(videoEl) {
        if (!videoEl) return;
        const bUrl = videoEl.dataset.xpBlobUrl;
        if (bUrl) {
            try { URL.revokeObjectURL(bUrl); } catch {}
            activeBlobUrls.delete(bUrl);
            delete videoEl.dataset.xpBlobUrl;
        }
    }

    function attachNativeVideoSync(videoEl, cleanUrl, keyId = null, onReadyPlay = null, onFatalError = null, opts = null) {
        if (!videoEl || !cleanUrl) return 'none';
        if (keyId !== null && hlsInstances.has(keyId)) {
            try { hlsInstances.get(keyId).destroy(); } catch {}
            hlsInstances.delete(keyId);
        }
        revokeVideoBlob(videoEl);
        injectNoReferrerMeta();

        videoEl.referrerPolicy = 'no-referrer';
        videoEl.setAttribute('referrerpolicy', 'no-referrer');
        videoEl.removeAttribute('crossorigin');

        const isHls = /\.m3u8(?:\?|$|#)/i.test(cleanUrl);
        const tweetId = opts?.tweetId || '';
        const allowRefresh = opts?.allowRefresh !== false;
        let handledError = false;

        const onDirectError = async () => {
            if (handledError || !videoEl.isConnected) return;
            handledError = true;
            const errCode = videoEl.error?.code || 0;
            logDiag(`video error E${errCode} ns=${videoEl.networkState} rs=${videoEl.readyState} url=${cleanUrl.slice(0, 60)}`);

            if (isHls) {
                if (typeof onFatalError === 'function') onFatalError(`播放失敗(E${errCode})`);
                return;
            }

            // 1. 嘗試多策略 Blob 穿透（無 Referer fetch + anonymous GM 多組 Referer）
            const res = await fetchVideoBlobMultiStrategy(cleanUrl, videoEl);
            if (!videoEl.isConnected) return;

            if (res.blob) {
                const typed = res.blob.type && res.blob.type.startsWith('video/')
                    ? res.blob
                    : new Blob([res.blob], { type: 'video/mp4' });
                const bUrl = URL.createObjectURL(typed);
                activeBlobUrls.add(bUrl);
                videoEl.dataset.xpBlobUrl = bUrl;
                videoEl.addEventListener('error', () => {
                    const bCode = videoEl.error?.code || 0;
                    logDiag(`blob video error E${bCode}`);
                    if (typeof onFatalError === 'function') onFatalError(`瀏覽器無法解碼(E${bCode})`);
                }, { once: true });
                videoEl.src = bUrl;
                videoEl.load();
                if (typeof onReadyPlay === 'function') onReadyPlay(videoEl);
                return;
            }

            // 2. 若仍失敗（常見於舊收藏 URL 已失效或 MP4 回 403/404），依推文 ID 向公開接口重新取得最新 MP4/HLS 變體
            if (allowRefresh && tweetId) {
                const freshUrls = await fetchFreshTweetStreams(tweetId, cleanUrl);
                if (!videoEl.isConnected) return;
                const nextUrl = freshUrls.find((u) => u !== cleanUrl) || '';
                if (nextUrl) {
                    if (opts?.item) {
                        opts.item.source = nextUrl;
                        if (opts.item.url) streamCache.set(opts.item.url, nextUrl);
                    }
                    logDiag(`retrying fresh url: ${nextUrl.slice(0, 65)}`);
                    const mode = await attachVideoSource(
                        videoEl,
                        nextUrl,
                        keyId,
                        onReadyPlay,
                        onFatalError,
                        { tweetId, allowRefresh: false, item: opts?.item }
                    );
                    if (mode === 'native' && typeof onReadyPlay === 'function') {
                        onReadyPlay(videoEl);
                    }
                    return;
                }
            }

            const msg = res.status === 404 || res.status === 410
                ? `原影片已失效(HTTP ${res.status})`
                : (res.status === 403 ? `來源拒絕存取(403 · ${res.detail.slice(0, 28)})` : `串流失敗(E${errCode}/${res.detail.slice(0, 24)})`);
            if (typeof onFatalError === 'function') onFatalError(msg);
        };

        videoEl.addEventListener('error', onDirectError, { once: true });
        videoEl.src = cleanUrl;
        videoEl.load();
        return 'native';
    }

    async function attachVideoSource(videoEl, streamUrl, keyId = null, onReadyPlay = null, onFatalError = null, opts = null) {
        if (!videoEl || !streamUrl) return 'none';

        let cleanUrl = streamUrl;
        if (location.protocol === 'https:' && cleanUrl.startsWith('http://')) {
            cleanUrl = cleanUrl.replace(/^http:\/\//i, 'https://');
        }

        const isHls = /\.m3u8(?:\?|$|#)/i.test(cleanUrl);
        if (isHls && !videoEl.canPlayType('application/vnd.apple.mpegurl')) {
            if (keyId !== null && hlsInstances.has(keyId)) {
                try { hlsInstances.get(keyId).destroy(); } catch {}
                hlsInstances.delete(keyId);
            }
            revokeVideoBlob(videoEl);
            const HlsLib = await ensureHlsLibrary();
            if (!HlsLib || !HlsLib.isSupported()) {
                if (typeof onFatalError === 'function') onFatalError('HLS 元件載入失敗');
                return 'none';
            }

            const isTwimg = /twimg\.com/i.test(cleanUrl);
            const startHls = (useGmLoader = false, gmRef = '') => {
                if (keyId !== null && hlsInstances.has(keyId)) {
                    try { hlsInstances.get(keyId).destroy(); } catch {}
                    hlsInstances.delete(keyId);
                }
                const hlsCfg = { enableWorker: false, lowLatencyMode: false };
                if (useGmLoader) {
                    const LoaderCls = createGmHlsLoader(HlsLib, gmRef);
                    if (LoaderCls) hlsCfg.loader = LoaderCls;
                }
                let recoveredMedia = false;
                const hls = new HlsLib(hlsCfg);
                hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
                    if (typeof onReadyPlay === 'function') onReadyPlay(videoEl);
                });
                hls.on(HlsLib.Events.ERROR, (_e, data) => {
                    if (!data?.fatal) return;
                    if (data.type === HlsLib.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
                        recoveredMedia = true;
                        try { hls.recoverMediaError(); return; } catch {}
                    }
                    if (!useGmLoader && data.type === HlsLib.ErrorTypes.NETWORK_ERROR && typeof GM_xmlhttpRequest === 'function') {
                        startHls(true, isTwimg ? 'https://x.com/' : `${location.origin}/`);
                        return;
                    }
                    if (useGmLoader && gmRef !== null) {
                        startHls(true, null);
                        return;
                    }
                    logDiag(`HLS fatal: ${data.details || data.type}`);
                    if (typeof onFatalError === 'function') onFatalError(`HLS 錯誤:${data.details || data.type}`);
                });
                hls.loadSource(cleanUrl);
                hls.attachMedia(videoEl);
                if (keyId !== null) hlsInstances.set(keyId, hls);
            };

            startHls(false, '');
            return 'hls';
        }

        return attachNativeVideoSync(videoEl, cleanUrl, keyId, onReadyPlay, onFatalError, opts);
    }

    // ==================== 4. 通用卡片定位（相容一般頁與收藏頁）與視窗優先探測 ====================
    function countMediaItems(el) {
        let count = 0;
        const seen = new Set();
        el.querySelectorAll('img, video').forEach((m) => {
            if (m.closest('.xp-inline-preview')) return;
            if (m.tagName === 'IMG') {
                if (m.complete && m.naturalWidth > 0 && m.naturalWidth < 60) return;
                const r = m.getBoundingClientRect();
                if (r.width > 0 && r.width < 60) return;
            }
            const parentKey = m.parentElement || m;
            if (!seen.has(parentKey)) {
                seen.add(parentKey);
                count++;
            }
        });
        return count;
    }

    function findGridItemContainer(anchorOrEl) {
        let cur = anchorOrEl;
        while (cur && cur.parentElement && cur.parentElement !== document.body && cur.parentElement !== document.documentElement) {
            const parent = cur.parentElement;
            const pTag = parent.tagName;
            if (pTag === 'MAIN' || pTag === 'SECTION' || pTag === 'HEADER' || pTag === 'NAV' || pTag === 'FOOTER') {
                break;
            }
            if (countMediaItems(parent) > 1) {
                return cur;
            }
            cur = parent;
        }
        return anchorOrEl.closest('article, .card, .item, .video-item, .twi, li') || anchorOrEl.parentElement || anchorOrEl;
    }

    function extractUrlFromAttrs(el, baseUrl = location.href) {
        if (!el) return { url: '', source: '', dataId: '' };
        let url = '';
        let source = '';
        let dataId = '';
        const normCur = normalizeVideoKey(baseUrl);

        if (el.attributes) {
            for (const attr of Array.from(el.attributes)) {
                const name = attr.name.toLowerCase();
                const val = (attr.value || '').trim();
                if (!val) continue;

                if (!dataId && /^data-(?:id|video-?id|item-?id|post-?id|tweet-?id|key)$/i.test(name)) {
                    dataId = val;
                }

                if (name.startsWith('data-') || name === 'onclick' || name === 'href') {
                    const mediaMatch = val.match(/(?:https?:)?\/\/[^"'\s<>]+\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>]*)?/i);
                    if (mediaMatch && !AD_DOMAIN_RE.test(mediaMatch[0])) {
                        try { source = new URL(mediaMatch[0], baseUrl).href; } catch {}
                        if (source) return { url: source, source, dataId };
                    }
                    if (!url && name !== 'data-src' && name !== 'data-original' && !/\.(?:jpg|jpeg|png|webp|gif)(?:\?|$)/i.test(val)) {
                        const urlMatch = val.match(/(?:https?:\/\/[^"'\s<>]+|\/[a-zA-Z0-9/_-]{3,}(?:\?[^"'\s<>]*)?)/);
                        if (urlMatch && !AD_DOMAIN_RE.test(urlMatch[0])) {
                            try {
                                const abs = new URL(urlMatch[0], baseUrl).href;
                                if (!isExternalAdUrl(abs, baseUrl) && normalizeVideoKey(abs) !== normCur) url = abs;
                            } catch {}
                        }
                    }
                }
            }
        }
        return { url, source, dataId };
    }

    function isValidNonAdLink(a, baseUrl = location.href) {
        if (!a) return false;
        const rawHref = (a.getAttribute('href') || '').trim();
        if (!rawHref || rawHref === '#' || rawHref.startsWith('javascript:')) return false;
        if (a.hasAttribute('download') || DOWNLOAD_ATTR_RE.test(rawHref)) return false;
        if (isExternalAdUrl(rawHref, baseUrl)) return false;
        try {
            if (normalizeVideoKey(new URL(rawHref, baseUrl).href) === normalizeVideoKey(baseUrl)) return false;
        } catch {
            return false;
        }
        return true;
    }

    // 通用卡片探測器：支援 <a><img></a>、直接 <video>、以及圖與連結並列的收藏卡片
    function discoverCardTargets(rootDoc, baseUrl = location.href) {
        const targets = [];
        const seenCards = new Set();
        const isLiveDoc = rootDoc === document;

        const addTarget = (card, anchor, img, video) => {
            if (!card || seenCards.has(card)) return;
            const coverEl = img || video;
            if (!coverEl) return;
            seenCards.add(card);
            // 優先選取封面外層的區塊容器（例如 .card-preview），避免把預覽 <video> 硬塞進 <a> 標籤造成版面塌陷或點擊被遮罩攔截
            let mediaBox = (coverEl.parentElement && card.contains(coverEl.parentElement)) ? coverEl.parentElement : (anchor || card);
            if (mediaBox && mediaBox.tagName === 'A' && mediaBox.parentElement && mediaBox.parentElement !== card && card.contains(mediaBox.parentElement)) {
                const p = mediaBox.parentElement;
                const pCls = String(p.className || '');
                if (/preview|thumb|media|poster|cover|video-box/i.test(pCls) || countMediaItems(p) === 1) {
                    mediaBox = p;
                }
            }
            targets.push({ card, anchor: anchor || null, img: img || null, video: video || null, coverEl, mediaBox });
        };

        // 1. 標準結構：a[href] 內含 img 或 video
        rootDoc.querySelectorAll('a[href]').forEach((a) => {
            if (a.closest('#xp-float-panel, #xp-feed-overlay, #xp-feed-drawer, #xp-feed-rec-drawer, header, nav, footer')) return;
            const img = a.querySelector('img');
            const video = a.querySelector('video');
            if (!img && !video) return;
            if (img && isLiveDoc) {
                const r = img.getBoundingClientRect();
                if (r.width > 0 && r.width < 60) return;
                if (img.complete && img.naturalWidth > 0 && img.naturalWidth < 60) return;
            }
            if (!isValidNonAdLink(a, baseUrl)) {
                const hint = extractUrlFromAttrs(a, baseUrl);
                if (!hint.source && !hint.url && !video) return;
            }
            const card = findGridItemContainer(a);
            addTarget(card, a, img, video);
        });

        // 2. 直接內嵌 <video> 卡片（常見於收藏清單）
        rootDoc.querySelectorAll('video').forEach((v) => {
            if (v.closest('#xp-float-panel, #xp-feed-overlay, #xp-feed-drawer, #xp-feed-rec-drawer, .xp-inline-preview, header, nav, footer')) return;
            const card = findGridItemContainer(v);
            if (!card || seenCards.has(card)) return;
            const siblingA = Array.from(card.querySelectorAll('a[href]')).find((a) => isValidNonAdLink(a, baseUrl)) || null;
            addTarget(card, siblingA, card.querySelector('img'), v);
        });

        // 3. 非 <a><img></a> 結構（例如收藏頁用 <div><img></div> 搭配並列 <a>、data-* 或 localStorage）
        rootDoc.querySelectorAll('img').forEach((img) => {
            if (img.closest('#xp-float-panel, #xp-feed-overlay, #xp-feed-drawer, #xp-feed-rec-drawer, .xp-inline-preview, header, nav, footer')) return;
            const card = findGridItemContainer(img);
            if (!card || seenCards.has(card)) return;

            const realSrc = getImgRealSrc(img, baseUrl);
            if (isPlaceholderImgUrl(realSrc)) return;

            if (isLiveDoc) {
                const r = img.getBoundingClientRect();
                const looksThumb = /(?:twimg\.com|thumb|poster|cover|video)/i.test(realSrc);
                if (!looksThumb && ((r.width > 0 && r.width < 80) || (img.complete && img.naturalWidth > 0 && img.naturalWidth < 80))) return;
            }

            const siblingA = Array.from(card.querySelectorAll('a[href]')).find((a) => isValidNonAdLink(a, baseUrl)) || null;
            const attrHint = extractUrlFromAttrs(card, baseUrl);
            const imgHint = extractUrlFromAttrs(img, baseUrl);
            const savedHint = lookupSavedStream({ poster: realSrc, dataId: attrHint.dataId || imgHint.dataId });
            const favCardFallback = isFavoritesPage() && /(?:twimg\.com|thumb|poster|cover|video)/i.test(realSrc);

            if (siblingA || attrHint.source || attrHint.url || imgHint.source || imgHint.url || savedHint || favCardFallback) {
                addTarget(card, siblingA, img, null);
            }
        });

        return targets;
    }

    function extractCardInfo(target, baseUrl = location.href) {
        const { card, anchor: a, img, video } = target;
        const normCur = normalizeVideoKey(baseUrl);
        let url = '';
        let source = '';
        let dataId = '';

        const inlineVideo = video || card.querySelector('video[data-source], video source[src], video[src]');
        const rawSource = inlineVideo?.getAttribute('data-source') || inlineVideo?.getAttribute('src') || inlineVideo?.querySelector?.('source[src]')?.getAttribute('src') || '';
        if (rawSource && !rawSource.startsWith('blob:')) {
            try { source = new URL(rawSource, baseUrl).href; } catch { source = rawSource; }
        }

        if (a && isValidNonAdLink(a, baseUrl)) {
            try { url = new URL(a.getAttribute('href'), baseUrl).href; } catch {}
        }

        for (const el of [a, img, video, card]) {
            const hint = extractUrlFromAttrs(el, baseUrl);
            if (!source && hint.source) source = hint.source;
            if (!url && hint.url) url = hint.url;
            if (!dataId && hint.dataId) dataId = hint.dataId;
        }

        const poster = img
            ? getImgRealSrc(img, baseUrl)
            : (inlineVideo?.getAttribute('poster') ? (() => { try { return new URL(inlineVideo.getAttribute('poster'), baseUrl).href; } catch { return ''; } })() : '');

        // 若還沒抓到串流或連結，查站內 localStorage 與縮圖記憶表
        const saved = lookupSavedStream({ url, poster, dataId });
        if (saved) {
            if (!source && saved.streamUrl) source = saved.streamUrl;
            if (!url && saved.pageUrl && normalizeVideoKey(saved.pageUrl) !== normCur) url = saved.pageUrl;
        }

        if (!url && source) url = source;
        if (!source && url && /\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(url)) source = url;

        const textParts = [];
        const cardHrefs = [];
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
                if (t) textParts.push(t);
            }
        });

        const titleEl = card.querySelector('h1, h2, h3, h4, .title, [class*="title"]');
        const isGenericCta = (s) => /^(?:在\s*x\s*上開[啟启]|開[啟启]影片|open\s+on\s+x|open\s+video|收藏|已收藏|取消收藏|移除|刪除|删除|下載|下载|分享)$/i.test(String(s || '').trim());
        const title = (
            (!isGenericCta(a?.getAttribute('title')) ? a?.getAttribute('title') : '') ||
            (!isGenericCta(titleEl?.textContent) ? titleEl?.textContent : '') ||
            (!isGenericCta(saved?.title) ? saved?.title : '') ||
            textParts.find((t) => t.length >= 2 && !/^\d{1,2}:\d{2}/.test(t) && !isGenericCta(t)) ||
            img?.getAttribute('alt') ||
            (dataId ? `影片 ${dataId.slice(-8)}` : '') ||
            url.split('/').filter(Boolean).pop() ||
            '影片'
        ).replace(/\s+/g, ' ').trim();

        const xStatusLink = card.querySelector('a[href*="/status/"]')?.getAttribute('href') || '';
        const tweetId =
            extractTweetId(dataId) ||
            extractTweetId(card.getAttribute('data-video-key') || '') ||
            extractTweetId(card.getAttribute('data-id') || '') ||
            extractTweetId(xStatusLink) ||
            '';

        const combinedText = `${title} ${textParts.join(' ')} ${img?.getAttribute('alt') || ''} ${url}`;
        const isAi = detectIsAiVideo(combinedText, cardHrefs) || Boolean(saved?.isAi);

        return {
            url,
            poster,
            source,
            dataId,
            tweetId,
            title,
            isAi,
            orient: card.dataset?.xpOrient || saved?.orient || ''
        };
    }

    function applyCardMeta(card, { orient, isAi, verified } = {}) {
        if (!card) return;
        const mediaBox = card.querySelector('.xp-media-box');

        if (isAi) card.dataset.xpAi = '1';
        if (verified) card.dataset.xpOrientVerified = '1';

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
        if (!task?.card || queuedCardSet.has(task.card)) return;
        queuedCardSet.add(task.card);
        probeQueue.push(task);
        pumpProbeQueue();
    }

    function popNextProbeTask() {
        while (probeQueue.length > 0 && !probeQueue[0]?.card?.isConnected) {
            probeQueue.shift();
        }
        if (probeQueue.length <= 1) return probeQueue.shift() || null;

        const vh = window.innerHeight || 800;
        const centerY = vh * 0.5;
        let bestIdx = 0;
        let bestDist = Infinity;
        const scanLimit = Math.min(probeQueue.length, 40);

        for (let i = 0; i < scanLimit; i++) {
            const c = probeQueue[i]?.card;
            if (!c || !c.isConnected) continue;
            const r = c.getBoundingClientRect();
            const dist = (r.width === 0 && r.height === 0) ? 99999 : Math.abs((r.top + r.bottom) * 0.5 - centerY);
            if (dist < bestDist) {
                bestDist = dist;
                bestIdx = i;
            }
        }
        return probeQueue.splice(bestIdx, 1)[0] || null;
    }

    function pumpProbeQueue() {
        while (activeProbes < MAX_CONCURRENT_PROBES && probeQueue.length > 0) {
            const task = popNextProbeTask();
            if (!task || !task.card?.isConnected) continue;
            activeProbes++;
            const hardTimeout = new Promise((res) => setTimeout(res, 12000));
            Promise.race([runVideoProbe(task), hardTimeout]).finally(() => {
                activeProbes = Math.max(0, activeProbes - 1);
                pumpProbeQueue();
            });
        }
    }

    async function runVideoProbe({ card, info }) {
        try {
            let streamUrl = info.source || (info.url ? streamCache.get(info.url) : '') || '';
            let pageAi = info.isAi;

            if (!streamUrl) {
                const saved = lookupSavedStream(info);
                if (saved?.streamUrl) streamUrl = saved.streamUrl;
            }

            if (!streamUrl && info.url) {
                const meta = await resolvePageMetaAndStream(info.url);
                streamUrl = meta.streamUrl || '';
                if (meta.isAi) pageAi = true;
            }

            let verified = false;
            if (streamUrl) {
                info.source = streamUrl;
                if (info.url) streamCache.set(info.url, streamUrl);
                if (detectIsAiVideo(streamUrl)) pageAi = true;

                const videoOrient = await detectVideoStreamOrient(streamUrl);
                if (videoOrient) {
                    info.orient = videoOrient;
                    verified = true;
                }
            }

            if (!info.orient && info.poster) {
                const imgOrient = await detectImageOrient(info.poster);
                if (imgOrient) info.orient = imgOrient;
            }

            if (pageAi) info.isAi = true;
            rememberStreamMapping({
                poster: info.poster,
                pageUrl: info.url,
                streamUrl: info.source,
                orient: info.orient,
                isAi: info.isAi,
                dataId: info.dataId
            });

            if (card.isConnected) {
                applyCardMeta(card, { orient: info.orient, isAi: info.isAi, verified });
                applyRootFlags();
            }
        } catch {}
    }

    // ===== 重載自動刷新其他分頁影片＋隨機洗牌打亂 =====
    function shuffleArray(arr) {
        const out = arr.slice();
        for (let i = out.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [out[i], out[j]] = [out[j], out[i]];
        }
        return out;
    }

    function shuffleCardsInContainer(listContainer) {
        if (!listContainer) return;
        const cards = Array.from(listContainer.children).filter((el) => el.classList.contains('xp-card-wrap'));
        if (cards.length < 2) return;
        const anchor = cards[cards.length - 1].nextSibling;
        const shuffled = shuffleArray(cards);
        const frag = document.createDocumentFragment();
        shuffled.forEach((c) => frag.appendChild(c));
        listContainer.insertBefore(frag, anchor);
    }

    function discoverRandomOtherPageUrls(doc, baseUrl, count = 2) {
        const concretePages = new Map();
        let patternFn = null;
        let maxPage = 1;

        const curUrlObj = new URL(baseUrl);
        let curPage = 1;
        const curPathM = curUrlObj.pathname.match(/\/page[-/](\d+)/i);
        if (curPathM) curPage = parseInt(curPathM[1], 10) || 1;
        else if (curUrlObj.searchParams.get('page')) curPage = parseInt(curUrlObj.searchParams.get('page'), 10) || 1;

        const inspectHref = (rawHref) => {
            if (!rawHref || rawHref === '#' || rawHref.startsWith('javascript:')) return;
            let abs = '';
            try { abs = new URL(rawHref, baseUrl).href; } catch { return; }
            if (isExternalAdUrl(abs, baseUrl)) return;

            let m = abs.match(/([?&]page=)(\d+)/i);
            if (m) {
                const n = parseInt(m[2], 10);
                if (n > 0) {
                    concretePages.set(n, abs);
                    if (n > maxPage) maxPage = n;
                    if (!patternFn) patternFn = (p) => abs.replace(/([?&]page=)\d+/i, `$1${p}`);
                }
                return;
            }
            m = abs.match(/(\/page[-/])(\d+)(\/?(?:\?.*)?)$/i);
            if (m) {
                const n = parseInt(m[2], 10);
                if (n > 0) {
                    concretePages.set(n, abs);
                    if (n > maxPage) maxPage = n;
                    if (!patternFn) patternFn = (p) => abs.replace(/(\/page[-/])\d+/i, `$1${p}`);
                }
            }
        };

        doc.querySelectorAll('.pagination a[href], a[rel="next"][href], a.next[href], a.next-page[href], a[href*="page"]').forEach((a) => {
            inspectHref(a.getAttribute('href'));
        });

        const nextUrl = findNextPageUrl(doc, baseUrl);
        if (nextUrl) inspectHref(nextUrl);

        if (!patternFn && concretePages.size === 0) return [];

        const upperBound = Math.min(Math.max(maxPage, 12), 35);
        let recentUsed = [];
        try {
            const saved = GM_getValue(SHUFFLE_HIST_KEY, []);
            recentUsed = Array.isArray(saved) ? saved : [];
        } catch {}

        const candidates = [];
        for (let p = 1; p <= upperBound; p++) {
            if (p === curPage) continue;
            const url = concretePages.get(p) || (patternFn ? patternFn(p) : '');
            if (url && !infVisitedUrls.has(url)) {
                candidates.push({ p, url, fresh: !recentUsed.includes(p) });
            }
        }

        const freshPool = shuffleArray(candidates.filter((c) => c.fresh));
        const fallbackPool = shuffleArray(candidates.filter((c) => !c.fresh));
        const picked = [...freshPool, ...fallbackPool].slice(0, count);

        if (picked.length > 0) {
            const nextHist = [...recentUsed, ...picked.map((x) => x.p)].slice(-10);
            try { GM_setValue(SHUFFLE_HIST_KEY, nextHist); } catch {}
        }
        return picked.map((x) => x.url);
    }

    async function refreshAndShuffleVideoList(manual = false) {
        if (isRefreshingBatch || feedOpen) return;
        if (!manual && isFavoritesPage()) return;

        const firstCard = document.querySelector('.xp-card-wrap');
        const listContainer = firstCard?.parentElement;
        if (!listContainer) return;

        const currentCards = Array.from(listContainer.children).filter((el) => el.classList.contains('xp-card-wrap'));
        if (currentCards.length < 4) return;

        isRefreshingBatch = true;
        closeAllInlinePreviews();
        shuffleCardsInContainer(listContainer);

        try {
            const otherPageUrls = isFavoritesPage() ? [] : discoverRandomOtherPageUrls(document, location.href, 2);
            if (otherPageUrls.length === 0) {
                if (manual) showToast('🔀 已重新打亂目前列表影片');
                return;
            }

            if (manual) showToast('🎲 正在抽取其他分頁新影片並洗牌...');

            const existingUrls = new Set(
                Array.from(document.querySelectorAll('.xp-card-wrap'))
                    .map((el) => normalizeVideoKey(el.dataset.xpUrl))
                    .filter(Boolean)
            );

            const results = await Promise.all(otherPageUrls.map(async (targetUrl) => {
                try {
                    const res = await fetch(targetUrl, { credentials: 'include' });
                    if (!res.ok) return [];
                    const html = await res.text();
                    const doc = new DOMParser().parseFromString(html, 'text/html');
                    infVisitedUrls.add(targetUrl);

                    const cards = [];
                    discoverCardTargets(doc, targetUrl).forEach((t) => {
                        if (cards.includes(t.card)) return;
                        const info = extractCardInfo(t, targetUrl);
                        const key = normalizeVideoKey(info.url || info.source);
                        if (key && !existingUrls.has(key)) {
                            existingUrls.add(key);
                            cards.push(t.card);
                        }
                    });
                    return cards;
                } catch {
                    return [];
                }
            }));

            const freshCards = results.flat();
            if (freshCards.length > 0 && listContainer.isConnected) {
                const existingList = Array.from(listContainer.children).filter((el) => el.classList.contains('xp-card-wrap'));
                const anchor = existingList.length > 0 ? existingList[existingList.length - 1].nextSibling : null;

                const importedFresh = freshCards.map((c) => document.importNode(c, true));
                const keptOld = shuffleArray(existingList);
                const maxKeepOld = manual ? Math.min(keptOld.length, Math.max(8, Math.floor(importedFresh.length * 0.6))) : keptOld.length;
                keptOld.slice(maxKeepOld).forEach((el) => el.remove());

                const combined = shuffleArray([...importedFresh, ...keptOld.slice(0, maxKeepOld)]);
                const frag = document.createDocumentFragment();
                combined.forEach((c) => frag.appendChild(c));
                listContainer.insertBefore(frag, anchor);

                cleanAdsOnPage();
                enhanceCardsOnPage();
                if (manual) showToast(`🎲 已換入 ${importedFresh.length} 部新影片並完成洗牌`);
                else showToast(`🔀 已自動刷新 ${importedFresh.length} 部其他影片並洗牌`);
            } else if (manual) {
                showToast('🔀 已重新打亂目前列表影片');
            }
        } finally {
            isRefreshingBatch = false;
        }
    }

    // ==================== 5. 列表卡片強化與原地有聲預覽（只預覽不算已看過） ====================
    function closeAllInlinePreviews(exceptContainer = null) {
        if (!exceptContainer && hlsInstances.has('__inline_preview__')) {
            try { hlsInstances.get('__inline_preview__').destroy(); } catch {}
            hlsInstances.delete('__inline_preview__');
        }
        document.querySelectorAll('.xp-inline-preview').forEach((box) => {
            if (exceptContainer && box.parentElement === exceptContainer) return;
            const parentCard = box.closest('.xp-card-wrap');
            if (parentCard) parentCard.classList.remove('xp-previewing');
            const v = box.querySelector('video');
            if (v) {
                try { v.pause(); revokeVideoBlob(v); v.removeAttribute('src'); v.load(); } catch {}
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
            <video playsinline webkit-playsinline preload="metadata" loop></video>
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

        video.muted = triggerMode === 'hover';
        video.volume = 1;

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
            if (video.videoWidth > 0 && video.videoHeight > 0) {
                const orient = video.videoWidth >= video.videoHeight ? 'landscape' : 'portrait';
                item.orient = orient;
                if (card) applyCardMeta(card, { orient, verified: true });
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

        const showInlineErr = (msg) => {
            if (!wrap.isConnected) return;
            statusEl.style.pointerEvents = 'auto';
            statusEl.innerHTML = item.url
                ? `${msg} <a href="${item.url}" target="_blank" rel="noopener">🔗 原頁開啟</a>`
                : msg;
        };

        const playWithSound = (v) => {
            v.muted = triggerMode === 'hover';
            v.volume = 1;
            const p = v.play();
            if (p && typeof p.catch === 'function') {
                p.catch((err) => {
                    if (!wrap.isConnected || (err && err.name === 'AbortError')) return;
                    logDiag(`preview play reject: ${err?.name || err}`);
                    v.muted = true;
                    v.setAttribute('muted', '');
                    v.play().catch((err2) => {
                        logDiag(`preview muted play reject: ${err2?.name || err2}`);
                    });
                });
            }
        };

        // 若已知 MP4 串流網址，必須在點擊事件內「同步」掛載並呼叫 play()，避免 iOS Safari 遺失手勢權限
        const directSrc = item.source || (item.url && /\.(?:mp4|webm)(?:\?|$|#)/i.test(item.url) ? item.url : '') || (item.url ? streamCache.get(item.url) : '');
        if (directSrc && !/\.m3u8(?:\?|$|#)/i.test(directSrc)) {
            let cleanUrl = directSrc;
            if (location.protocol === 'https:' && cleanUrl.startsWith('http://')) {
                cleanUrl = cleanUrl.replace(/^http:\/\//i, 'https://');
            }
            logDiag(`preview sync start: ${cleanUrl.slice(0, 65)}`);
            attachNativeVideoSync(
                video,
                cleanUrl,
                '__inline_preview__',
                playWithSound,
                (reason) => showInlineErr(`⚠️ ${reason || '串流無法播放'}`),
                { tweetId: item.tweetId || '', item }
            );
            playWithSound(video);
            return;
        }

        const streamUrl = await resolveStreamUrl(item);
        if (!wrap.isConnected) return;

        if (!streamUrl) {
            logDiag(`preview resolve empty: url=${item.url || '(none)'}`);
            showInlineErr(item.url ? '⚠️ 無法解析串流' : '⚠️ 未找到收藏影片網址');
            return;
        }

        logDiag(`preview async start: ${streamUrl.slice(0, 65)}`);
        const mode = await attachVideoSource(
            video,
            streamUrl,
            '__inline_preview__',
            playWithSound,
            (reason) => showInlineErr(`⚠️ ${reason || '串流無法播放'}`),
            { tweetId: item.tweetId || '', item }
        );
        if (mode === 'native') {
            playWithSound(video);
        }
    }

    function buildLatestCardInfo(card, mediaBox) {
        const anchor = mediaBox?.querySelector?.('a[href]') || (mediaBox?.tagName === 'A' ? mediaBox : null) || card.querySelector('a[href]');
        const img = mediaBox?.querySelector?.('img') || card.querySelector('img');
        const video = mediaBox?.querySelector?.('video:not(.xp-inline-preview video)') || card.querySelector('video:not(.xp-inline-preview video)');
        const fresh = extractCardInfo({ card, anchor, img, video }, location.href);
        const url = fresh.url || card.dataset.xpUrl || '';
        const source = fresh.source || (url && /\.(?:mp4|m3u8|webm)(?:\?|$|#)/i.test(url) ? url : '') || (url ? streamCache.get(url) : '') || '';
        return Object.assign({}, fresh, {
            url: url || source,
            source,
            tweetId: fresh.tweetId || card.dataset.xpTweetId || '',
            poster: fresh.poster || card.dataset.xpPoster || '',
            orient: card.dataset.xpOrient || fresh.orient || '',
            isAi: card.dataset.xpAi === '1' || fresh.isAi
        });
    }

    function installGlobalCoverClickDelegator() {
        if (window.__xpGlobalCoverClickBound) return;
        window.__xpGlobalCoverClickBound = true;

        window.addEventListener('click', (e) => {
            if (feedOpen) return;
            const target = e.target;
            if (!target || target.nodeType !== 1) return;
            if (target.closest('#xp-float-panel, #xp-feed-overlay, #xp-feed-drawer, #xp-feed-rec-drawer, #xp-infinite-bar')) return;

            const mediaBox = target.closest('.xp-media-box, .video-card .card-preview');
            if (!mediaBox) return;
            const card = mediaBox.closest('.xp-card-wrap, .video-card');
            if (!card) return;

            // 放行預覽失敗訊息裡的「🔗 原頁開啟」
            if (target.closest('.xp-inline-status a')) {
                e.stopPropagation();
                return;
            }

            // 僅放行卡片內部、不包含封面的小操作按鈕（如收藏愛心／取消收藏／刪除按鈕）
            const coverEl = mediaBox.querySelector('img, video:not(.xp-inline-preview video)');
            const clickedCtrl = target.closest('button, [role="button"], .fav, .favorite, .bookmark, .like, .heart, [class*="remove"], [class*="delete"]');
            if (
                clickedCtrl &&
                clickedCtrl !== card &&
                clickedCtrl !== mediaBox &&
                card.contains(clickedCtrl) &&
                (!coverEl || !clickedCtrl.contains(coverEl)) &&
                !clickedCtrl.closest('.xp-inline-preview')
            ) {
                logDiag(`click passthrough ctrl: ${clickedCtrl.tagName}.${String(clickedCtrl.className || '').slice(0, 30)}`);
                return;
            }

            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            if (target.closest('.xp-inline-bar') || Date.now() - lastInlineScrubTs < 260) {
                return;
            }

            if (!card.classList.contains('xp-card-wrap')) {
                enhanceCardsOnPage();
            }

            const activeWrap = mediaBox.querySelector('.xp-inline-preview');
            const curInfo = buildLatestCardInfo(card, mediaBox);
            if (!activeWrap) {
                logDiag(`cover tap #1 -> preview (${curInfo.source ? 'hasSrc' : 'noSrc'})`);
                openInlineCardPreview(card, mediaBox, curInfo, 'click');
            } else {
                logDiag(`cover tap #2 -> feed (${curInfo.source ? 'hasSrc' : 'noSrc'})`);
                openFeedMode(curInfo);
            }
        }, true);
    }

    function enhanceCardsOnPage() {
        scanSiteStorageForStreams();
        const targets = discoverCardTargets(document, location.href);

        targets.forEach((t) => {
            const { card, anchor: a, img, video: vid, coverEl, mediaBox } = t;

            if (card.dataset.xpEnhanced === '1' && card.dataset.xpClickBound === '1') {
                cleanCardOverlays(card, mediaBox, coverEl);
                // 若先前尚未抓到網址，嘗試補抓一次（相容 SPA／收藏頁延遲渲染）
                if (!card.dataset.xpUrl) {
                    const lateInfo = extractCardInfo(t, location.href);
                    if (lateInfo.url || lateInfo.source) {
                        card.dataset.xpUrl = lateInfo.url || lateInfo.source;
                        if (lateInfo.source && lateInfo.url) streamCache.set(lateInfo.url, lateInfo.source);
                    }
                }
                if (card.dataset.xpOrientVerified !== '1') {
                    const realPoster = img ? getImgRealSrc(img, location.href) : '';
                    if (!card.dataset.xpOrient && img && img.complete && img.naturalWidth > 40 && !isPlaceholderImgUrl(img.currentSrc || img.src)) {
                        applyCardMeta(card, { orient: img.naturalWidth >= img.naturalHeight ? 'landscape' : 'portrait' });
                    } else if (!card.dataset.xpOrient && realPoster) {
                        detectImageOrient(realPoster).then((o) => {
                            if (o && card.isConnected && !card.dataset.xpOrient) applyCardMeta(card, { orient: o });
                        });
                    }
                    if (!queuedCardSet.has(card) && (card.dataset.xpUrl || card.dataset.xpPoster)) {
                        enqueueVideoProbe({
                            card,
                            info: {
                                url: card.dataset.xpUrl || '',
                                poster: card.dataset.xpPoster || realPoster,
                                source: (card.dataset.xpUrl ? streamCache.get(card.dataset.xpUrl) : '') || '',
                                dataId: card.dataset.xpDataId || '',
                                title: card.dataset.xpTitle || '',
                                isAi: card.dataset.xpAi === '1',
                                orient: card.dataset.xpOrient || ''
                            }
                        });
                    }
                }
                return;
            }

            const info = extractCardInfo(t, location.href);
            const canEnhancePlayback = Boolean(info.source || info.url || (isFavoritesPage() && info.poster));

            card.dataset.xpEnhanced = '1';
            card.classList.add('xp-card-wrap');
            mediaBox.classList.add('xp-media-box');
            if (getComputedStyle(mediaBox).position === 'static') {
                mediaBox.style.position = 'relative';
            }

            cleanCardOverlays(card, mediaBox, coverEl);
            setTimeout(() => {
                if (card.isConnected) cleanCardOverlays(card, mediaBox, coverEl);
            }, 400);

            card.dataset.xpUrl = info.url || '';
            card.dataset.xpTitle = info.title || '';
            card.dataset.xpPoster = info.poster || '';
            card.dataset.xpDataId = info.dataId || '';
            card.dataset.xpTweetId = info.tweetId || '';
            card.dataset.xpAi = info.isAi ? '1' : '0';
            if (info.source && info.url) {
                streamCache.set(info.url, info.source);
                rememberStreamMapping({ poster: info.poster, pageUrl: info.url, streamUrl: info.source, orient: info.orient, isAi: info.isAi, dataId: info.dataId });
            }

            applyCardWatchedUI(card);

            const urlOrient = parseOrientFromUrl(info.source || info.url);
            if (urlOrient) {
                info.orient = urlOrient;
                applyCardMeta(card, { orient: urlOrient, isAi: info.isAi, verified: true });
            } else if (info.orient) {
                applyCardMeta(card, { orient: info.orient, isAi: info.isAi });
            } else if (img && img.complete && img.naturalWidth > 40 && !isPlaceholderImgUrl(img.currentSrc || img.src)) {
                const initOrient = img.naturalWidth >= img.naturalHeight ? 'landscape' : 'portrait';
                info.orient = initOrient;
                applyCardMeta(card, { orient: initOrient, isAi: info.isAi });
            } else if (vid && vid.videoWidth > 0 && vid.videoHeight > 0) {
                const initOrient = vid.videoWidth >= vid.videoHeight ? 'landscape' : 'portrait';
                info.orient = initOrient;
                applyCardMeta(card, { orient: initOrient, isAi: info.isAi, verified: true });
            } else {
                if (img) img.loading = 'eager';
                applyCardMeta(card, { orient: '', isAi: info.isAi });
                if (info.poster) {
                    detectImageOrient(info.poster).then((imgOrient) => {
                        if (card.isConnected && !card.dataset.xpOrient && imgOrient) {
                            info.orient = imgOrient;
                            applyCardMeta(card, { orient: imgOrient, isAi: info.isAi });
                        }
                    });
                }
            }

            if (canEnhancePlayback && card.dataset.xpOrientVerified !== '1') {
                enqueueVideoProbe({ card, info });
            }

            if (!canEnhancePlayback || card.dataset.xpClickBound === '1') return;
            card.dataset.xpClickBound = '1';

            let hoverTimer = null;
            mediaBox.addEventListener('mouseenter', () => {
                if (Date.now() - lastTouchTs < 800) return;
                hoverTimer = setTimeout(() => {
                    if (!mediaBox.querySelector('.xp-inline-preview')) {
                        const fresh = buildLatestCardInfo(card, mediaBox);
                        openInlineCardPreview(card, mediaBox, fresh, 'hover');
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
        if (infNextUrl && infVisitedUrls.has(infNextUrl) && !isFavoritesPage()) {
            const alt = discoverRandomOtherPageUrls(document, location.href, 1)[0];
            if (alt) infNextUrl = alt;
        }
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
                Array.from(document.querySelectorAll('.xp-card-wrap'))
                    .map((el) => normalizeVideoKey(el.dataset.xpUrl))
                    .filter(Boolean)
            );

            const candidateCards = [];
            discoverCardTargets(doc, targetUrl).forEach((t) => {
                if (candidateCards.includes(t.card)) return;
                const info = extractCardInfo(t, targetUrl);
                const key = normalizeVideoKey(info.url || info.source);
                if (key && !existingUrls.has(key)) {
                    existingUrls.add(key);
                    candidateCards.push(t.card);
                }
            });

            if (candidateCards.length === 0) {
                infDone = true;
                setInfiniteBar(false);
                return false;
            }

            const toAppend = (cfg.shuffleOnReload && !isFavoritesPage()) ? shuffleArray(candidateCards) : candidateCards;
            const frag = document.createDocumentFragment();
            toAppend.forEach((c) => frag.appendChild(document.importNode(c, true)));
            listContainer.appendChild(frag);

            infVisitedUrls.add(targetUrl);
            infLoadedPages++;
            infNextUrl = findNextPageUrl(doc, targetUrl);

            cleanAdsOnPage();
            enhanceCardsOnPage();
            pumpProbeQueue();

            if (!infNextUrl || infVisitedUrls.has(infNextUrl)) {
                const alt = isFavoritesPage() ? '' : discoverRandomOtherPageUrls(doc, targetUrl, 1)[0];
                if (alt) infNextUrl = alt;
                else infDone = true;
            }
            setInfiniteBar(false);

            if ((cfg.orientFilter !== 'all' || cfg.aiFilter !== 'all') && emptyFilterPageStreak < 3) {
                emptyFilterPageStreak++;
                setTimeout(() => {
                    enhanceCardsOnPage();
                    checkBottomAndLoad();
                }, 900);
            }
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
    // ==================== 7. 抖音模式（含「✨ 猜你喜歡」個人化推薦） ====================
    function passFeedFilters(item) {
        if (cfg.aiFilter === 'only' && !item.isAi) return false;
        if (cfg.aiFilter === 'exclude' && item.isAi) return false;
        if (cfg.orientFilter !== 'all' && item.orient && item.orient !== cfg.orientFilter) return false;
        // 收藏頁中不自動隱藏已看過，避免收藏影片全部被濾掉
        if (!isFavoritesPage() && cfg.watchedMode === 'hide' && isWatchedUrl(item.url)) return false;
        return true;
    }

    function collectFeedItemsFromDoc(doc, baseUrl, existingUrls = new Set()) {
        const items = [];
        discoverCardTargets(doc, baseUrl).forEach((t) => {
            const info = extractCardInfo(t, baseUrl);
            const key = normalizeVideoKey(info.url || info.source);
            if (!key || existingUrls.has(key)) return;
            existingUrls.add(key);

            if (doc === document) {
                if (t.card.dataset.xpOrient) info.orient = t.card.dataset.xpOrient;
                if (t.card.dataset.xpAi === '1') info.isAi = true;
            }
            if (info.url && streamCache.has(info.url)) info.source = streamCache.get(info.url);
            else if (info.source && info.url) streamCache.set(info.url, info.source);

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

            raw.forEach((it) => {
                const k = normalizeVideoKey(it.url || it.source);
                if (k && !recExtraPool.has(k)) recExtraPool.set(k, it);
            });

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

    async function fetchExtraRecCandidates(maxPages = 2) {
        const urls = discoverRandomOtherPageUrls(document, location.href, maxPages);
        await Promise.all(urls.map(async (u) => {
            try {
                const res = await fetch(u, { credentials: 'include' });
                if (!res.ok) return;
                const html = await res.text();
                const doc = new DOMParser().parseFromString(html, 'text/html');
                const items = collectFeedItemsFromDoc(doc, u, new Set());
                items.forEach((it) => {
                    const k = normalizeVideoKey(it.url || it.source);
                    if (k && !recExtraPool.has(k)) recExtraPool.set(k, it);
                });
            } catch {}
        }));
    }

    function buildRecommendationsForCurrent(currentItem) {
        const curKey = normalizeVideoKey(currentItem?.url || currentItem?.source || '');
        const curTokens = new Set(extractTokens(`${currentItem?.title || ''} ${currentItem?.url || ''}`));

        const prefLandscape = prefData.orient.landscape || 0;
        const prefPortrait = prefData.orient.portrait || 0;
        const favoredOrient = prefLandscape === prefPortrait
            ? (currentItem?.orient || '')
            : (prefPortrait > prefLandscape ? 'portrait' : 'landscape');

        const favoredAi = (prefData.ai.yes || 0) > (prefData.ai.no || 0) ? true : Boolean(currentItem?.isAi);

        const candidateMap = new Map();
        const addCandidate = (it, isRelated = false) => {
            const k = normalizeVideoKey(it?.url || it?.source);
            if (!k || k === curKey) return;
            const prev = candidateMap.get(k);
            if (!prev) {
                candidateMap.set(k, Object.assign({}, it, { _isRelated: isRelated || Boolean(it.fromRelated) }));
            } else if (isRelated) {
                prev._isRelated = true;
            }
        };

        const curMeta = currentItem?.url ? pageMetaCache.get(currentItem.url) : null;
        if (curMeta && Array.isArray(curMeta.related)) {
            curMeta.related.forEach((r) => addCandidate(r, true));
        }
        recExtraPool.forEach((it) => addCandidate(it, Boolean(it.fromRelated)));
        collectFeedItemsFromDoc(document, location.href, new Set()).forEach((it) => addCandidate(it, false));
        feedItems.forEach((it) => addCandidate(it, false));

        const scored = [];
        candidateMap.forEach((item) => {
            if (!passFeedFilters(item)) return;
            const watched = isWatchedUrl(item.url);
            let score = Math.random() * 14;
            let reason = '✨ 猜你喜歡';

            if (!watched) score += 24;
            else score -= 18;

            if (item._isRelated) {
                score += 36;
                reason = '🔥 相關推薦';
            }

            if (favoredOrient && item.orient === favoredOrient) {
                score += 22;
                if (reason === '✨ 猜你喜歡') {
                    reason = favoredOrient === 'portrait' ? '📱 偏好豎屏' : '📺 偏好橫屏';
                }
            }

            if (favoredAi && item.isAi) {
                score += 24;
                if (reason === '✨ 猜你喜歡') reason = '🤖 同類 AI';
            } else if (!favoredAi && !item.isAi) {
                score += 8;
            }

            const itemTokens = extractTokens(`${item.title || ''} ${item.url || ''}`);
            let matchedCur = 0;
            let matchedHist = 0;
            itemTokens.forEach((tk) => {
                if (curTokens.has(tk)) matchedCur++;
                if (prefData.tokens[tk]) matchedHist += Math.min(4, prefData.tokens[tk]);
            });
            if (matchedCur > 0) {
                score += matchedCur * 14;
                if (!item._isRelated) reason = '🎯 相似題材';
            }
            if (matchedHist > 0) {
                score += matchedHist * 5;
                if (reason === '✨ 猜你喜歡') reason = '💡 符合偏好';
            }

            scored.push({ item, score, reason });
        });

        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, 12);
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
        const targetStart = startItem && typeof startItem === 'object' && (startItem.url || startItem.source) ? startItem : null;

        closeAllInlinePreviews();
        scanSiteStorageForStreams();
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
                <button type="button" id="xp-feed-rec-btn" class="xp-fbtn rec-btn">✨ 猜你喜歡</button>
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

        document.getElementById('xp-feed-rec-drawer')?.remove();
        const recDrawerEl = document.createElement('div');
        recDrawerEl.id = 'xp-feed-rec-drawer';
        recDrawerEl.innerHTML = `
            <div class="xp-drawer-head">
                <span id="xp-rec-title">✨ 你可能喜歡的其他影片</span>
                <div style="display:flex;gap:6px;">
                    <button type="button" id="xp-rec-refresh" class="xp-fbtn rec-btn">🔄 換一批</button>
                    <button type="button" id="xp-rec-close" class="xp-fbtn">✕ 關閉</button>
                </div>
            </div>
            <div id="xp-rec-scroll" class="xp-drawer-scroll">
                <div id="xp-rec-sub" class="xp-rec-sub">依據目前影片與你的觀看偏好（方向、AI 類型與未看過）為你挑選</div>
                <div id="xp-rec-grid" class="xp-drawer-grid"></div>
            </div>
        `;
        document.body.appendChild(recDrawerEl);

        [drawerEl, recDrawerEl].forEach((d) => {
            ['touchstart', 'touchmove', 'touchend', 'wheel'].forEach((evt) => {
                d.addEventListener(evt, (e) => e.stopPropagation(), { passive: true });
            });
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
        const recGrid = recDrawerEl.querySelector('#xp-rec-grid');
        const recSubEl = recDrawerEl.querySelector('#xp-rec-sub');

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
            if (item && video.videoWidth > 0 && video.videoHeight > 0) {
                const orient = video.videoWidth >= video.videoHeight ? 'landscape' : 'portrait';
                item.orient = orient;
                syncCardMetaByUrl(item.url, { orient, verified: true });
                if (idx === feedIndex) syncBottomDock(item);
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
            st.innerHTML = item.url
                ? `${msg} <a href="${item.url}" target="_blank" rel="noopener">🔗 原頁觀看</a>`
                : msg;
            st.style.pointerEvents = 'auto';
            st.style.display = 'block';
        };

        const buildSlide = (item, idx) => {
            const slide = document.createElement('div');
            slide.className = 'xp-feed-slide';
            slide.innerHTML = `
                ${item.poster ? `<img class="xp-feed-poster" referrerpolicy="no-referrer" src="${item.poster}" alt="" />` : ''}
                <video class="xp-feed-video" playsinline webkit-playsinline preload="metadata" loop></video>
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
                markAsWatched(item.url || item.source, item);
                if (idx === feedIndex) syncBottomDock(item);
            });
            video.addEventListener('waiting', () => {
                if (idx === feedIndex && statusEl) {
                    statusEl.textContent = '⏳ 緩衝中...';
                    statusEl.style.display = 'block';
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

        const jumpToRecommendedItem = (recItem) => {
            recDrawerEl.classList.remove('open');
            const recKey = normalizeVideoKey(recItem.url || recItem.source);
            const existIdx = feedItems.findIndex((it) => normalizeVideoKey(it.url || it.source) === recKey);
            if (existIdx >= 0) {
                goToSlide(existIdx);
                return;
            }
            feedItems.push(Object.assign({}, recItem));
            goToSlide(feedItems.length - 1);
        };

        const renderRecommendations = async (forceFetchMore = false) => {
            const currentItem = feedItems[feedIndex] || null;
            recSubEl.textContent = '⏳ 正在分析你的觀看偏好並挑選其他推薦影片...';

            if (forceFetchMore || recExtraPool.size < 12) {
                await fetchExtraRecCandidates(forceFetchMore ? 2 : 1);
            }
            if (!feedOpen) return;

            const recs = buildRecommendationsForCurrent(currentItem);
            const pLand = prefData.orient.landscape || 0;
            const pPort = prefData.orient.portrait || 0;
            const prefHint = pLand === pPort
                ? '依據目前影片與未看過紀錄隨機精選'
                : `偏好偵測：常看${pPort > pLand ? '📱 豎屏' : '📺 橫屏'}${(prefData.ai.yes || 0) > (prefData.ai.no || 0) ? ' · 🤖 AI 題材' : ''}（優先未看過）`;
            recSubEl.textContent = `${prefHint} · 共 ${recs.length} 部`;

            recGrid.innerHTML = '';
            if (recs.length === 0) {
                recGrid.innerHTML = '<div class="xp-drawer-footer">找不到符合目前篩選條件的其他影片，點右上角「🔄 換一批」再試試</div>';
                return;
            }

            const frag = document.createDocumentFragment();
            recs.forEach(({ item, reason }) => {
                const watched = isWatchedUrl(item.url);
                const cell = document.createElement('div');
                cell.className = `xp-drawer-item${watched ? ' watched' : ''}`;
                cell.innerHTML = `
                    <div class="xp-drawer-thumb">
                        ${item.poster ? `<img referrerpolicy="no-referrer" src="${item.poster}" loading="lazy" alt="" />` : ''}
                        <div class="xp-drawer-tags">
                            ${watched ? '<span class="xp-badge watched">✓</span>' : ''}
                            ${item.isAi ? '<span class="xp-badge ai">AI</span>' : ''}
                            ${item.orient ? `<span class="xp-badge ${item.orient === 'portrait' ? 'portrait' : ''}">${item.orient === 'portrait' ? '豎' : '橫'}</span>` : ''}
                        </div>
                        <span class="xp-badge reason xp-drawer-reason">${reason}</span>
                    </div>
                    <div class="xp-drawer-caption"></div>
                `;
                cell.querySelector('.xp-drawer-caption').textContent = item.title;
                cell.addEventListener('click', () => jumpToRecommendedItem(item));
                frag.appendChild(cell);
            });
            recGrid.appendChild(frag);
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
            if (feedLoadingMore) return false;
            if (!feedNextUrl || feedVisitedUrls.has(feedNextUrl)) {
                const alt = isFavoritesPage() ? '' : discoverRandomOtherPageUrls(document, location.href, 1)[0];
                if (alt && !feedVisitedUrls.has(alt)) feedNextUrl = alt;
                else return false;
            }
            feedLoadingMore = true;
            if (drawerEl.classList.contains('open')) updateDrawerFooter('⏳ 正在載入下一頁...', false);

            try {
                const existingUrls = new Set(feedItems.map((it) => normalizeVideoKey(it.url || it.source)));
                let added = 0;
                let attempts = 0;
                while (feedNextUrl && !feedVisitedUrls.has(feedNextUrl) && attempts < maxPages) {
                    attempts++;
                    const urlToFetch = feedNextUrl;
                    feedVisitedUrls.add(urlToFetch);
                    const { items, nextUrl } = await fetchFeedNextPage(urlToFetch, existingUrls);
                    feedNextUrl = nextUrl;
                    if (items.length > 0) {
                        feedItems.push(...((cfg.shuffleOnReload && !isFavoritesPage()) ? shuffleArray(items) : items));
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
            getSlides().forEach((sl) => revokeVideoBlob(sl.querySelector('video')));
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
            if (preferredStartItem && (preferredStartItem.url || preferredStartItem.source)) {
                const startKey = normalizeVideoKey(preferredStartItem.url || preferredStartItem.source);
                startIdx = feedItems.findIndex((it) => normalizeVideoKey(it.url || it.source) === startKey);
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
                        revokeVideoBlob(v);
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
                    statusEl.textContent = '⏳ 正在載入影片...';
                    statusEl.style.pointerEvents = 'none';
                    statusEl.style.display = 'block';
                }

                const directSrc = item.source || (item.url && /\.(?:mp4|webm)(?:\?|$|#)/i.test(item.url) ? item.url : '') || (item.url ? streamCache.get(item.url) : '');
                if (directSrc && !/\.m3u8(?:\?|$|#)/i.test(directSrc)) {
                    let cleanUrl = directSrc;
                    if (location.protocol === 'https:' && cleanUrl.startsWith('http://')) {
                        cleanUrl = cleanUrl.replace(/^http:\/\//i, 'https://');
                    }
                    slide.dataset.loaded = '1';
                    logDiag(`feed[${idx}] sync start: ${cleanUrl.slice(0, 65)}`);
                    attachNativeVideoSync(
                        video,
                        cleanUrl,
                        idx,
                        tryPlayVideo,
                        (reason) => {
                            if (feedOpen && idx === feedIndex) showSlideError(slide, item, `⚠️ ${reason || '串流無法播放'}`);
                        },
                        { tweetId: item.tweetId || '', item }
                    );
                    tryPlayVideo(video);
                } else {
                    const streamUrl = await resolveStreamUrl(item);
                    if (!feedOpen || idx !== feedIndex) return;

                    if (!streamUrl) {
                        logDiag(`feed[${idx}] resolve empty`);
                        showSlideError(slide, item, item.url ? '⚠️ 無法解析此影片串流' : '⚠️ 此收藏項目缺少影片網址');
                        return;
                    }
                    slide.dataset.loaded = '1';
                    logDiag(`feed[${idx}] async start: ${streamUrl.slice(0, 65)}`);
                    const mode = await attachVideoSource(
                        video,
                        streamUrl,
                        idx,
                        tryPlayVideo,
                        (reason) => {
                            if (feedOpen && idx === feedIndex) showSlideError(slide, item, `⚠️ ${reason || '串流無法播放'}`);
                        },
                        { tweetId: item.tweetId || '', item }
                    );
                    if (mode === 'native') tryPlayVideo(video);
                }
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

        overlay.querySelector('#xp-feed-rec-btn').addEventListener('click', () => {
            drawerEl.classList.remove('open');
            recDrawerEl.classList.add('open');
            renderRecommendations(false);
        });
        recDrawerEl.querySelector('#xp-rec-refresh').addEventListener('click', () => renderRecommendations(true));
        recDrawerEl.querySelector('#xp-rec-close').addEventListener('click', () => recDrawerEl.classList.remove('open'));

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
            recDrawerEl.classList.remove('open');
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
            if (drawerEl.classList.contains('open') || recDrawerEl.classList.contains('open')) return;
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
        activeBlobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch {} });
        activeBlobUrls.clear();
        document.getElementById('xp-feed-overlay')?.remove();
        document.getElementById('xp-feed-drawer')?.remove();
        document.getElementById('xp-feed-rec-drawer')?.remove();
    }

    document.addEventListener('keydown', (e) => {
        if (!feedOpen || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
        const v = document.querySelectorAll('#xp-feed-track > .xp-feed-slide')[feedIndex]?.querySelector('video');
        if (e.key === 'Escape') {
            const recOpen = document.getElementById('xp-feed-rec-drawer')?.classList.contains('open');
            const drwOpen = document.getElementById('xp-feed-drawer')?.classList.contains('open');
            if (recOpen) document.getElementById('xp-feed-rec-drawer').classList.remove('open');
            else if (drwOpen) document.getElementById('xp-feed-drawer').classList.remove('open');
            else closeFeedMode();
        } else if (e.key === 'ArrowDown' && feedIndex < feedItems.length - 1) feedGoToSlide?.(feedIndex + 1);
        else if (e.key === 'ArrowUp' && feedIndex > 0) feedGoToSlide?.(feedIndex - 1);
        else if (e.key === 'ArrowLeft' && v) v.currentTime = Math.max(0, v.currentTime - 5);
        else if (e.key === 'ArrowRight' && v && Number.isFinite(v.duration)) v.currentTime = Math.min(v.duration, v.currentTime + 5);
        else if (e.code === 'Space' && v) { e.preventDefault(); v.paused ? v.play().catch(() => {}) : v.pause(); }
    });

    // ==================== 8. 一鍵診斷與懸浮控制面板 ====================
    async function copyDiagnosticReport() {
        const cards = document.querySelectorAll('.xp-card-wrap');
        const firstCard = cards[0] || document.querySelector('main img, article img, .card img')?.closest('article, li, div');
        const lsKeys = [];
        let libSample = '(none)';
        try {
            for (let i = 0; i < window.localStorage.length; i++) {
                const k = window.localStorage.key(i);
                if (k && !k.startsWith('xpink_plus_') && !/token|auth|session|pass|secret|jwt|cookie/i.test(k)) {
                    lsKeys.push(k);
                }
            }
            const libRaw = window.localStorage.getItem('cliprank-library-v3');
            if (libRaw) {
                const parsed = JSON.parse(libRaw);
                const sample = Array.isArray(parsed) ? parsed[0] : (parsed?.items?.[0] || parsed?.favorites?.[0] || Object.values(parsed || {})[0]);
                libSample = JSON.stringify(sample).slice(0, 450);
            }
        } catch {}

        const compactCardHtml = (firstCard?.outerHTML || '(none)')
            .replace(/\s+srcset="[^"]*"/gi, ' srcset="[...]"')
            .slice(0, 1400);

        const mb = firstCard?.querySelector('.xp-media-box');
        const mbCs = mb ? getComputedStyle(mb) : null;
        const mbRect = mb ? mb.getBoundingClientRect() : null;
        const metaRef = document.querySelector('meta[name="referrer"]')?.getAttribute('content') || '(none)';

        const report = [
            `v1.6.5 | URL: ${location.pathname}${location.search}${location.hash}`,
            `isFav: ${isFavoritesPage()} | xpCards: ${cards.length} | imgs: ${document.querySelectorAll('img').length} | videos: ${document.querySelectorAll('video').length} | lsMap: ${siteStorageMap.size}`,
            `cfg: orient=${cfg.orientFilter} ai=${cfg.aiFilter} watched=${cfg.watchedMode} | metaRef=${metaRef} | GM_xhr=${typeof GM_xmlhttpRequest}`,
            `mediaBox: ${mb ? `${mb.tagName}.${mb.className} disp=${mbCs?.display} pos=${mbCs?.position} ${Math.round(mbRect?.width || 0)}x${Math.round(mbRect?.height || 0)}` : '(none)'}`,
            `lsKeys: ${lsKeys.join(', ') || '(none)'}`,
            `libSample: ${libSample}`,
            `diagLogs: ${diagLogs.length ? diagLogs.join(' || ') : '(no clicks yet)'}`,
            `firstCardHTML:\n${compactCardHtml}`
        ].join('\n');

        try {
            await navigator.clipboard.writeText(report);
            showToast('🩺 已複製收藏頁診斷資訊，直接貼上即可');
        } catch {
            prompt('請長按全選複製以下診斷資訊：', report);
        }
    }

    function createFloatingPanel() {
        if (!document.body || document.getElementById('xp-float-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'xp-float-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        panel.innerHTML = `
            <div class="xp-panel-head" id="xp-panel-head">
                <span>⚡ Xpink 增強 v1.6.5</span>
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
                    <button type="button" id="xp-btn-shuffle" class="xp-btn ${cfg.shuffleOnReload ? 'on' : ''}">${cfg.shuffleOnReload ? '🔀 重載洗牌：開' : '🔀 重載洗牌：關'}</button>
                    <button type="button" id="xp-btn-refresh-now" class="xp-btn">🎲 立即換批</button>
                    <button type="button" id="xp-btn-inf" class="xp-btn ${cfg.infiniteScroll ? 'on' : ''}">♾️ 無限滾動</button>
                    <button type="button" id="xp-btn-ads" class="xp-btn ${cfg.blockAds ? 'on' : ''}">🛡️ 去廣告</button>
                    <button type="button" id="xp-btn-diag" class="xp-btn" style="grid-column: 1 / -1;">🩺 診斷複製（收藏頁異常時點此）</button>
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
            enhanceCardsOnPage();
            pumpProbeQueue();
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

        panel.querySelector('#xp-btn-shuffle').addEventListener('click', () => {
            cfg.shuffleOnReload = !cfg.shuffleOnReload;
            saveCfg();
            applyRootFlags();
            showToast(cfg.shuffleOnReload ? '🔀 已開啟：重載時自動刷新其他影片並洗牌' : '已關閉重載自動洗牌');
        });

        panel.querySelector('#xp-btn-refresh-now').addEventListener('click', () => {
            refreshAndShuffleVideoList(true);
        });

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

        panel.querySelector('#xp-btn-diag').addEventListener('click', copyDiagnosticReport);
    }

    // ==================== 9. 啟動與監聽 ====================
    injectStyles();
    applyRootFlags();
    installAdHooks();
    installApiSniffer();
    installGlobalCoverClickDelegator();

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

    function maybeTriggerInitialShuffle() {
        if (initialShuffleTriggered || !cfg.shuffleOnReload || isFavoritesPage()) return;
        const cards = document.querySelectorAll('.xp-card-wrap');
        if (cards.length >= 4) {
            initialShuffleTriggered = true;
            refreshAndShuffleVideoList(false);
        }
    }

    function boot() {
        if (!document.body) { setTimeout(boot, 50); return; }
        injectNoReferrerMeta();
        scanSiteStorageForStreams();
        createFloatingPanel();
        cleanAdsOnPage();
        enhanceCardsOnPage();
        setupInfiniteScroll();
        maybeTriggerInitialShuffle();

        setInterval(() => {
            if (feedOpen || document.hidden) return;
            cleanAdsOnPage();
            enhanceCardsOnPage();
            setupInfiniteScroll();
            pumpProbeQueue();
        }, 1600);

        document.addEventListener('touchstart', () => {
            lastTouchTs = Date.now();
        }, { passive: true, capture: true });

        document.addEventListener('click', (e) => {
            if (feedOpen) return;
            if (!e.target.closest('.xp-card-wrap')) {
                closeAllInlinePreviews();
            }
        });

        let scrollThrottle = null;
        const onScroll = () => {
            emptyFilterPageStreak = 0;
            if (scrollThrottle) return;
            scrollThrottle = setTimeout(() => {
                scrollThrottle = null;
                if (!feedOpen) {
                    enhanceCardsOnPage();
                    pumpProbeQueue();
                    checkBottomAndLoad();
                }
            }, 220);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('touchmove', onScroll, { passive: true });

        let mutTimer = null;
        const obs = new MutationObserver(() => {
            if (feedOpen || mutTimer) return;
            mutTimer = setTimeout(() => {
                mutTimer = null;
                cleanAdsOnPage();
                enhanceCardsOnPage();
                setupInfiniteScroll();
                maybeTriggerInitialShuffle();
            }, 350);
        });
        obs.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
})();