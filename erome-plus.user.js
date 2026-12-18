// ==UserScript==
// @name         Erome 全能增強：去廣告 / 黑名單 / 點選隱藏 / 作者追片 / 完整備份 / 雲端同步 / 抖音模式
// @namespace    https://www.erome.com/
// @version      5.2.23
// @description  去廣告、視覺化點選隱藏、作者與關鍵字黑名單、隱藏 Suggested users、略過 18+、豎屏過濾、列表指定開刷、網站底部無限滾動、點擊 @作者名 快速追片、收藏分類搜尋與批次整理、GitHub/Google OAuth 一鍵授權長期雲端同步與抖音滑動播放器
// @author       MingTW0729
// @match        https://www.erome.com/*
// @match        https://*.erome.com/*
// @match        https://*.workers.dev/callback/*
// @run-at       document-start
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        unsafeWindow
// @connect      workers.dev
// @connect      api.github.com
// @connect      gist.githubusercontent.com
// @connect      www.googleapis.com
// @connect      cdn.jsdelivr.net
// @connect      huggingface.co
// @connect      *
// @downloadURL  https://moyuuu0729.github.io/erome-plus.user.js
// @updateURL    https://moyuuu0729.github.io/erome-plus.user.js
// ==/UserScript==

(function () {
    'use strict';

    // ==================== 0. Cloudflare Worker OAuth 回呼橋接（獨立執行，確保手機跨分頁也能回傳） ====================
    const CLOUD_OAUTH_CALLBACK_KEY = 'ef_cloud_oauth_callback_v2';
    const IS_EROME_HOST = /(?:^|\.)erome\.com$/i.test(location.hostname);

    if (!IS_EROME_HOST) {
        const isCallbackPath = /^\/callback\/(github|google)\/?$/i.test(location.pathname);
        if (!isCallbackPath) return;

        const bridgePayload = () => {
            const el = document.getElementById('ef-oauth-payload');
            if (!el || el.getAttribute('data-app') !== 'erome-plus') return;
            try {
                const payload = JSON.parse(el.textContent || '{}');
                if (payload && payload.type === 'ef_cloud_oauth_callback') {
                    GM_setValue(CLOUD_OAUTH_CALLBACK_KEY, payload);
                    if (window.opener && !window.opener.closed) {
                        window.opener.postMessage(payload, '*');
                    }
                    if (payload.ok) {
                        setTimeout(() => {
                            try { window.close(); } catch (_) {}
                        }, 650);
                    }
                }
            } catch (_) {}
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', bridgePayload, { once: true });
        } else {
            bridgePayload();
        }
        return;
    }

    // ==================== 可調整參數 ====================
    // 判定為「豎屏」的高寬比門檻（高 / 寬 > 1.02 即視為直向；若只想看 9:16 可改 1.3）
    const PORTRAIT_RATIO_THRESHOLD = 1.02;
    const SCAN_CONCURRENCY = 2;
    const SCAN_DELAY_MS = 220;
    const MAX_VIDEOS_PER_ALBUM = 10;
    const CACHE_KEY = 'erome_vertical_filter_cache_v3';
    const SPEED_STEPS = [1.0, 1.25, 1.5, 2.0, 0.75];
    const LONG_PRESS_SPEED = 2.0;
    const DOUBLE_TAP_SEEK_SEC = 5;
    const WEBSITE_BOTTOM_THRESHOLD_PX = 220;
    const MAX_AUTO_EMPTY_PAGES = 3;
    const CLOUD_BACKUP_FILENAME = 'erome-plus-backup.json';
    const CLOUD_AUTO_SYNC_DELAY_MS = 8000;
    const SCRIPT_VERSION = '5.2.23';
    const LAST_SEEN_VERSION_KEY = 'ef_last_seen_version_v1';
    const DURATION_STEPS = [0, 5, 10, 15, 20, 30, 60];
    const DURATION_CACHE_KEY = 'ef_video_duration_cache_v1';
    const THEME_PRESET_COLORS = [
        { name: '櫻花粉', hex: '#eb6395' },
        { name: '電光藍', hex: '#3b82f6' },
        { name: '賽博紫', hex: '#a855f7' },
        { name: '翡翠綠', hex: '#10b981' },
        { name: '琥珀金', hex: '#f59e0b' },
        { name: '烈焰紅', hex: '#ef4444' },
    ];
    const CHANGELOG_SUMMARY = [
        '🗑️ 移除浮動面板內的「續看上次影片」按鈕，保留頁面上方續播提示列',
        '🔘 新增「顯示上方續播提示」開關，可自由決定重載後是否顯示上方續放提示',
        '🔧 修復上方續播提示列點擊後無法開啟播放的問題（改為同步開啟探索模式並支援以影片路徑／相簿比對定位）',
    ];

    // ☁️ 雲端 OAuth 授權後端網址（填入你的 Cloudflare Worker 網址，例如：'https://erome-oauth.你的帳號.workers.dev'）
    const CLOUD_AUTH_BACKEND_URL = 'https://erome-oauth.aaaa79026.workers.dev';

    // 常見成人廣告聯播網與導流網域特徵
    const AD_URL_PATTERN = /(?:exoclick|exosrv|exdynsrv|realsrv|magsrv|tsyndicate|trafficjunky|trafficfactory|trafficstars|juicyads|popads|popcash|propellerads|adsterra|hilltopads|adspyglass|clickadu|adnium|ero-?advertising|plugrush|doubleclick|googlesyndication|chaturbate|stripchat|bongacams|livejasmin|jerkmate|cam4|myfreecams|flirt4free|camsoda|imlive|xlovecam|streamate|brazzers|pornhub|xvideos|adultfriendfinder|flingster|dirtyroulette|t\.irtyc\.|go\.xlirdr\.|creative\.|syndication\.|trk\.|track\.|click\.|ads\.)/i;
    // 驗證碼白名單（避免誤擋 Cloudflare / hCaptcha / reCAPTCHA）
    const CAPTCHA_URL_PATTERN = /(?:challenges\.cloudflare\.com|turnstile|hcaptcha\.com|recaptcha|arkoselabs|gstatic\.com\/recaptcha)/i;

    // ==================== 使用者設定與永久資料 ====================
    const DEFAULT_CONFIG = {
        blockAds: true,
        hideSuggestedUsers: true,
        onlyVertical: true,
        hidePhotos: true,
        autoNextPage: true,
        autoResumeOnLoad: false,
        resumePromptEnabled: true,
        deepScan: true,
        panelCollapsed: false,
        feedAutoNext: false,
        feedCoverMode: false,
        playbackRate: 1.0,
        coverShape: 'portrait',
        coverSize: 0, // 0=網站原樣, 18~50=單張寬度占比（自動排 2~4 欄）
        cleanCardUi: true,
        marqueeSpeed: 1.0,
        hideWatched: false,
        feedSkipWatched: false,
        minVideoDuration: 0,
        aiKeywords: '',
        aiThreshold: 60,
        aiOnlyMatched: false,
        panelTab: 'quick',
        themeStyle: 'dark',
        themeColor: '#eb6395',
    };

    const config = {
        blockAds: GM_getValue('blockAds', DEFAULT_CONFIG.blockAds),
        hideSuggestedUsers: GM_getValue('hideSuggestedUsers', DEFAULT_CONFIG.hideSuggestedUsers),
        onlyVertical: GM_getValue('onlyVertical', DEFAULT_CONFIG.onlyVertical),
        hidePhotos: GM_getValue('hidePhotos', DEFAULT_CONFIG.hidePhotos),
        autoNextPage: GM_getValue('autoNextPage', DEFAULT_CONFIG.autoNextPage),
        autoResumeOnLoad: GM_getValue('autoResumeOnLoad', DEFAULT_CONFIG.autoResumeOnLoad),
        resumePromptEnabled: GM_getValue('resumePromptEnabled', DEFAULT_CONFIG.resumePromptEnabled),
        deepScan: GM_getValue('deepScan', DEFAULT_CONFIG.deepScan),
        panelCollapsed: GM_getValue('panelCollapsed', DEFAULT_CONFIG.panelCollapsed),
        feedAutoNext: GM_getValue('feedAutoNext', DEFAULT_CONFIG.feedAutoNext),
        feedCoverMode: GM_getValue('feedCoverMode', DEFAULT_CONFIG.feedCoverMode),
        playbackRate: Number(GM_getValue('playbackRate', DEFAULT_CONFIG.playbackRate)) || 1.0,
        coverShape: GM_getValue('coverShape', DEFAULT_CONFIG.coverShape),
        coverSize: Number(GM_getValue('coverSize', DEFAULT_CONFIG.coverSize)) || 0,
        cleanCardUi: GM_getValue('cleanCardUi', DEFAULT_CONFIG.cleanCardUi),
        marqueeSpeed: Number(GM_getValue('marqueeSpeed', DEFAULT_CONFIG.marqueeSpeed)) || 1.0,
        hideWatched: GM_getValue('hideWatched', DEFAULT_CONFIG.hideWatched),
        feedSkipWatched: GM_getValue('feedSkipWatched', DEFAULT_CONFIG.feedSkipWatched),
        minVideoDuration: Number(GM_getValue('minVideoDuration', DEFAULT_CONFIG.minVideoDuration)) || 0,
        aiKeywords: String(GM_getValue('aiKeywords', DEFAULT_CONFIG.aiKeywords) || ''),
        aiThreshold: Number(GM_getValue('aiThreshold', DEFAULT_CONFIG.aiThreshold)) || 60,
        aiOnlyMatched: !!GM_getValue('aiOnlyMatched', DEFAULT_CONFIG.aiOnlyMatched),
        panelTab: String(GM_getValue('panelTab', DEFAULT_CONFIG.panelTab) || 'quick'),
        themeStyle: String(GM_getValue('themeStyle', DEFAULT_CONFIG.themeStyle) || 'dark'),
        themeColor: String(GM_getValue('themeColor', DEFAULT_CONFIG.themeColor) || '#eb6395'),
    };

    let isRestoringFromCloud = false;

    function saveConfig() {
        Object.keys(config).forEach((k) => GM_setValue(k, config[k]));
        markLocalDataDirty();
    }

    function loadArrayValue(key) {
        try {
            const val = GM_getValue(key, []);
            return Array.isArray(val) ? val : [];
        } catch (_) {
            return [];
        }
    }

    // 1) 收藏清單與自訂類別
    const FAV_CAT_ALL = '__ALL__';
    const FAV_CAT_UNCATEGORIZED = '__UNCATEGORIZED__';

    let favCategories = Array.from(
        new Set(loadArrayValue('ef_fav_categories').map((s) => String(s || '').trim()).filter(Boolean))
    );
    let favorites = loadArrayValue('ef_favorites').map((f) => ({
        ...f,
        category: typeof f?.category === 'string' ? f.category.trim() : '',
    }));
    favorites.forEach((f) => {
        if (f.category && !favCategories.includes(f.category)) {
            favCategories.push(f.category);
        }
    });
    const favSrcSet = new Set(favorites.map((f) => f.src));
    let lastUsedFavCategory = String(GM_getValue('ef_last_fav_category', '') || '').trim();
    if (lastUsedFavCategory && !favCategories.includes(lastUsedFavCategory)) {
        lastUsedFavCategory = '';
    }
    let activeFavCategory = FAV_CAT_ALL; // 抖音模式「收藏」分頁目前篩選的類別
    let modalFavCategory = FAV_CAT_ALL;  // 收藏管理視窗目前篩選的類別

    function saveFavCategories() {
        GM_setValue('ef_fav_categories', favCategories);
        markLocalDataDirty();
    }
    function saveFavorites() {
        GM_setValue('ef_favorites', favorites);
        markLocalDataDirty();
    }
    function setLastUsedFavCategory(catName) {
        const clean = String(catName || '').trim();
        lastUsedFavCategory = clean && favCategories.includes(clean) ? clean : '';
        GM_setValue('ef_last_fav_category', lastUsedFavCategory);
    }
    function isFavorited(src) {
        return favSrcSet.has(src);
    }
    function getFavoriteItem(src) {
        return favorites.find((f) => f.src === src) || null;
    }
    function getFilteredFavorites(cat = activeFavCategory, searchQuery = '') {
        let list;
        if (cat === FAV_CAT_ALL) list = favorites;
        else if (cat === FAV_CAT_UNCATEGORIZED) list = favorites.filter((f) => !f.category);
        else list = favorites.filter((f) => f.category === cat);

        const q = String(searchQuery || '').trim().toLowerCase();
        if (!q) return list;
        return list.filter((f) => {
            const title = String(f.title || '').toLowerCase();
            const author = String(f.author || '').toLowerCase();
            const category = String(f.category || '').toLowerCase();
            return title.includes(q) || author.includes(q) || category.includes(q);
        });
    }
    function getFavCategoryCount(cat) {
        return getFilteredFavorites(cat).length;
    }
    function getFavCategoryDisplayName(cat) {
        if (cat === FAV_CAT_ALL) return '全部';
        if (!cat || cat === FAV_CAT_UNCATEGORIZED) return '未分類';
        return cat;
    }

    // 2) 黑名單（封鎖作者與標題關鍵字）
    let blockedAuthors = loadArrayValue('ef_blocked_authors').map((s) => String(s).trim()).filter(Boolean);
    let blockedKeywords = loadArrayValue('ef_blocked_keywords').map((s) => String(s).trim()).filter(Boolean);
    let blockedAuthorLowerSet = new Set(blockedAuthors.map((s) => s.toLowerCase()));
    let blockedKeywordLowerList = blockedKeywords.map((s) => s.toLowerCase());

    function saveBlocklists() {
        blockedAuthorLowerSet = new Set(blockedAuthors.map((s) => s.toLowerCase()));
        blockedKeywordLowerList = blockedKeywords.map((s) => s.toLowerCase());
        GM_setValue('ef_blocked_authors', blockedAuthors);
        GM_setValue('ef_blocked_keywords', blockedKeywords);
        markLocalDataDirty();
    }

    function isBlockedContent(author, title) {
        const a = String(author || '').replace(/^@+/, '').trim().toLowerCase();
        if (a && blockedAuthorLowerSet.has(a)) {
            return { type: 'author', matched: a };
        }
        const t = String(title || '').trim().toLowerCase();
        if (t && blockedKeywordLowerList.length > 0) {
            for (const kw of blockedKeywordLowerList) {
                if (kw && t.includes(kw)) {
                    return { type: 'keyword', matched: kw };
                }
            }
        }
        return null;
    }

    // 3) 視覺化點選隱藏的 CSS 規則
    let customHiddenSelectors = loadArrayValue('ef_custom_hidden_selectors').map((s) => String(s).trim()).filter(Boolean);

    function saveCustomHiddenSelectors() {
        GM_setValue('ef_custom_hidden_selectors', customHiddenSelectors);
        applyCustomHiddenStyles();
        markLocalDataDirty();
    }

    function applyCustomHiddenStyles() {
        const styleId = 'ef-custom-hide-style';
        let styleEl = document.getElementById(styleId);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = styleId;
            (document.head || document.documentElement).appendChild(styleEl);
        }
        const rules = [];
        for (const sel of customHiddenSelectors) {
            if (!sel) continue;
            try {
                document.createDocumentFragment().querySelector(sel);
                rules.push(`${sel} { display: none !important; visibility: hidden !important; pointer-events: none !important; }`);
            } catch (_) {}
        }
        styleEl.textContent = rules.join('\n');
    }
    applyCustomHiddenStyles();

    // 3.5) 「已看過」相簿與影片追蹤（支援列表標記／過濾與抖音模式略過）
    const WATCHED_ALBUMS_KEY = 'ef_watched_albums_v1';
    const WATCHED_VIDEOS_KEY = 'ef_watched_videos_v1';
    let watchedAlbums = loadArrayValue(WATCHED_ALBUMS_KEY).map((s) => String(s || '').trim()).filter(Boolean).slice(0, 1500);
    let watchedVideos = loadArrayValue(WATCHED_VIDEOS_KEY).map((s) => String(s || '').trim()).filter(Boolean).slice(0, 2000);
    let watchedAlbumSet = new Set(watchedAlbums);
    let watchedVideoSet = new Set(watchedVideos);

    function normalizeAlbumKey(albumUrl) {
        if (!albumUrl) return '';
        try {
            return new URL(albumUrl, window.location.origin).pathname.replace(/\/+$/, '');
        } catch (_) {
            return String(albumUrl).trim();
        }
    }

    function isAlbumWatched(albumUrl) {
        const key = normalizeAlbumKey(albumUrl);
        return !!(key && watchedAlbumSet.has(key));
    }

    function isVideoWatched(src, albumUrl = '') {
        if (src && watchedVideoSet.has(src)) return true;
        if (albumUrl && isAlbumWatched(albumUrl)) return true;
        return false;
    }

    function saveWatchedData() {
        GM_setValue(WATCHED_ALBUMS_KEY, watchedAlbums.slice(0, 1500));
        GM_setValue(WATCHED_VIDEOS_KEY, watchedVideos.slice(0, 2000));
        markLocalDataDirty();
    }

    function applyCardWatchedState(card) {
        if (!card || !card.dataset) return;
        const watched = isAlbumWatched(card.dataset.efAlbumUrl);
        card.dataset.efWatched = watched ? '1' : '';
        card.classList.toggle('ef-watched-card', watched);
        const container = card.querySelector('.album-thumbnail-container') || card;
        let badge = container.querySelector('.ef-watched-badge');
        if (watched) {
            if (!badge) {
                if (window.getComputedStyle(container).position === 'static') {
                    container.style.position = 'relative';
                }
                badge = document.createElement('div');
                badge.className = 'ef-watched-badge';
                badge.textContent = '✓ 已看';
                container.appendChild(badge);
            }
        } else if (badge) {
            badge.remove();
        }
    }

    function markAsWatched(albumUrl, videoSrc = '') {
        let changed = false;
        const albumKey = normalizeAlbumKey(albumUrl);
        if (albumKey && !watchedAlbumSet.has(albumKey)) {
            watchedAlbumSet.add(albumKey);
            watchedAlbums.unshift(albumKey);
            if (watchedAlbums.length > 1500) {
                const dropped = watchedAlbums.pop();
                watchedAlbumSet.delete(dropped);
            }
            changed = true;
        }
        const cleanSrc = String(videoSrc || '').trim();
        if (cleanSrc && !watchedVideoSet.has(cleanSrc)) {
            watchedVideoSet.add(cleanSrc);
            watchedVideos.unshift(cleanSrc);
            if (watchedVideos.length > 2000) {
                const dropped = watchedVideos.pop();
                watchedVideoSet.delete(dropped);
            }
            changed = true;
        }
        if (changed) {
            saveWatchedData();
            if (albumKey) {
                document.querySelectorAll('.album[data-ef-album-url], div[id^="album-"][data-ef-album-url]').forEach((c) => {
                    if (normalizeAlbumKey(c.dataset.efAlbumUrl) === albumKey) {
                        applyCardWatchedState(c);
                        applyElementVisibility(c);
                    }
                });
            }
        }
    }

    function clearWatchedRecords() {
        watchedAlbums = [];
        watchedVideos = [];
        watchedAlbumSet = new Set();
        watchedVideoSet = new Set();
        saveWatchedData();
        document.querySelectorAll('[data-ef-processed]').forEach((c) => {
            applyCardWatchedState(c);
            applyElementVisibility(c);
        });
        syncBlocklistEffects();
        showToast('🧹 已清除所有「已看過」標記');
    }

    // 3.6) 影片時長快取與過短片段判斷
    const videoDurationCache = (() => {
        try {
            const raw = JSON.parse(sessionStorage.getItem(DURATION_CACHE_KEY) || '{}');
            return raw && typeof raw === 'object' ? raw : {};
        } catch (_) {
            return {};
        }
    })();

    function saveVideoDuration(src, durationSec) {
        if (!src || !Number.isFinite(durationSec) || durationSec <= 0) return;
        const rounded = Math.round(durationSec * 10) / 10;
        if (videoDurationCache[src] === rounded) return;
        videoDurationCache[src] = rounded;
        try {
            const keys = Object.keys(videoDurationCache);
            if (keys.length > 600) delete videoDurationCache[keys[0]];
            sessionStorage.setItem(DURATION_CACHE_KEY, JSON.stringify(videoDurationCache));
        } catch (_) {}
    }

    function isVideoTooShort(src) {
        const minSec = Number(config.minVideoDuration) || 0;
        if (minSec <= 0 || !src) return false;
        const dur = Number(videoDurationCache[src]);
        return Number.isFinite(dur) && dur > 0 && dur < minSec;
    }

    function formatMinDurationLabel(sec) {
        const n = Number(sec) || 0;
        return n > 0 ? `⏱️ ≥${n}s` : '⏱️ 不限';
    }

    // 3.7) 追蹤作者列表（支援一鍵追片、檢查新相簿與雲端同步）
    const FOLLOWED_AUTHORS_KEY = 'ef_followed_authors_v1';
    let followedAuthors = loadArrayValue(FOLLOWED_AUTHORS_KEY)
        .filter((a) => a && typeof a.name === 'string' && a.name.trim())
        .map((a) => ({
            name: a.name.replace(/^@+/, '').trim(),
            url: a.url || '',
            addedAt: Number(a.addedAt) || Date.now(),
            lastAlbumId: String(a.lastAlbumId || ''),
            lastCheckedAt: Number(a.lastCheckedAt) || 0,
            hasNew: !!a.hasNew,
        }));
    let followedAuthorLowerSet = new Set(followedAuthors.map((a) => a.name.toLowerCase()));

    function saveFollowedAuthors() {
        followedAuthorLowerSet = new Set(followedAuthors.map((a) => a.name.toLowerCase()));
        GM_setValue(FOLLOWED_AUTHORS_KEY, followedAuthors.slice(0, 300));
        markLocalDataDirty();
    }

    function isAuthorFollowed(authorName) {
        const clean = String(authorName || '').replace(/^@+/, '').trim().toLowerCase();
        return !!(clean && followedAuthorLowerSet.has(clean));
    }

    function syncFollowButtons() {
        document.querySelectorAll('.ef-slide-follow-btn[data-author]').forEach((btn) => {
            const followed = isAuthorFollowed(btn.dataset.author);
            btn.classList.toggle('is-followed', followed);
            btn.textContent = followed ? '★ 已追蹤' : '＋ 追蹤';
        });
        const barBtn = document.getElementById('ef-author-follow-btn');
        if (barBtn && currentBingeAuthor) {
            const followed = isAuthorFollowed(currentBingeAuthor);
            barBtn.classList.toggle('active', followed);
            barBtn.textContent = followed ? '★ 已追蹤' : '⭐ 追蹤';
        }
    }

    function toggleFollowAuthor(authorName, authorUrl = '') {
        const clean = String(authorName || '').replace(/^@+/, '').trim();
        if (!clean) {
            showToast('此影片沒有標記作者名稱');
            return false;
        }
        const lower = clean.toLowerCase();
        if (followedAuthorLowerSet.has(lower)) {
            followedAuthors = followedAuthors.filter((a) => a.name.toLowerCase() !== lower);
            saveFollowedAuthors();
            syncFollowButtons();
            updateStats();
            if (document.getElementById('ef-follow-modal')?.classList.contains('open')) {
                renderFollowModal();
            }
            showToast(`已取消追蹤 @${clean}`);
            return false;
        }
        followedAuthors.unshift({
            name: clean,
            url: authorUrl || buildAuthorProfileUrl(clean),
            addedAt: Date.now(),
            lastAlbumId: '',
            lastCheckedAt: 0,
            hasNew: false,
        });
        saveFollowedAuthors();
        syncFollowButtons();
        updateStats();
        if (document.getElementById('ef-follow-modal')?.classList.contains('open')) {
            renderFollowModal();
        }
        showToast(`⭐ 已追蹤作者 @${clean}`);
        return true;
    }

    // 4) 雲端同步設定（Cloudflare Worker 後端一鍵 OAuth：GitHub Gist + Google Drive appDataFolder）
    const CLOUD_STORAGE_KEY = 'ef_cloud_sync_v1';
    const DEFAULT_CLOUD_CONFIG = {
        activeProvider: 'github', // 'github' | 'google'
        autoSync: false,
        overwriteProtection: true,
        githubToken: '',
        githubUser: '',
        githubGistId: '',
        googleAccessToken: '',
        googleRefreshToken: '',
        googleTokenExpiresAt: 0,
        googleEmail: '',
        googleFileId: '',
        googleDriveSpace: 'appDataFolder',
        localUpdatedAt: 0,
        lastSyncAt: 0,
        lastSyncProvider: '',
        lastSyncNote: '',
    };

    const cloudConfig = (() => {
        try {
            const raw = GM_getValue(CLOUD_STORAGE_KEY, {});
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                const merged = { ...DEFAULT_CLOUD_CONFIG, ...raw };
                if (raw.googleDriveSpace !== 'appDataFolder') {
                    const hadOldGoogleState = !!(merged.googleAccessToken || merged.googleRefreshToken || merged.googleFileId);
                    merged.googleAccessToken = '';
                    merged.googleRefreshToken = '';
                    merged.googleTokenExpiresAt = 0;
                    merged.googleFileId = '';
                    merged.googleDriveSpace = 'appDataFolder';
                    if (hadOldGoogleState) {
                        try { GM_setValue(CLOUD_STORAGE_KEY, merged); } catch (_) {}
                    }
                }
                return merged;
            }
        } catch (_) {}
        return { ...DEFAULT_CLOUD_CONFIG };
    })();

    function saveCloudConfig() {
        GM_setValue(CLOUD_STORAGE_KEY, cloudConfig);
    }

    function getCloudBackendBaseUrl() {
        return String(CLOUD_AUTH_BACKEND_URL || '').trim().replace(/\/+$/, '');
    }

    let cloudAutoSyncTimer = null;
    function markLocalDataDirty() {
        if (isRestoringFromCloud) return;
        cloudConfig.localUpdatedAt = Date.now();
        saveCloudConfig();
        scheduleCloudAutoSync();
    }

    function scheduleCloudAutoSync() {
        if (isRestoringFromCloud || !cloudConfig.autoSync) return;
        if (!hasCloudCredentials(cloudConfig.activeProvider)) return;
        clearTimeout(cloudAutoSyncTimer);
        cloudAutoSyncTimer = setTimeout(() => {
            cloudAutoSyncTimer = null;
            if (!isRestoringFromCloud && cloudConfig.autoSync && hasCloudCredentials(cloudConfig.activeProvider)) {
                cloudUpload(cloudConfig.activeProvider, { isAuto: true, force: false });
            }
        }, CLOUD_AUTO_SYNC_DELAY_MS);
    }

    // ==================== 1. 狀態同步與基礎判斷 ====================
    let adsBlockedCount = 0;

    function getCoverLayoutMetrics(sizeVal) {
        const s = Number(sizeVal);
        if (!Number.isFinite(s) || s < 18 || s > 50) {
            return { active: false, size: 0, cols: 0, gap: 10, totalGap: 10 };
        }
        const size = Math.round(s);
        // 依單張寬度占比自動計算能塞下幾欄（最少 2 欄、最多 4 欄）
        const cols = Math.min(4, Math.max(2, Math.floor(100 / size)));
        const gap = cols === 4 ? 6 : (cols === 3 ? 8 : 10);
        return { active: true, size, cols, gap, totalGap: (cols - 1) * gap };
    }

    function syncRootFeatureClasses() {
        if (!document.documentElement) return;
        const root = document.documentElement;
        const m = getCoverLayoutMetrics(config.coverSize);

        root.classList.toggle('ef-adblock-on', !!config.blockAds);
        root.classList.toggle('ef-hide-suggested', !!config.hideSuggestedUsers);
        root.classList.toggle('ef-clean-card', !!config.cleanCardUi);
        root.classList.toggle('ef-cover-portrait', config.coverShape === 'portrait');
        root.classList.toggle('ef-cover-tall', config.coverShape === 'tall');
        root.classList.toggle('ef-cover-landscape', config.coverShape === 'landscape');
        root.classList.toggle('ef-grid-custom', m.active);
        root.classList.toggle('ef-grid-compact', m.active && m.cols >= 3);
        root.classList.toggle('ef-grid-cols-4', m.active && m.cols === 4);

        if (m.active) {
            root.style.setProperty('--ef-grid-cols', String(m.cols));
            root.style.setProperty('--ef-grid-gap', `${m.gap}px`);
            root.style.setProperty('--ef-total-gap', `${m.totalGap}px`);
            root.style.setProperty('--ef-card-pct', String(m.size / 100));
        } else {
            root.style.removeProperty('--ef-grid-cols');
            root.style.removeProperty('--ef-grid-gap');
            root.style.removeProperty('--ef-total-gap');
            root.style.removeProperty('--ef-card-pct');
        }

        const accent = /^#[0-9a-f]{6}$/i.test(config.themeColor) ? config.themeColor : '#eb6395';
        root.style.setProperty('--ef-accent', accent);
        root.style.setProperty('--ef-accent-soft', `${accent}40`);
        root.style.setProperty('--ef-accent-glow', `${accent}59`);

        const styleMap = {
            dark: {
                panelBg: 'rgba(20, 20, 26, 0.94)',
                panelBorder: 'rgba(255, 255, 255, 0.14)',
                modalBg: '#16161d',
                headerBg: 'rgba(255, 255, 255, 0.06)',
            },
            glass: {
                panelBg: 'rgba(18, 20, 28, 0.68)',
                panelBorder: 'rgba(255, 255, 255, 0.24)',
                modalBg: 'rgba(20, 22, 32, 0.86)',
                headerBg: 'rgba(255, 255, 255, 0.1)',
            },
            oled: {
                panelBg: 'rgba(0, 0, 0, 0.96)',
                panelBorder: 'rgba(255, 255, 255, 0.18)',
                modalBg: '#060608',
                headerBg: 'rgba(255, 255, 255, 0.05)',
            },
            midnight: {
                panelBg: 'rgba(15, 23, 42, 0.94)',
                panelBorder: 'rgba(148, 163, 184, 0.26)',
                modalBg: '#0f172a',
                headerBg: 'rgba(148, 163, 184, 0.12)',
            },
        };
        const st = styleMap[config.themeStyle] || styleMap.dark;
        root.style.setProperty('--ef-panel-bg', st.panelBg);
        root.style.setProperty('--ef-panel-border', st.panelBorder);
        root.style.setProperty('--ef-modal-bg', st.modalBg);
        root.style.setProperty('--ef-header-bg', st.headerBg);
    }

    syncRootFeatureClasses();

    function isOurUiElement(el) {
        if (!el || el.nodeType !== 1) return false;
        return !!el.closest(
            '#ef-panel, #ef-feed-overlay, #ef-fav-modal, #ef-history-modal, #ef-follow-modal, #ef-ai-modal, #ef-cloud-modal, #ef-cat-picker-modal, #ef-fav-cat-bar, #ef-blacklist-modal, #ef-hidden-rules-modal, #ef-picker-bar, #ef-picker-highlight, #ef-toast, #ef-infinite-sentinel, .ef-page-divider, .ef-card-play-btn, .ef-watched-badge, .ef-ai-badge, #ef-resume-bar, #ef-changelog-toast, .ef-preview-wrap, .ef-preview-video'
        );
    }

    function isSameOriginUrl(urlStr) {
        if (!urlStr) return true;
        const s = String(urlStr).trim();
        if (!s || s.startsWith('#') || /^javascript:/i.test(s) || /^blob:/i.test(s)) return true;
        try {
            const u = new URL(s, window.location.href);
            return u.origin === window.location.origin || u.hostname === 'erome.com' || u.hostname.endsWith('.erome.com');
        } catch (_) {
            return false;
        }
    }

    function isAdUrl(urlStr) {
        if (!urlStr) return false;
        const s = String(urlStr).trim();
        if (!s || s.startsWith('#') || /^javascript:/i.test(s) || /^blob:/i.test(s) || CAPTCHA_URL_PATTERN.test(s)) return false;
        return AD_URL_PATTERN.test(s);
    }

    function isValidAlbumCard(el) {
        if (!el || el.nodeType !== 1) return false;
        if (!(el.classList.contains('album') || /^album-/i.test(el.id))) return false;
        const link = el.querySelector('a.album-link, a[href*="/a/"]');
        if (!link) return false;
        const href = link.getAttribute('href') || link.href || '';
        if (!isSameOriginUrl(href)) return false;
        try {
            return /\/a\//.test(new URL(href, window.location.href).pathname);
        } catch (_) {
            return false;
        }
    }

    function isSafeProtectedContainer(el) {
        if (!el || el.nodeType !== 1) return true;
        if (el === document.body || el === document.documentElement) return true;
        if (isOurUiElement(el)) return true;
        if (el.dataset.efSuggested === '1' || el.closest('[data-ef-suggested="1"]')) return true;
        if (el.id === 'albums' || el.id === 'page' || el.id === 'content' || el.id === 'disclaimer') return true;
        const tag = el.tagName;
        if (tag === 'HEADER' || tag === 'NAV' || tag === 'FOOTER' || tag === 'MAIN') return true;
        if (el.closest('header, nav, .navbar, footer, .footer')) return true;
        return false;
    }

    // ==================== 2. Suggested users 偵測與開關 ====================
    function markSuggestedElement(el) {
        if (!el || el.nodeType !== 1 || isOurUiElement(el)) return;
        if (el === document.body || el === document.documentElement) return;
        if (el.querySelector('#albums, .media-group, a[href*="/a/"], nav, .navbar')) return;
        el.dataset.efSuggested = '1';
        el.classList.toggle('ef-suggested-hidden', !!config.hideSuggestedUsers);
    }

    function processSuggestedUsers() {
        syncRootFeatureClasses();
        if (!document.body) return;

        document.querySelectorAll('#suggested-users, .suggested-users, .suggested_users, [data-section="suggested-users"]').forEach((el) => {
            markSuggestedElement(el);
        });

        const headingNodes = document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, span, div, strong, b, label');
        headingNodes.forEach((node) => {
            if (isOurUiElement(node) || node.dataset.efSuggested === '1') return;
            if (node.children.length > 2) return;
            const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
            if (!/^suggested\s+users\b/i.test(text) || text.length > 40) return;

            let dedicatedWrapper = null;
            let cur = node.parentElement;
            let depth = 0;
            while (cur && cur !== document.body && cur !== document.documentElement && depth < 4) {
                if (
                    isOurUiElement(cur) ||
                    cur.id === 'albums' ||
                    cur.id === 'page' ||
                    cur.tagName === 'MAIN' ||
                    cur.tagName === 'HEADER' ||
                    cur.tagName === 'NAV' ||
                    cur.tagName === 'FOOTER' ||
                    cur.querySelector('#albums, .album, a[href*="/a/"], .media-group, video, nav, .navbar')
                ) {
                    break;
                }
                if (cur.querySelector('a[href], img')) {
                    dedicatedWrapper = cur;
                }
                cur = cur.parentElement;
                depth++;
            }

            if (dedicatedWrapper) {
                markSuggestedElement(dedicatedWrapper);
                return;
            }

            let titleBlock = node;
            if (
                node.parentElement &&
                node.parentElement !== document.body &&
                !node.parentElement.querySelector('#albums, .album, a[href*="/a/"], .media-group') &&
                (node.parentElement.textContent || '').replace(/\s+/g, ' ').trim().length <= 60
            ) {
                titleBlock = node.parentElement;
            }
            markSuggestedElement(titleBlock);

            const nextEl = titleBlock.nextElementSibling;
            if (
                nextEl &&
                !isOurUiElement(nextEl) &&
                nextEl.id !== 'albums' &&
                !nextEl.querySelector('#albums, .album, a[href*="/a/"], .media-group, nav, .navbar')
            ) {
                markSuggestedElement(nextEl);
            }
        });

        document.querySelectorAll('[data-ef-suggested="1"]').forEach((el) => {
            el.classList.toggle('ef-suggested-hidden', !!config.hideSuggestedUsers);
        });
    }

    // ==================== 3. 強化去廣告模組 ====================
    function markAsBlockedAd(el) {
        if (!el || el.nodeType !== 1 || isSafeProtectedContainer(el)) return;
        if (el.querySelector('#albums, .media-group, a[href*="/a/"], [data-ef-suggested="1"]')) return;

        el.querySelectorAll('video').forEach((v) => {
            try { v.pause(); } catch (_) {}
        });

        if (el.dataset.efAdBlocked === '1') {
            el.classList.toggle('ef-ad-hidden', !!config.blockAds);
            return;
        }
        el.dataset.efAdBlocked = '1';
        adsBlockedCount++;
        if (config.blockAds) {
            el.classList.add('ef-ad-hidden');
        }
    }

    function hasLegitimateInternalLink(container) {
        const links = container.querySelectorAll('a[href]');
        for (const a of links) {
            const href = a.getAttribute('href') || a.href || '';
            if (!isSameOriginUrl(href) || isAdUrl(href)) continue;
            try {
                const path = new URL(href, window.location.href).pathname;
                if (/^\/(out|go|click|redirect|banner|promo|ad|ads|sponsor)\b/i.test(path)) continue;
                return true;
            } catch (_) {}
        }
        return false;
    }

    function findAdWrapper(el) {
        let target = el;
        let parent = el.parentElement;
        let depth = 0;
        while (parent && depth < 4) {
            if (
                isSafeProtectedContainer(parent) ||
                parent.querySelector('#albums, .media-group, a[href*="/a/"], nav, .navbar, footer, .pagination, [data-ef-suggested="1"]') ||
                hasLegitimateInternalLink(parent)
            ) {
                break;
            }
            target = parent;
            parent = parent.parentElement;
            depth++;
        }
        return target;
    }

    function hasVisualMediaInside(link) {
        if (link.querySelector('img, video, picture, canvas, iframe, object, embed')) return true;
        const svg = link.querySelector('svg');
        if (svg) {
            const r = svg.getBoundingClientRect();
            if (r.width >= 36 || r.height >= 36) return true;
        }
        try {
            const bg = window.getComputedStyle(link).backgroundImage;
            if (bg && bg !== 'none' && /url\(/i.test(bg)) return true;
            const childWithBg = link.querySelector('div, span, figure');
            if (childWithBg) {
                const cbg = window.getComputedStyle(childWithBg).backgroundImage;
                if (cbg && cbg !== 'none' && /url\(/i.test(cbg)) return true;
            }
        } catch (_) {}
        return false;
    }

    let origNativeWindowOpen = null;
    let origNativeWindowObj = null;
    let allowOurPopupUntil = 0;

    function closeOAuthWindow(winObj) {
        if (!winObj || !winObj.handle) return;
        try {
            if (typeof winObj.handle.close === 'function' && !winObj.handle.closed) {
                winObj.handle.close();
            }
        } catch (_) {}
    }

    function openOAuthWindow(url, name = 'ef_oauth_popup') {
        allowOurPopupUntil = Date.now() + 5000;
        const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
        const w = 520;
        const h = 680;
        const left = Math.max(0, Math.round((window.screen.width - w) / 2));
        const top = Math.max(0, Math.round((window.screen.height - h) / 2));
        const desktopFeatures = `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`;

        const tryNativeOpen = () => {
            const targetWin = origNativeWindowObj || window;
            const openerFn = origNativeWindowOpen || targetWin.open;
            if (typeof openerFn !== 'function') return null;
            try {
                // 手機開正常新分頁（絕不可傳 'noopener'，依 HTML 規格傳入 'noopener' 必定回傳 null）
                return isMobile
                    ? openerFn.call(targetWin, url, '_blank')
                    : openerFn.call(targetWin, url, name, desktopFeatures);
            } catch (_) {
                try {
                    return isMobile
                        ? window.open(url, '_blank')
                        : window.open(url, name, desktopFeatures);
                } catch (__) {
                    return null;
                }
            }
        };

        const popup = tryNativeOpen();
        if (popup) {
            return { opened: true, handle: popup, via: 'window.open' };
        }

        // 若瀏覽器仍攔截 window.open，改用 Tampermonkey 原生 GM_openInTab（不受彈窗封鎖影響）
        if (typeof GM_openInTab === 'function') {
            try {
                const tab = GM_openInTab(url, { active: true, insert: true, setParent: true });
                return { opened: true, handle: tab || null, via: 'GM_openInTab' };
            } catch (_) {}
        }

        return { opened: false, handle: null, via: 'blocked' };
    }

    function installPopupBlocker() {
        const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

        try {
            const origOpen = pageWin.open;
            if (typeof origOpen === 'function' && !origOpen.__efWrapped) {
                origNativeWindowOpen = origOpen;
                origNativeWindowObj = pageWin;
                const wrappedOpen = function (url) {
                    if (Date.now() <= allowOurPopupUntil) {
                        return origOpen.apply(this, arguments);
                    }
                    if (config.blockAds) {
                        const urlStr = url ? String(url) : '';
                        if (!urlStr || urlStr === 'about:blank' || isAdUrl(urlStr) || !isSameOriginUrl(urlStr)) {
                            adsBlockedCount++;
                            updateStats();
                            return null;
                        }
                    }
                    return origOpen.apply(this, arguments);
                };
                wrappedOpen.__efWrapped = true;
                Object.defineProperty(pageWin, 'open', {
                    value: wrappedOpen,
                    writable: true,
                    configurable: true,
                });
            }
        } catch (_) {}

        try {
            const AnchorProto = pageWin.HTMLAnchorElement && pageWin.HTMLAnchorElement.prototype;
            if (AnchorProto && typeof AnchorProto.click === 'function' && !AnchorProto.click.__efWrapped) {
                const origClick = AnchorProto.click;
                const wrappedClick = function () {
                    const href = this.getAttribute('href') || this.href || '';
                    if (this.dataset?.efAllowClick === '1' || this.hasAttribute('download') || href.startsWith('blob:')) {
                        return origClick.apply(this, arguments);
                    }
                    if (config.blockAds) {
                        const isOffDomExternal = !this.isConnected && href && !isSameOriginUrl(href);
                        if (isOffDomExternal || isAdUrl(href)) {
                            adsBlockedCount++;
                            updateStats();
                            return;
                        }
                    }
                    return origClick.apply(this, arguments);
                };
                wrappedClick.__efWrapped = true;
                AnchorProto.click = wrappedClick;
            }
        } catch (_) {}

        document.addEventListener(
            'click',
            (e) => {
                if (!config.blockAds || pickerActive || isOurUiElement(e.target)) return;
                const link = e.target && e.target.closest ? e.target.closest('a[href]') : null;
                if (!link) return;
                const href = link.getAttribute('href') || link.href || '';
                if (isAdUrl(href) || link.closest('[data-ef-ad-blocked="1"]')) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    adsBlockedCount++;
                    updateStats();
                }
            },
            true
        );
    }
    installPopupBlocker();

    function cleanAds() {
        syncRootFeatureClasses();

        if (!config.blockAds) {
            document.querySelectorAll('[data-ef-ad-blocked="1"]').forEach((el) => {
                el.classList.remove('ef-ad-hidden');
                if (el.dataset.efInlineHide === '1') {
                    el.style.removeProperty('display');
                    el.style.removeProperty('visibility');
                    delete el.dataset.efInlineHide;
                }
            });
            return;
        }
        if (!document.body) return;

        processSuggestedUsers();

        // 專門移除全站與頂部導覽列內的廣告連結（LIVE SEX / AI GF NUDES / AI CUM SLUT / AI JERK OFF / /o/*）
        const navAdTextRe = /(?:live\s*sex|ai\s*gf|ai\s*cum|ai\s*jerk|nudes|cum\s*slut|jerk\s*off)/i;
        const hideAdNodeHard = (node) => {
            if (!node || node.nodeType !== 1 || isOurUiElement(node)) return;
            node.dataset.efAdBlocked = '1';
            node.dataset.efInlineHide = '1';
            node.classList.add('ef-ad-hidden');
            node.style.setProperty('display', 'none', 'important');
            node.style.setProperty('visibility', 'hidden', 'important');
        };
        document.querySelectorAll('.navbar .sp, #live_cam, a[href*="/o/"], a.cams, nav a, header a').forEach((el) => {
            if (!el || el.nodeType !== 1 || isOurUiElement(el)) return;
            const target = el.classList.contains('sp') || el.id === 'live_cam'
                ? el
                : (el.closest('.sp') || el);
            // 排除性向選單（Orientation dropdown）與登入選單
            if (target.classList.contains('dropdown') || target.classList.contains('sign-in') || target.querySelector('#menu-orientation, #nav-sign-in')) return;

            const linkEl = target.tagName === 'A' ? target : target.querySelector('a');
            const href = linkEl ? (linkEl.getAttribute('href') || linkEl.href || '') : '';
            const text = (linkEl?.textContent || target.textContent || '').replace(/\s+/g, ' ').trim();

            if (
                target.id === 'live_cam' ||
                (target.classList.contains('sp') && !target.classList.contains('dropdown') && !target.classList.contains('sign-in')) ||
                /\/o\//i.test(href) ||
                linkEl?.classList.contains('cams') ||
                navAdTextRe.test(text)
            ) {
                hideAdNodeHard(target);
                if (linkEl && linkEl !== target) hideAdNodeHard(linkEl);
                const parentLi = target.closest('li');
                if (parentLi && parentLi.closest('nav, header') && !parentLi.querySelector('form, input, #nav-sign-in, #menu-orientation')) {
                    hideAdNodeHard(parentLi);
                }
            }
        });

        // 清除廣告文字／連結被隱藏後殘留的空白背景底塊（往上最多收合 4 層空外框）
        const isEmptyAfterAdHide = (box) => {
            if (!box || box.nodeType !== 1) return false;
            if (box === document.body || box === document.documentElement || isOurUiElement(box)) return false;
            if (['NAV', 'HEADER', 'MAIN', 'FOOTER', 'BODY', 'HTML'].includes(box.tagName)) return false;
            if (['albums', 'page', 'content', 'app-navbar-collapse'].includes(box.id)) return false;
            if (box.classList.contains('navbar')) return false;
            if (box.querySelector('.album, .navbar-logo, #menu-orientation, #nav-sign-in, .navbar-toggle, form, input, .pagination, .media-group')) return false;

            const isNodeHidden = (n) => {
                if (!n || n.nodeType !== 1) return true;
                if (n.dataset.efAdBlocked === '1' || n.classList.contains('ef-ad-hidden') || n.style.display === 'none') return true;
                try {
                    const st = window.getComputedStyle(n);
                    return st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0';
                } catch (_) {
                    return false;
                }
            };

            const walkHasVisible = (node) => {
                for (const ch of node.childNodes) {
                    if (ch.nodeType === 3) {
                        if ((ch.nodeValue || '').trim().length > 0) return true;
                    } else if (ch.nodeType === 1) {
                        if (isNodeHidden(ch)) continue;
                        if (['IMG', 'VIDEO', 'SVG', 'CANVAS', 'INPUT', 'BUTTON'].includes(ch.tagName)) return true;
                        if (walkHasVisible(ch)) return true;
                    }
                }
                return false;
            };
            return !walkHasVisible(box);
        };

        const collapseEmptyAdWrappers = () => {
            document.querySelectorAll('[data-ef-ad-blocked="1"], a[href*="/o/"], a.cams, #live_cam').forEach((adEl) => {
                let p = adEl.parentElement;
                let depth = 0;
                while (p && depth < 4) {
                    if (!isEmptyAfterAdHide(p)) break;
                    hideAdNodeHard(p);
                    p = p.parentElement;
                    depth++;
                }
            });

            // 徹底移除 <nav class="navbar"> 上方的任何廣告殘留底塊，並依導覽列實際高度收緊與 Explore 之間的距離
            const mainNav = document.querySelector('nav.navbar, .navbar');
            if (mainNav) {
                mainNav.style.setProperty('top', '0px', 'important');
                mainNav.style.setProperty('margin-top', '0px', 'important');
                mainNav.style.setProperty('margin-bottom', '0px', 'important');
                const navStyle = window.getComputedStyle(mainNav);
                const navH = Math.ceil(mainNav.getBoundingClientRect().height || 0);
                const pageEl = document.getElementById('page') || document.querySelector('#content, main');
                if (navStyle.position === 'fixed' && navH > 0) {
                    document.body.style.setProperty('padding-top', `${navH}px`, 'important');
                    if (pageEl) {
                        pageEl.style.setProperty('margin-top', '0px', 'important');
                        pageEl.style.setProperty('padding-top', '8px', 'important');
                    }
                } else if (navStyle.position !== 'fixed') {
                    document.body.style.setProperty('padding-top', '0px', 'important');
                    if (pageEl) {
                        pageEl.style.setProperty('margin-top', '0px', 'important');
                        pageEl.style.setProperty('padding-top', '8px', 'important');
                    }
                }
                let prev = mainNav.previousElementSibling;
                while (prev) {
                    const prevSibling = prev.previousElementSibling;
                    if (
                        !isOurUiElement(prev) &&
                        !['SCRIPT', 'STYLE', 'LINK', 'META'].includes(prev.tagName) &&
                        !prev.querySelector('.navbar-logo, #albums, .album, .media-group, form[action*="search"]')
                    ) {
                        hideAdNodeHard(prev);
                    }
                    prev = prevSibling;
                }
                // 若 nav 外層被 header/div 包住，也一併檢查該外層之前的兄弟節點
                const navParent = mainNav.parentElement;
                if (navParent && navParent !== document.body && navParent !== document.documentElement) {
                    let pPrev = navParent.previousElementSibling;
                    while (pPrev) {
                        const nextP = pPrev.previousElementSibling;
                        if (
                            !isOurUiElement(pPrev) &&
                            !['SCRIPT', 'STYLE', 'LINK', 'META'].includes(pPrev.tagName) &&
                            !pPrev.querySelector('.navbar-logo, #albums, .album, .media-group, form[action*="search"]')
                        ) {
                            hideAdNodeHard(pPrev);
                        }
                        pPrev = nextP;
                    }
                }
            }
        };
        collapseEmptyAdWrappers();

        // 專門移除網站最頂部整排外部廣告／合作導流連結欄位（保留 Erome 主導覽列）
        const cleanTopAdLinksBar = () => {
            const coreNavPattern = /^\/(?:$|explore|search|login|register|upload|account|profile|a\/)/i;
            const candidates = document.querySelectorAll('body > div, body > section, body > aside, header > div, nav > div, .navbar + div, #top-bar, .top-bar, .promo-bar, .top-links, .partner-links, [class*="top-ad"], [class*="promo"]');
            candidates.forEach((el) => {
                if (!el || el.nodeType !== 1 || isOurUiElement(el)) return;
                if (el.id === 'albums' || el.id === 'page' || el.id === 'content' || el.querySelector('#albums, .album, .media-group, form[action*="search"], input[type="search"], input[name="q"]')) return;
                const rect = el.getBoundingClientRect();
                if (rect.height <= 0 || rect.height > 150 || rect.top > 180) return;

                const links = Array.from(el.querySelectorAll('a[href]'));
                if (links.length === 0) return;

                let externalOrAdCount = 0;
                let coreNavCount = 0;
                for (const a of links) {
                    const href = a.getAttribute('href') || a.href || '';
                    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue;
                    if (!isSameOriginUrl(href) || isAdUrl(href)) {
                        externalOrAdCount++;
                    } else {
                        try {
                            const p = new URL(href, window.location.href).pathname;
                            if (/^\/(out|go|click|redirect|banner|promo|ad|ads|sponsor) /i.test(p)) {
                                externalOrAdCount++;
                            } else if (coreNavPattern.test(p)) {
                                coreNavCount++;
                            }
                        } catch (_) {}
                    }
                }

                // 若該頂部橫條幾乎都是外部／廣告導流連結且不含主站導覽，直接隱藏整個欄位
                if (externalOrAdCount >= 1 && coreNavCount === 0 && externalOrAdCount >= Math.ceil(links.length * 0.5)) {
                    el.dataset.efAdBlocked = '1';
                    el.classList.add('ef-ad-hidden');
                }
            });
        };
        cleanTopAdLinksBar();

        const albumsContainer = getAlbumsContainer();
        if (albumsContainer) {
            Array.from(albumsContainer.children).forEach((child) => {
                if (child.nodeType !== 1 || isSafeProtectedContainer(child)) return;
                if (isValidAlbumCard(child)) return;
                if (child.classList.contains('pagination') || child.querySelector('.pagination')) return;

                const hasContent =
                    child.shadowRoot ||
                    child.querySelector('a, img, iframe, video, ins, canvas, svg') ||
                    (child.textContent || '').trim().length > 0;
                if (hasContent) {
                    markAsBlockedAd(child);
                }
            });
        }

        document.querySelectorAll('iframe').forEach((iframe) => {
            if (isSafeProtectedContainer(iframe)) return;
            const src = iframe.getAttribute('src') || iframe.getAttribute('data-src') || '';
            if (CAPTCHA_URL_PATTERN.test(src)) return;
            if (!src || src === 'about:blank' || isAdUrl(src) || !isSameOriginUrl(src)) {
                markAsBlockedAd(findAdWrapper(iframe));
            }
        });

        const adContainerSelector = [
            'ins',
            '.ad', '.ads', '.advert', '.advertisement',
            '.ad-container', '.ad-wrapper', '.ad-banner', '.ad-box', '.ad-slot', '.ad-unit',
            '.ads-container', '.ads-wrapper', '.ads-banner', '.ads-box',
            '.banner', '.banners', '#banners', '.banner-ad', '.top-ad', '.bottom-ad',
            '.sidebar-ad', '.sticky-ad', '.floating-ad', '.sponsored', '.sponsor-banner',
            '.native-ad', '.promo-banner', '.promo-box', '.exo-native-widget', '.mgbox',
            '[id^="exo"]', '[class*="exoclick"]', '[id*="trafficjunky"]', '[id*="juicyads"]',
            '[data-ad]', '[data-ad-slot]', '[data-zoneid]', '[data-exoclick]',
            '.vjs-ad-playing', '[class*="vast-"]'
        ].join(',');

        document.querySelectorAll(adContainerSelector).forEach((el) => {
            if (isSafeProtectedContainer(el)) return;
            if (el.querySelector('#albums, .media-group, a[href*="/a/"], .pagination, [data-ef-suggested="1"]')) return;
            markAsBlockedAd(findAdWrapper(el));
        });

        document.querySelectorAll('a[href]').forEach((a) => {
            if (isSafeProtectedContainer(a)) return;
            if (a.closest('[data-ef-ad-blocked="1"]')) return;
            if (a.closest('.user-bio, .description, #user_description, .album-description, .comments')) return;

            const href = a.getAttribute('href') || a.href || '';
            const rel = (a.getAttribute('rel') || '').toLowerCase();
            const isExternal = !isSameOriginUrl(href);

            let isRedirectPath = false;
            if (!isExternal) {
                try {
                    const path = new URL(href, window.location.href).pathname;
                    isRedirectPath = /^\/(out|go|click|redirect|banner|promo|ad|ads|sponsor)\b/i.test(path);
                } catch (_) {}
            }

            if (isAdUrl(href) || isRedirectPath || (isExternal && (rel.includes('sponsored') || hasVisualMediaInside(a)))) {
                markAsBlockedAd(findAdWrapper(a));
            }
        });

        document.querySelectorAll('video').forEach((video) => {
            if (isSafeProtectedContainer(video)) return;
            if (video.closest('.media-group, #ef-feed-overlay')) return;
            const parentAlbum = video.closest('.album, div[id^="album-"]');
            if (parentAlbum && isValidAlbumCard(parentAlbum)) return;
            markAsBlockedAd(findAdWrapper(video));
        });

        document.querySelectorAll('.album, div[id^="album-"]').forEach((card) => {
            if (isSafeProtectedContainer(card)) return;
            if (!isValidAlbumCard(card)) {
                markAsBlockedAd(card);
            }
        });

        const vw = window.innerWidth || document.documentElement.clientWidth || 1000;
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;

        Array.from(document.body.children).forEach((el) => {
            if (el.nodeType !== 1 || isSafeProtectedContainer(el)) return;
            const tag = el.tagName;
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') return;
            if (el.querySelector('#albums, .media-group, nav, .navbar, [data-ef-suggested="1"]')) return;

            if (el.shadowRoot) {
                markAsBlockedAd(el);
                return;
            }

            const style = window.getComputedStyle(el);
            if (style.display === 'none') return;

            const isFixedOrAbs = style.position === 'fixed' || style.position === 'absolute';
            if (!isFixedOrAbs) return;

            const rect = el.getBoundingClientRect();
            const zIndex = parseInt(style.zIndex, 10) || 0;

            const isHuge = rect.width >= vw * 0.5 && rect.height >= vh * 0.5;
            const isTransparent =
                parseFloat(style.opacity) === 0 ||
                ((style.backgroundColor === 'rgba(0, 0, 0, 0)' || style.backgroundColor === 'transparent') &&
                    el.textContent.trim() === '' &&
                    !el.querySelector('img, svg, canvas, input'));

            if (isHuge && zIndex >= 100 && isTransparent) {
                markAsBlockedAd(el);
                return;
            }

            if (style.position === 'fixed' && !el.classList.contains('modal')) {
                const hasAdIframe = !!el.querySelector('iframe');
                const links = Array.from(el.querySelectorAll('a[href]'));
                const hasOnlyExternalLinks = links.length > 0 && links.every((l) => !isSameOriginUrl(l.getAttribute('href') || l.href));
                if (hasAdIframe || hasOnlyExternalLinks) {
                    markAsBlockedAd(el);
                }
            }
        });

        collapseEmptyAdWrappers();
    }

    let adCleanTimer = null;
    function scheduleCleanAds() {
        if (adCleanTimer) return;
        adCleanTimer = setTimeout(() => {
            adCleanTimer = null;
            cleanAds();
            updateStats();
        }, 180);
    }

    // ==================== 4. 樣式注入 ====================
    function injectStyle(css) {
        if (typeof GM_addStyle === 'function') {
            GM_addStyle(css);
        } else {
            const style = document.createElement('style');
            style.textContent = css;
            (document.head || document.documentElement).appendChild(style);
        }
    }

    injectStyle(`
        /* 零閃爍隱藏 18+ 驗證畫面 */
        #disclaimer,
        .disclaimer,
        #age-verification,
        .age-gate,
        .age-verification {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            pointer-events: none !important;
        }

        /* 零閃爍隱藏 Suggested users */
        html.ef-hide-suggested .ef-suggested-hidden,
        html.ef-hide-suggested #suggested-users,
        html.ef-hide-suggested .suggested-users,
        html.ef-hide-suggested .suggested_users {
            display: none !important;
        }

        /* 零閃爍隱藏廣告 */
        html.ef-adblock-on #live_cam,
        html.ef-adblock-on a[href*="/o/"],
        html.ef-adblock-on a.cams,
        html.ef-adblock-on .navbar .sp:not(.dropdown):not(.sign-in),
        html.ef-adblock-on .ef-ad-hidden,
        html.ef-adblock-on ins,
        html.ef-adblock-on .ad,
        html.ef-adblock-on .ads,
        html.ef-adblock-on .advert,
        html.ef-adblock-on .advertisement,
        html.ef-adblock-on .ad-container,
        html.ef-adblock-on .ad-wrapper,
        html.ef-adblock-on .ad-banner,
        html.ef-adblock-on .ad-box,
        html.ef-adblock-on .ad-slot,
        html.ef-adblock-on .ads-container,
        html.ef-adblock-on .ads-banner,
        html.ef-adblock-on .banner-ad,
        html.ef-adblock-on .top-ad,
        html.ef-adblock-on .bottom-ad,
        html.ef-adblock-on .sticky-ad,
        html.ef-adblock-on .floating-ad,
        html.ef-adblock-on .native-ad,
        html.ef-adblock-on .exo-native-widget,
        html.ef-adblock-on [id^="exo"],
        html.ef-adblock-on [class*="exoclick"],
        html.ef-adblock-on [data-zoneid],
        html.ef-adblock-on iframe[src*="exoclick"],
        html.ef-adblock-on iframe[src*="exosrv"],
        html.ef-adblock-on iframe[src*="realsrv"],
        html.ef-adblock-on iframe[src*="magsrv"],
        html.ef-adblock-on iframe[src*="tsyndicate"],
        html.ef-adblock-on iframe[src*="trafficjunky"],
        html.ef-adblock-on iframe[src*="juicyads"],
        html.ef-adblock-on iframe[src*="adsterra"],
        html.ef-adblock-on iframe[src*="stripchat"],
        html.ef-adblock-on iframe[src*="chaturbate"],
        html.ef-adblock-on iframe[src*="bongacams"],
        html.ef-adblock-on iframe[src*="livejasmin"],
        html.ef-adblock-on iframe[src*="jerkmate"] {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            pointer-events: none !important;
            height: 0 !important;
            min-height: 0 !important;
            max-height: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: hidden !important;
        }
        /* 移除頂部廣告底塊後，強制讓固定 Logo 導覽列貼齊 top: 0，避免 Explore 內容跑到導覽列上方 */
        html.ef-adblock-on nav.navbar,
        html.ef-adblock-on .navbar-fixed-top,
        html.ef-adblock-on .navbar-static-top {
            top: 0 !important;
            margin-top: 0 !important;
        }

        html, body, footer, .footer, #ef-infinite-sentinel {
            overflow-anchor: none !important;
        }
        html, body {
            overflow: auto !important;
        }
        html.ef-feed-open, body.ef-feed-open {
            overflow: hidden !important;
            overscroll-behavior: none !important;
        }
        .ef-hidden {
            display: none !important;
        }
        .ef-loaded-img {
            opacity: 1 !important;
            visibility: visible !important;
        }
        
        /* 長方形封面排版（覆蓋網站預設正方形／固定高度限制） */
        html.ef-cover-portrait .ef-cover-box,
        html.ef-cover-tall .ef-cover-box,
        html.ef-cover-landscape .ef-cover-box {
            position: relative !important;
            display: block !important;
            width: 100% !important;
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            padding-top: 0 !important;
            padding-bottom: 0 !important;
            overflow: hidden !important;
            border-radius: 10px !important;
            background: #0d0d12 !important;
        }
        html.ef-cover-portrait .ef-cover-box::before,
        html.ef-cover-portrait .ef-cover-box::after,
        html.ef-cover-tall .ef-cover-box::before,
        html.ef-cover-tall .ef-cover-box::after,
        html.ef-cover-landscape .ef-cover-box::before,
        html.ef-cover-landscape .ef-cover-box::after {
            display: none !important;
            content: none !important;
        }
        html.ef-cover-portrait .ef-cover-box > a,
        html.ef-cover-tall .ef-cover-box > a,
        html.ef-cover-landscape .ef-cover-box > a {
            position: static !important;
            display: block !important;
            width: 100% !important;
            height: auto !important;
        }
        html.ef-cover-portrait .ef-cover-img,
        html.ef-cover-tall .ef-cover-img,
        html.ef-cover-landscape .ef-cover-img {
            position: static !important;
            width: 100% !important;
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            object-fit: cover !important;
            object-position: center !important;
            display: block !important;
            margin: 0 !important;
        }
        html.ef-cover-portrait .ef-cover-img { aspect-ratio: 2 / 3 !important; }
        html.ef-cover-tall .ef-cover-img { aspect-ratio: 9 / 16 !important; }
        html.ef-cover-landscape .ef-cover-img { aspect-ratio: 16 / 9 !important; }

        .ef-select {
            background: rgba(255, 255, 255, 0.1);
            color: #f3f4f6;
            border: 1px solid rgba(255, 255, 255, 0.18);
            border-radius: 7px;
            padding: 3px 6px;
            font-size: 12px;
            outline: none;
            cursor: pointer;
        }
        .ef-select option {
            background: #16161d;
            color: #f3f4f6;
        }

        /* 無縫遞補排版：不論是否調整封面大小，一律移除留空、clearfix 與空白佔位 */
        .ef-grid-container {
            display: flex !important;
            flex-wrap: wrap !important;
            align-items: flex-start !important;
            align-content: flex-start !important;
        }
        .ef-grid-container::before,
        .ef-grid-container::after,
        .ef-grid-container > .clearfix,
        .ef-grid-container > br,
        .ef-grid-container > .ef-page-divider,
        .ef-grid-container > :not(.album):not([id^="album-"]):not(.pagination) {
            display: none !important;
            content: none !important;
        }
        .ef-grid-container > .album,
        .ef-grid-container > div[id^="album-"] {
            float: none !important;
            clear: none !important;
        }
        .ef-grid-container > .pagination {
            flex: 0 0 100% !important;
            grid-column: 1 / -1 !important;
        }

        /* 自訂封面大小與多欄排列（1～4 欄，保持比例不變） */
        html.ef-grid-custom .ef-grid-container {
            display: grid !important;
            grid-template-columns: repeat(
                var(--ef-grid-cols, 2),
                minmax(0, calc((100% - var(--ef-total-gap, 10px)) * var(--ef-card-pct, 0.5)))
            ) !important;
            grid-auto-flow: row dense !important;
            gap: var(--ef-grid-gap, 10px) !important;
            justify-content: center !important;
            align-items: start !important;
            width: 100% !important;
            box-sizing: border-box !important;
            margin-left: 0 !important;
            margin-right: 0 !important;
        }
        html.ef-grid-custom .ef-grid-container > .album,
        html.ef-grid-custom .ef-grid-container > div[id^="album-"] {
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0 !important;
            flex: none !important;
            float: none !important;
            margin: 0 !important;
            padding: 0 !important;
        }
        /* 網站原樣比例模式下，縮小欄寬一樣維持原圖比例不變形 */
        html.ef-grid-custom .ef-grid-container .album img {
            width: 100% !important;
            height: auto !important;
        }
        /* 3～4 欄緊湊排版：縮小卡片文字與按鈕避免重疊 */
        html.ef-grid-compact .ef-grid-container .ef-badge {
            top: 5px;
            left: 5px;
            padding: 1px 6px;
            font-size: 10px;
        }
        html.ef-grid-compact .ef-grid-container .ef-card-play-btn {
            top: 5px;
            right: 5px;
            padding: 2px 7px;
            font-size: 10px;
        }
        html.ef-grid-cols-4 .ef-grid-container .ef-card-play-btn {
            top: auto;
            bottom: 5px;
            right: 5px;
        }
        html.ef-grid-compact .ef-grid-container .album-title,
        html.ef-grid-compact .ef-grid-container .album-user {
            font-size: 11px !important;
            line-height: 1.3 !important;
        }

        /* 面板內封面大小滑桿樣式 */
        .ef-size-control {
            display: flex;
            flex-direction: column;
            gap: 4px;
            padding: 2px 0;
        }
        .ef-size-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            font-size: 12px;
        }
        .ef-size-head-right {
            display: flex;
            align-items: center;
            gap: 5px;
        }
        #ef-size-label,
        #ef-marquee-speed-label {
            color: #f9a8d4;
            font-weight: 700;
            font-size: 11px;
        }
        .ef-reset-mini {
            background: rgba(255, 255, 255, 0.12);
            color: #e5e7eb;
            border: 1px solid rgba(255, 255, 255, 0.16);
            border-radius: 6px;
            padding: 1px 6px;
            font-size: 10px;
            cursor: pointer;
        }
        .ef-size-slider-row {
            display: flex;
            align-items: center;
            gap: 6px;
            font-size: 11px;
            color: #9ca3af;
        }
        #ef-rng-cover-size,
        #ef-rng-marquee-speed {
            flex: 1;
            accent-color: #eb6395;
            cursor: pointer;
            margin: 0;
        }

        /* 常駐隱藏封面左下角觀看數與右下角影片／圖片數 */
        .ef-album-card .ef-cover-stat-hide,
        .ef-album-card .album-bottom-left,
        .ef-album-card .album-bottom-right,
        .ef-album-card .album-views,
        .ef-album-card .album-videos,
        .ef-album-card .album-images,
        .ef-album-card .album-photos,
        .ef-album-card .album-counts,
        .ef-album-card .album-stats {
            display: none !important;
        }

        /* 未開啟精簡模式：標題與作者分開成獨立兩行，各自獨立跑馬燈（未預覽時靜止、預覽時各自滾動） */
        .ef-album-card .album-informations {
            display: flex !important;
            flex-direction: column !important;
            align-items: stretch !important;
            gap: 2px !important;
            max-width: 100% !important;
            min-width: 0 !important;
            overflow: hidden !important;
        }
        .ef-album-card .album-title,
        .ef-album-card .album-user {
            display: block !important;
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0 !important;
            overflow: hidden !important;
            float: none !important;
            clear: both !important;
        }
        .ef-album-card .ef-clean-title,
        .ef-album-card .ef-clean-author {
            display: block !important;
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0 !important;
            box-sizing: border-box !important;
            overflow: hidden !important;
            white-space: nowrap !important;
            text-overflow: ellipsis !important;
            -webkit-line-clamp: unset !important;
            -webkit-box-orient: initial !important;
        }
        .ef-album-card .ef-marquee-inner {
            display: inline !important;
            white-space: nowrap !important;
            max-width: none !important;
            overflow: visible !important;
        }
        .ef-album-card.ef-card-previewing .ef-marquee-on {
            text-overflow: clip !important;
        }
        .ef-album-card.ef-card-previewing .ef-marquee-on > .ef-marquee-inner {
            display: inline-block !important;
            width: max-content !important;
            max-width: none !important;
            will-change: transform;
        }

        /* 開啟「精簡封面與標題」：只顯示封面（保留封面上的 豎屏×幾 與 開刷 按鈕），並維持上下與左右一致的縫隙 */
        html.ef-clean-card .ef-album-card .ef-clean-hide,
        html.ef-clean-card .ef-album-card .album-informations,
        html.ef-clean-card .ef-album-card .album-title,
        html.ef-clean-card .ef-album-card .album-user,
        html.ef-clean-card .ef-album-card .album-author,
        html.ef-clean-card .ef-album-card .album-username,
        html.ef-clean-card .ef-album-card .album-avatar,
        html.ef-clean-card .ef-album-card .user-avatar {
            display: none !important;
        }
        html.ef-clean-card:not(.ef-grid-custom) .ef-grid-container {
            row-gap: 10px !important;
        }
        html.ef-clean-card:not(.ef-grid-custom) .ef-grid-container > .ef-album-card {
            margin-bottom: 0 !important;
            padding-bottom: 0 !important;
        }
        html.ef-clean-card.ef-grid-custom .ef-grid-container > .ef-album-card {
            margin-bottom: 0 !important;
            padding-bottom: 0 !important;
        }

        /* 卡片標籤與「從此篇直接開刷」按鈕 */
        .ef-badge {
            position: absolute;
            top: 8px;
            left: 8px;
            z-index: 20;
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 11px;
            font-weight: 700;
            line-height: 1.4;
            color: #fff;
            background: rgba(235, 99, 149, 0.92);
            box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
            pointer-events: none;
            backdrop-filter: blur(4px);
        }
        .ef-badge.ef-scanning {
            background: rgba(30, 30, 35, 0.82);
            color: #ddd;
        }
        .ef-card-play-btn {
            position: absolute;
            top: 8px;
            right: 8px;
            z-index: 25;
            padding: 4px 10px;
            border-radius: 999px;
            border: 1px solid rgba(255, 255, 255, 0.28);
            background: linear-gradient(135deg, rgba(235, 99, 149, 0.95), rgba(255, 77, 121, 0.95));
            color: #fff;
            font-size: 11px;
            font-weight: 700;
            line-height: 1.4;
            cursor: pointer;
            box-shadow: 0 3px 10px rgba(0, 0, 0, 0.45);
            backdrop-filter: blur(4px);
            display: inline-flex;
            align-items: center;
            gap: 3px;
        }
        .ef-card-play-btn:active {
            transform: scale(0.95);
        }
        .ef-card-play-btn:disabled {
            opacity: 0.7;
            cursor: wait;
        }

        /* 新頁面分隔線 */
        .ef-page-divider {
            width: 100%;
            flex: 0 0 100%;
            grid-column: 1 / -1;
            clear: both;
            text-align: center;
            padding: 12px 10px;
            margin: 10px 0 14px;
            font-size: 12px;
            font-weight: 600;
            color: #f9a8d4;
            border-top: 1px dashed rgba(235, 99, 149, 0.4);
            border-bottom: 1px dashed rgba(235, 99, 149, 0.4);
            background: rgba(235, 99, 149, 0.08);
            border-radius: 8px;
        }

        /* 網站最底部無限滾動狀態條 */
        #ef-infinite-sentinel {
            width: 100%;
            clear: both;
            padding: 20px 12px calc(76px + env(safe-area-inset-bottom, 0px));
            margin-top: 12px;
            text-align: center;
            color: #d1d5db;
            font-size: 13px;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            flex-wrap: wrap;
            border-top: 1px solid rgba(255, 255, 255, 0.08);
        }
        #ef-load-more-btn {
            background: #eb6395;
            color: #fff;
            border: none;
            border-radius: 999px;
            padding: 7px 16px;
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
        }
        #ef-load-more-btn:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }

        /* 浮動控制面板 */
        #ef-panel {
            position: fixed;
            right: 14px;
            bottom: calc(14px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483640;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13px;
            color: #f3f4f6;
            background: rgba(20, 20, 26, 0.94);
            border: 1px solid rgba(255, 255, 255, 0.14);
            border-radius: 14px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            min-width: 236px;
            max-width: calc(100vw - 28px);
            overflow: hidden;
            user-select: none;
        }
        #ef-panel.collapsed {
            min-width: auto;
            border-radius: 999px;
        }
        #ef-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 9px 13px;
            cursor: pointer;
            background: rgba(255, 255, 255, 0.06);
            font-weight: 600;
        }
        #ef-body {
            padding: 10px 12px 11px;
            display: flex;
            flex-direction: column;
            gap: 7px;
            max-height: 78vh;
            overflow-y: auto;
        }
        #ef-panel.collapsed #ef-body {
            display: none;
        }
        .ef-panel-btn {
            width: 100%;
            padding: 7px 9px;
            border: none;
            border-radius: 9px;
            color: #fff;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 5px;
            white-space: nowrap;
        }
        .ef-panel-btn:active {
            transform: scale(0.98);
        }
        .ef-btn-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 6px;
        }
        .ef-btn-split {
            display: flex;
            gap: 6px;
        }
        .ef-btn-split > :first-child {
            flex: 1;
        }
        .ef-btn-split > :last-child {
            width: auto;
            padding: 7px 10px;
        }
        #ef-open-feed-btn {
            padding: 8px 10px;
            font-size: 13px;
            background: linear-gradient(135deg, #eb6395, #ff4d79);
            box-shadow: 0 3px 10px rgba(235, 99, 149, 0.35);
        }
        .ef-panel-subbtn {
            background: rgba(255, 255, 255, 0.1);
            border: 1px solid rgba(255, 255, 255, 0.16);
            font-weight: 600;
        }
        .ef-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            cursor: pointer;
            margin: 0;
            font-weight: 400;
        }
        .ef-row input[type="checkbox"] {
            accent-color: #eb6395;
            width: 16px;
            height: 16px;
            cursor: pointer;
            margin: 0;
        }
        #ef-stats {
            font-size: 11px;
            color: #9ca3af;
            border-top: 1px solid rgba(255, 255, 255, 0.1);
            padding-top: 6px;
            line-height: 1.5;
            white-space: pre-line;
        }

        /* ==================== 視覺化「點選隱藏」工具 ==================== */
        #ef-picker-highlight {
            position: fixed;
            z-index: 2147483645;
            pointer-events: none;
            display: none;
            border: 2px solid #eb6395;
            background: rgba(235, 99, 149, 0.22);
            box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.4);
            border-radius: 4px;
            transition: all 0.06s ease-out;
        }
        #ef-picker-highlight.locked {
            border: 3px solid #22c55e;
            background: rgba(34, 197, 94, 0.22);
        }
        #ef-picker-bar {
            position: fixed;
            top: calc(10px + env(safe-area-inset-top, 0px));
            left: 50%;
            transform: translateX(-50%);
            z-index: 2147483647;
            width: min(560px, calc(100vw - 20px));
            background: rgba(18, 18, 24, 0.96);
            border: 1px solid rgba(235, 99, 149, 0.55);
            border-radius: 14px;
            padding: 8px 12px 10px;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.65);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            color: #f3f4f6;
            display: none;
            flex-direction: column;
            gap: 8px;
            user-select: none;
            -webkit-user-select: none;
        }
        #ef-picker-bar.open {
            display: flex;
        }
        #ef-picker-bar.dragging {
            opacity: 0.88;
            border-color: #22c55e;
            box-shadow: 0 14px 36px rgba(0, 0, 0, 0.8);
        }
        #ef-picker-drag-handle {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding-bottom: 6px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.1);
            cursor: grab;
            touch-action: none;
            font-size: 12px;
            font-weight: 700;
            color: #e5e7eb;
        }
        #ef-picker-bar.dragging #ef-picker-drag-handle {
            cursor: grabbing;
        }
        #ef-picker-info {
            font-size: 12px;
            color: #f9a8d4;
            word-break: break-all;
            line-height: 1.4;
            cursor: grab;
            touch-action: none;
        }
        #ef-picker-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
        }

        /* ==================== 抖音全螢幕滑動模式 ==================== */
        #ef-feed-overlay {
            position: fixed;
            inset: 0;
            width: 100vw;
            height: 100vh;
            z-index: 2147483644;
            background: #000;
            display: none;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            color: #fff;
        }
        @supports (height: 100dvh) {
            #ef-feed-overlay { height: 100dvh; }
        }
        #ef-feed-overlay:fullscreen,
        #ef-feed-overlay:-webkit-full-screen {
            width: 100% !important;
            height: 100% !important;
            background: #000 !important;
        }
        #ef-feed-overlay.open {
            display: block;
        }
        #ef-feed-topbar {
            position: fixed;
            top: calc(10px + env(safe-area-inset-top, 0px));
            left: 10px;
            right: 10px;
            z-index: 35;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            pointer-events: none;
            transition: opacity 0.2s ease;
        }
        .ef-topbar-group {
            display: flex;
            align-items: center;
            gap: 6px;
            pointer-events: auto;
        }
        .ef-pill-btn {
            background: rgba(15, 15, 20, 0.68);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.18);
            border-radius: 999px;
            padding: 6px 10px;
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            white-space: nowrap;
            line-height: 1.2;
        }
        .ef-pill-btn.active {
            background: rgba(235, 99, 149, 0.85);
            border-color: #ff80ab;
        }
        .ef-mode-tabs {
            display: flex;
            align-items: center;
            background: rgba(15, 15, 20, 0.68);
            border: 1px solid rgba(255, 255, 255, 0.16);
            border-radius: 999px;
            padding: 2px;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
        }
        .ef-mode-tab {
            border: none;
            background: transparent;
            color: rgba(255, 255, 255, 0.72);
            border-radius: 999px;
            padding: 5px 10px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
        }
        .ef-mode-tab.active {
            background: #eb6395;
            color: #fff;
        }
        #ef-feed-counter {
            position: fixed;
            top: calc(50px + env(safe-area-inset-top, 0px));
            left: 12px;
            z-index: 34;
            background: rgba(15, 15, 20, 0.58);
            border: 1px solid rgba(255, 255, 255, 0.14);
            border-radius: 999px;
            padding: 4px 10px;
            font-size: 11px;
            color: #e5e7eb;
            backdrop-filter: blur(8px);
            pointer-events: none;
            white-space: nowrap;
            transition: opacity 0.2s ease;
        }

        /* 作者快速追片專屬提示列 */
        #ef-author-bar {
            position: fixed;
            top: calc(82px + env(safe-area-inset-top, 0px));
            left: 12px;
            right: 12px;
            z-index: 34;
            display: none;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 6px 10px;
            border-radius: 12px;
            background: rgba(235, 99, 149, 0.22);
            border: 1px solid rgba(235, 99, 149, 0.55);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            font-size: 12px;
            transition: opacity 0.2s ease;
        }
        #ef-author-bar.show {
            display: flex;
        }
        #ef-author-bar-label {
            font-weight: 700;
            color: #ffe4ee;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            min-width: 0;
        }
        .ef-author-bar-actions {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
        }
        .ef-author-bar-btn {
            background: rgba(15, 15, 20, 0.72);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 999px;
            padding: 4px 9px;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            text-decoration: none;
            white-space: nowrap;
        }

        /* 專注模式 & 長按倍速自動隱藏周圍按鈕 */
        #ef-feed-overlay.focus-mode #ef-feed-topbar,
        #ef-feed-overlay.focus-mode #ef-feed-counter,
        #ef-feed-overlay.focus-mode #ef-author-bar,
        #ef-feed-overlay.focus-mode .ef-side-actions,
        #ef-feed-overlay.focus-mode .ef-slide-bottom,
        #ef-feed-overlay.speed-boosting #ef-feed-topbar,
        #ef-feed-overlay.speed-boosting #ef-feed-counter,
        #ef-feed-overlay.speed-boosting #ef-fav-cat-bar,
        #ef-feed-overlay.speed-boosting #ef-author-bar,
        #ef-feed-overlay.speed-boosting .ef-side-actions,
        #ef-feed-overlay.speed-boosting .ef-slide-bottom,
        #ef-feed-overlay.speed-boosting .ef-fs-bottom-right,
        #ef-feed-overlay.speed-boosting #ef-transform-reset-btn,
        #ef-feed-overlay.speed-boosting #ef-focus-exit-btn,
        #ef-feed-overlay.speed-boosting #ef-unmute-hint {
            opacity: 0 !important;
            pointer-events: none !important;
        }
        #ef-focus-exit-btn {
            position: fixed;
            right: 14px;
            bottom: calc(18px + env(safe-area-inset-bottom, 0px));
            z-index: 42;
            display: none;
            align-items: center;
            justify-content: center;
            gap: 5px;
            padding: 7px 12px;
            border-radius: 999px;
            border: 1px solid rgba(255, 255, 255, 0.22);
            background: rgba(15, 15, 20, 0.38);
            color: rgba(255, 255, 255, 0.72);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
            transition: opacity 0.2s ease, background 0.2s ease;
        }
        #ef-focus-exit-btn:hover,
        #ef-focus-exit-btn:active {
            background: rgba(235, 99, 149, 0.88);
            color: #fff;
        }
        #ef-feed-overlay.focus-mode #ef-focus-exit-btn {
            display: flex;
        }
        #ef-feed-scroller.ef-zoom-locked {
            overflow-y: hidden !important;
            touch-action: none !important;
        }
        .ef-slide video {
            transform-origin: center center;
            will-change: transform;
        }
        #ef-transform-reset-btn {
            position: fixed;
            left: 14px;
            top: calc(84px + env(safe-area-inset-top, 0px));
            z-index: 43;
            display: none;
            align-items: center;
            gap: 5px;
            padding: 6px 12px;
            border-radius: 999px;
            border: 1px solid rgba(251, 191, 36, 0.65);
            background: rgba(20, 20, 28, 0.85);
            color: #fef3c7;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.5);
        }
        #ef-transform-reset-btn.show {
            display: inline-flex;
        }

        /* 長按倍速指示膠囊 */
        #ef-speed-pill {
            position: fixed;
            top: calc(56px + env(safe-area-inset-top, 0px));
            left: 50%;
            transform: translateX(-50%);
            z-index: 40;
            background: rgba(235, 99, 149, 0.92);
            color: #fff;
            padding: 6px 14px;
            border-radius: 999px;
            font-size: 13px;
            font-weight: 700;
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.15s ease;
        }
        #ef-speed-pill.show {
            opacity: 1;
        }

        #ef-feed-scroller {
            width: 100%;
            height: 100%;
            overflow-y: scroll;
            scroll-snap-type: y mandatory;
            -webkit-overflow-scrolling: touch;
            overscroll-behavior-y: contain;
            scrollbar-width: none;
        }
        #ef-feed-scroller::-webkit-scrollbar {
            display: none;
        }
        .ef-slide {
            position: relative;
            width: 100%;
            height: 100%;
            min-height: 100%;
            scroll-snap-align: start;
            scroll-snap-stop: always;
            display: flex;
            align-items: center;
            justify-content: center;
            background: #000;
            overflow: hidden;
            user-select: none;
            -webkit-user-select: none;
            -webkit-touch-callout: none;
        }
        .ef-slide video {
            width: 100%;
            height: 100%;
            object-fit: contain;
            background: #000;
            display: block;
            -webkit-touch-callout: none;
        }
        #ef-feed-overlay.cover-mode .ef-slide video {
            object-fit: cover;
        }
        .ef-pause-indicator {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%) scale(0.9);
            width: 68px;
            height: 68px;
            border-radius: 50%;
            background: rgba(0, 0, 0, 0.55);
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 30px;
            color: rgba(255, 255, 255, 0.92);
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.16s ease, transform 0.16s ease;
        }
        .ef-slide.paused .ef-pause-indicator {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1);
        }

        /* 雙擊快進/快退與愛心特效 */
        .ef-gesture-fx {
            position: absolute;
            top: 50%;
            transform: translateY(-50%);
            padding: 10px 16px;
            border-radius: 14px;
            background: rgba(0, 0, 0, 0.65);
            color: #fff;
            font-size: 16px;
            font-weight: 700;
            pointer-events: none;
            z-index: 30;
            animation: efPopFade 0.65s ease forwards;
        }
        .ef-gesture-fx.left { left: 16%; }
        .ef-gesture-fx.right { right: 16%; }
        .ef-heart-burst {
            position: absolute;
            font-size: 76px;
            pointer-events: none;
            z-index: 30;
            transform: translate(-50%, -50%);
            filter: drop-shadow(0 4px 12px rgba(0, 0, 0, 0.5));
            animation: efHeartPop 0.75s ease forwards;
        }
        @keyframes efPopFade {
            0% { opacity: 0; transform: translateY(-50%) scale(0.85); }
            20% { opacity: 1; transform: translateY(-50%) scale(1.03); }
            80% { opacity: 1; transform: translateY(-50%) scale(1); }
            100% { opacity: 0; transform: translateY(-50%) scale(0.95); }
        }
        @keyframes efHeartPop {
            0% { opacity: 0; transform: translate(-50%, -50%) scale(0.4) rotate(-12deg); }
            30% { opacity: 1; transform: translate(-50%, -50%) scale(1.2) rotate(6deg); }
            70% { opacity: 0.95; transform: translate(-50%, -65%) scale(1); }
            100% { opacity: 0; transform: translate(-50%, -90%) scale(1.15); }
        }

        /* 右側抖音式操作欄 */
        .ef-side-actions {
            position: absolute;
            right: 10px;
            bottom: calc(88px + env(safe-area-inset-bottom, 0px));
            z-index: 28;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 5px;
            transform: translateZ(0);
            transition: opacity 0.2s ease;
        }
        .ef-action-wrap {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 2px;
        }
        .ef-action-btn {
            width: 38px;
            height: 38px;
            border-radius: 50%;
            border: 1px solid rgba(255, 255, 255, 0.2);
            background: rgba(20, 20, 26, 0.65);
            color: #fff;
            font-size: 15px;
            font-weight: 700;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            padding: 0;
            text-decoration: none;
        }
        .ef-action-btn.ef-btn-speed {
            font-size: 11px;
        }
        .ef-action-btn.is-fav {
            background: rgba(235, 99, 149, 0.85);
            border-color: #ff80ab;
        }
        .ef-action-btn.ef-btn-skip-album {
            background: rgba(235, 99, 149, 0.28);
            border-color: rgba(235, 99, 149, 0.65);
        }
        .ef-action-btn.ef-btn-block-author {
            background: rgba(239, 68, 68, 0.28);
            border-color: rgba(239, 68, 68, 0.55);
        }
        .ef-action-label {
            font-size: 10px;
            color: rgba(255, 255, 255, 0.92);
            text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
        }

        /* 底部資訊與進度條 */
        .ef-slide-bottom {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            z-index: 26 !important;
            display: block !important;
            visibility: visible !important;
            transform: translateZ(0);
            padding: 36px 62px calc(16px + env(safe-area-inset-bottom, 0px)) 14px;
            background: linear-gradient(to top, rgba(0, 0, 0, 0.84), rgba(0, 0, 0, 0.28) 65%, transparent);
            pointer-events: none;
            transition: opacity 0.2s ease;
        }
        .ef-slide-meta-row {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 5px;
            flex-wrap: wrap;
        }
        .ef-slide-author-btn {
            pointer-events: auto;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 3px 10px;
            border-radius: 999px;
            border: 1px solid rgba(255, 255, 255, 0.26);
            background: rgba(20, 20, 28, 0.58);
            color: #fff;
            font-size: 13px;
            font-weight: 700;
            cursor: pointer;
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
            text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
            transition: background 0.15s ease, border-color 0.15s ease;
        }
        .ef-slide-author-btn:hover,
        .ef-slide-author-btn:active {
            background: rgba(235, 99, 149, 0.82);
            border-color: #ff80ab;
        }
        .ef-slide-author-tag {
            font-size: 10px;
            font-weight: 600;
            color: #ffd1e1;
        }
        .ef-slide-follow-btn {
            pointer-events: auto;
            display: inline-flex;
            align-items: center;
            padding: 3px 9px;
            border-radius: 999px;
            border: 1px solid rgba(251, 191, 36, 0.55);
            background: rgba(20, 20, 28, 0.62);
            color: #fde68a;
            font-size: 11px;
            font-weight: 700;
            cursor: pointer;
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
        }
        .ef-slide-follow-btn.is-followed {
            background: rgba(245, 158, 11, 0.85);
            border-color: #fde047;
            color: #111827;
        }
        .ef-author-bar-btn.active {
            background: rgba(245, 158, 11, 0.88);
            border-color: #fde047;
            color: #111827;
        }
        .ef-follow-new-badge {
            display: inline-block;
            margin-left: 6px;
            padding: 1px 6px;
            border-radius: 999px;
            font-size: 10px;
            font-weight: 800;
            background: #eb6395;
            color: #fff;
            vertical-align: middle;
        }
        .ef-album-pos {
            font-size: 11px;
            font-weight: 600;
            color: #ffd1e1;
            background: rgba(235, 99, 149, 0.35);
            border: 1px solid rgba(235, 99, 149, 0.55);
            padding: 1px 7px;
            border-radius: 999px;
            display: none;
        }
        .ef-slide-title {
            font-size: 13px;
            color: rgba(255, 255, 255, 0.9);
            line-height: 1.35;
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
            margin-bottom: 10px;
            text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
        }
        .ef-progress-wrap {
            pointer-events: auto !important;
            position: relative !important;
            z-index: 27 !important;
            display: flex !important;
            align-items: center !important;
            gap: 8px !important;
            width: 100% !important;
            min-height: 20px !important;
        }
        .ef-progress {
            flex: 1 !important;
            display: block !important;
            width: 100% !important;
            min-width: 0 !important;
            -webkit-appearance: none !important;
            appearance: none !important;
            height: 5px !important;
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
            border-radius: 999px !important;
            background: rgba(255, 255, 255, 0.34) !important;
            opacity: 1 !important;
            visibility: visible !important;
            outline: none !important;
            cursor: pointer !important;
        }
        .ef-progress::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 12px;
            height: 12px;
            border-radius: 50%;
            background: #eb6395;
            cursor: pointer;
        }
        .ef-time-text {
            font-size: 11px;
            color: rgba(255, 255, 255, 0.85);
            font-variant-numeric: tabular-nums;
            min-width: 72px;
            text-align: right;
        }

        #ef-feed-tail {
            flex-direction: column;
            gap: 14px;
            text-align: center;
            padding: 24px;
            color: #d1d5db;
        }
        #ef-feed-tail button {
            background: #eb6395;
            color: #fff;
            border: none;
            border-radius: 999px;
            padding: 9px 20px;
            font-size: 14px;
            font-weight: 600;
            cursor: pointer;
        }

        /* ==================== 通用管理彈窗 ==================== */
        .ef-modal-backdrop {
            position: fixed;
            inset: 0;
            z-index: 2147483646;
            background: rgba(0, 0, 0, 0.74);
            backdrop-filter: blur(6px);
            display: none;
            align-items: center;
            justify-content: center;
            padding: 16px;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            color: #f3f4f6;
        }
        .ef-modal-backdrop.open {
            display: flex;
        }
        .ef-modal-card {
            width: 100%;
            max-width: 540px;
            max-height: 84vh;
            background: #16161d;
            border: 1px solid rgba(255, 255, 255, 0.14);
            border-radius: 16px;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            box-shadow: 0 16px 40px rgba(0, 0, 0, 0.6);
        }
        .ef-modal-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 13px 16px;
            background: rgba(255, 255, 255, 0.04);
            border-bottom: 1px solid rgba(255, 255, 255, 0.1);
            font-weight: 700;
            font-size: 15px;
        }
        .ef-modal-tools {
            display: flex;
            gap: 7px;
            padding: 10px 14px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.08);
            flex-wrap: wrap;
        }
        .ef-modal-body {
            flex: 1;
            overflow-y: auto;
            padding: 12px 14px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .ef-small-btn {
            background: rgba(255, 255, 255, 0.1);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.15);
            border-radius: 8px;
            padding: 6px 10px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
        }
        .ef-small-btn.primary {
            background: #eb6395;
            border-color: #eb6395;
        }
        .ef-small-btn.success {
            background: #16a34a;
            border-color: #22c55e;
        }
        .ef-small-btn.danger {
            background: rgba(239, 68, 68, 0.2);
            border-color: rgba(239, 68, 68, 0.45);
            color: #fca5a5;
        }
        .ef-small-btn:disabled {
            opacity: 0.45;
            cursor: not-allowed;
        }
        .ef-input-row {
            display: flex;
            gap: 7px;
        }
        .ef-text-input {
            flex: 1;
            background: rgba(255, 255, 255, 0.07);
            border: 1px solid rgba(255, 255, 255, 0.18);
            border-radius: 8px;
            padding: 7px 10px;
            color: #fff;
            font-size: 13px;
            outline: none;
        }
        .ef-text-input:focus {
            border-color: #eb6395;
        }
        .ef-section-title {
            font-size: 13px;
            font-weight: 700;
            color: #f9a8d4;
            margin-bottom: 6px;
        }
        .ef-chip-list {
            display: flex;
            flex-wrap: wrap;
            gap: 7px;
            margin-top: 8px;
        }
        .ef-chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 4px 9px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.08);
            border: 1px solid rgba(255, 255, 255, 0.14);
            font-size: 12px;
            color: #f3f4f6;
        }
        .ef-chip button {
            background: none;
            border: none;
            color: #fca5a5;
            font-weight: 700;
            cursor: pointer;
            padding: 0 2px;
            font-size: 12px;
            line-height: 1;
        }
        .ef-fav-item {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 8px;
            border-radius: 10px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.08);
        }
        .ef-fav-thumb {
            width: 52px;
            height: 74px;
            border-radius: 7px;
            object-fit: cover;
            background: #000;
            flex-shrink: 0;
            cursor: pointer;
        }
        .ef-fav-info {
            flex: 1;
            min-width: 0;
            cursor: pointer;
        }
        .ef-fav-title {
            font-size: 13px;
            font-weight: 600;
            color: #fff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .ef-fav-meta {
            font-size: 11px;
            color: #9ca3af;
            margin-top: 3px;
        }
        .ef-fav-item-actions {
            display: flex;
            gap: 6px;
            flex-shrink: 0;
        }
        .ef-rule-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 8px 10px;
            border-radius: 9px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.08);
            font-size: 12px;
            word-break: break-all;
        }

        /* 修正抖音模式上下滑亂跳：穩定容器高度並停用 scroll-anchoring */
        #ef-feed-overlay {
            height: 100% !important;
        }
        @supports (height: 100dvh) {
            #ef-feed-overlay {
                height: 100dvh !important;
            }
        }
        #ef-feed-scroller {
            position: relative !important;
            width: 100% !important;
            height: 100% !important;
            overflow: hidden !important;
            overflow-anchor: none !important;
            overscroll-behavior: none !important;
            touch-action: none !important;
        }
        .ef-slide {
            position: absolute !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            min-height: 100% !important;
            max-height: 100% !important;
            overflow: hidden !important;
            will-change: transform;
            backface-visibility: hidden;
            -webkit-backface-visibility: hidden;
        }
        #ef-feed-overlay.focus-mode #ef-fav-cat-bar {
            opacity: 0 !important;
            pointer-events: none !important;
        }

        /* 抖音模式「收藏」類別篩選列 */
        #ef-fav-cat-bar {
            position: fixed;
            top: calc(82px + env(safe-area-inset-top, 0px));
            left: 12px;
            right: 12px;
            z-index: 34;
            display: none;
            align-items: center;
            gap: 6px;
            overflow-x: auto;
            scrollbar-width: none;
            padding: 4px 2px;
            transition: opacity 0.2s ease;
        }
        #ef-fav-cat-bar::-webkit-scrollbar {
            display: none;
        }
        #ef-fav-cat-bar.show {
            display: flex;
        }
        .ef-fav-cat-pill {
            flex-shrink: 0;
            border: 1px solid rgba(255, 255, 255, 0.2);
            background: rgba(15, 15, 22, 0.72);
            color: rgba(255, 255, 255, 0.85);
            border-radius: 999px;
            padding: 4px 11px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            white-space: nowrap;
        }
        .ef-fav-cat-pill.active {
            background: #eb6395;
            border-color: #ff80ab;
            color: #fff;
        }

        /* 抖音模式內「快速選擇收藏類別」底部彈窗 */
        #ef-cat-picker-modal {
            position: absolute;
            inset: 0;
            z-index: 48;
            background: rgba(0, 0, 0, 0.62);
            backdrop-filter: blur(4px);
            -webkit-backdrop-filter: blur(4px);
            display: none;
            align-items: flex-end;
            justify-content: center;
            padding: 12px;
        }
        #ef-cat-picker-modal.open {
            display: flex;
        }
        .ef-cat-picker-sheet {
            width: 100%;
            max-width: 480px;
            max-height: 76vh;
            background: rgba(22, 22, 30, 0.97);
            border: 1px solid rgba(255, 255, 255, 0.16);
            border-radius: 18px;
            padding: 14px 14px calc(14px + env(safe-area-inset-bottom, 0px));
            display: flex;
            flex-direction: column;
            gap: 10px;
            box-shadow: 0 -10px 32px rgba(0, 0, 0, 0.65);
        }
        .ef-cat-picker-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 14px;
            font-weight: 700;
            color: #fff;
        }
        .ef-cat-picker-list {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 8px;
            max-height: 38vh;
            overflow-y: auto;
        }
        .ef-cat-option-btn {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 9px 11px;
            border-radius: 10px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.07);
            color: #f3f4f6;
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
            text-align: left;
            min-width: 0;
        }
        .ef-cat-option-btn span:first-child {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .ef-cat-option-btn.active {
            background: rgba(235, 99, 149, 0.28);
            border-color: #eb6395;
            color: #ffd1e1;
        }
        .ef-cat-count {
            font-size: 11px;
            color: #9ca3af;
            flex-shrink: 0;
        }
        .ef-cat-option-btn.active .ef-cat-count {
            color: #ffd1e1;
        }

        /* 收藏管理彈窗內的類別分頁列與下拉選單 */
        .ef-modal-cat-section {
            padding: 10px 14px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.08);
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .ef-modal-cat-tabs {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
        }
        .ef-cat-tab-btn {
            border: 1px solid rgba(255, 255, 255, 0.15);
            background: rgba(255, 255, 255, 0.07);
            color: #e5e7eb;
            border-radius: 999px;
            padding: 4px 10px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
        }
        .ef-cat-tab-btn.active {
            background: #eb6395;
            border-color: #ff80ab;
            color: #fff;
        }
        .ef-fav-cat-select {
            margin-top: 5px;
            background: rgba(255, 255, 255, 0.09);
            color: #f9a8d4;
            border: 1px solid rgba(255, 255, 255, 0.16);
            border-radius: 6px;
            padding: 2px 6px;
            font-size: 11px;
            max-width: 100%;
            outline: none;
            cursor: pointer;
        }
        .ef-fav-cat-select option {
            background: #16161d;
            color: #f3f4f6;
        }

        /* 保留原按鈕大小與間距，只修正容器寬度並開啟左右滑動 */
        #ef-feed-overlay {
            width: 100% !important;
            max-width: 100% !important;
        }
        #ef-feed-topbar {
            max-width: calc(100% - 20px) !important;
            overflow-x: auto !important;
            overflow-y: hidden !important;
            -webkit-overflow-scrolling: touch;
            touch-action: pan-x !important;
            overscroll-behavior-x: contain;
            scrollbar-width: none;
            pointer-events: auto !important;
            box-sizing: border-box;
        }
        #ef-feed-topbar::-webkit-scrollbar {
            display: none;
        }
        #ef-feed-topbar .ef-topbar-group,
        #ef-feed-topbar .ef-pill-btn,
        #ef-feed-topbar .ef-mode-tab {
            flex-shrink: 0;
        }
        #ef-fav-cat-bar {
            max-width: calc(100% - 24px) !important;
            -webkit-overflow-scrolling: touch;
            touch-action: pan-x !important;
            overscroll-behavior-x: contain;
            pointer-events: auto !important;
            box-sizing: border-box;
        }

        /* 第二排計數器整合即時時間（可點擊切換秒數） */
        #ef-feed-counter {
            pointer-events: auto !important;
            cursor: pointer !important;
            user-select: none;
            -webkit-user-select: none;
            font-variant-numeric: tabular-nums;
        }

        /* 全螢幕按鈕改停靠於右下角，專注模式下同步隱藏 */
        #ef-feed-overlay .ef-fs-bottom-right {
            position: absolute !important;
            right: 12px !important;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px)) !important;
            top: auto !important;
            left: auto !important;
            z-index: 43 !important;
            margin: 0 !important;
            background: rgba(15, 15, 22, 0.65) !important;
            border: 1px solid rgba(255, 255, 255, 0.22) !important;
            color: #fff !important;
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
            transition: opacity 0.2s ease;
        }
        #ef-feed-overlay.focus-mode .ef-fs-bottom-right,
        #ef-feed-overlay.focus-mode #ef-unmute-hint {
            opacity: 0 !important;
            pointer-events: none !important;
        }

        /* 瀏覽器阻擋自動出聲時的單次恢復提示（絕不修改全域靜音設定） */
        #ef-unmute-hint {
            position: fixed;
            left: 50%;
            top: calc(118px + env(safe-area-inset-top, 0px));
            transform: translateX(-50%);
            z-index: 41;
            display: none;
            align-items: center;
            gap: 6px;
            padding: 7px 14px;
            border-radius: 999px;
            border: 1px solid rgba(235, 99, 149, 0.65);
            background: rgba(20, 20, 28, 0.88);
            color: #ffe4ee;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
            white-space: nowrap;
        }
        #ef-unmute-hint.show {
            display: inline-flex;
        }

        /* 右側精簡操作欄與「⋯ 更多」展開浮動面板 */
        .ef-side-more-wrap {
            position: relative;
        }
        .ef-action-btn.ef-btn-more.open {
            background: rgba(235, 99, 149, 0.85);
            border-color: #ff80ab;
        }
        .ef-side-more-menu {
            position: absolute;
            right: calc(100% + 10px);
            bottom: 0;
            z-index: 30;
            display: none;
            grid-template-columns: repeat(2, auto);
            gap: 10px 12px;
            padding: 10px 12px;
            border-radius: 16px;
            background: rgba(18, 18, 26, 0.92);
            border: 1px solid rgba(255, 255, 255, 0.18);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.6);
        }
        .ef-side-more-menu.open {
            display: grid;
        }

        /* 收藏管理：搜尋框與批次分類工具列 */
        .ef-fav-search-row {
            display: flex;
            gap: 6px;
            align-items: center;
        }
        .ef-fav-batch-bar {
            display: none;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
            padding: 8px 14px;
            background: rgba(235, 99, 149, 0.12);
            border-bottom: 1px solid rgba(235, 99, 149, 0.35);
            font-size: 12px;
        }
        .ef-fav-batch-bar.open {
            display: flex;
        }
        #ef-fav-batch-count {
            font-weight: 700;
            color: #ffd1e1;
            margin-right: auto;
        }
        .ef-fav-chk {
            width: 18px;
            height: 18px;
            accent-color: #eb6395;
            cursor: pointer;
            flex-shrink: 0;
        }
        .ef-fav-item.is-selected {
            background: rgba(235, 99, 149, 0.16);
            border-color: rgba(235, 99, 149, 0.55);
        }

        /* 雲端同步彈窗樣式 */
        .ef-cloud-tabs {
            display: flex;
            gap: 6px;
            padding: 10px 14px 0;
        }
        .ef-cloud-tab {
            flex: 1;
            padding: 8px 10px;
            border-radius: 10px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.06);
            color: #d1d5db;
            font-size: 13px;
            font-weight: 700;
            cursor: pointer;
        }
        .ef-cloud-tab.active {
            background: rgba(235, 99, 149, 0.25);
            border-color: #eb6395;
            color: #fff;
        }
        .ef-cloud-pane {
            display: none;
            flex-direction: column;
            gap: 10px;
        }
        .ef-cloud-pane.active {
            display: flex;
        }
        .ef-cloud-box {
            padding: 10px 12px;
            border-radius: 11px;
            background: rgba(255, 255, 255, 0.04);
            border: 1px solid rgba(255, 255, 255, 0.09);
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .ef-cloud-hint {
            font-size: 11.5px;
            color: #9ca3af;
            line-height: 1.5;
        }
        .ef-cloud-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 7px;
        }
        .ef-cloud-status-box {
            padding: 8px 11px;
            border-radius: 9px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            font-size: 12px;
            color: #e5e7eb;
            line-height: 1.5;
            white-space: pre-line;
        }
        .ef-cloud-details summary {
            cursor: pointer;
            font-size: 12px;
            font-weight: 600;
            color: #f9a8d4;
            user-select: none;
        }
        .ef-cloud-details ol {
            margin: 6px 0 0 18px;
            padding: 0;
            font-size: 11.5px;
            color: #d1d5db;
            line-height: 1.6;
        }

        .ef-oauth-login-btn {
            width: 100%;
            padding: 10px 14px;
            border-radius: 10px;
            border: 1px solid rgba(255, 255, 255, 0.2);
            font-size: 13.5px;
            font-weight: 700;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            transition: transform 0.12s ease, filter 0.15s ease;
        }
        .ef-oauth-login-btn:active {
            transform: scale(0.98);
        }
        .ef-oauth-login-btn:disabled {
            opacity: 0.6;
            cursor: wait;
        }
        .ef-oauth-btn-github {
            background: #24292f;
            color: #fff;
            border-color: rgba(255, 255, 255, 0.25);
        }
        .ef-oauth-btn-github:hover {
            filter: brightness(1.15);
        }
        .ef-oauth-btn-google {
            background: #fff;
            color: #1f2937;
            border-color: #d1d5db;
        }
        .ef-oauth-btn-google:hover {
            filter: brightness(0.96);
        }
        .ef-oauth-account-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 9px 11px;
            border-radius: 10px;
            background: rgba(34, 197, 94, 0.12);
            border: 1px solid rgba(34, 197, 94, 0.4);
            font-size: 12.5px;
            color: #dcfce7;
            flex-wrap: wrap;
        }
        .ef-oauth-account-row.expired {
            background: rgba(245, 158, 11, 0.14);
            border-color: rgba(245, 158, 11, 0.45);
            color: #fef3c7;
        }
        .ef-device-code-card {
            display: none;
            flex-direction: column;
            gap: 8px;
            padding: 12px;
            border-radius: 11px;
            background: rgba(235, 99, 149, 0.14);
            border: 1px solid rgba(235, 99, 149, 0.55);
            text-align: center;
        }
        .ef-device-code-card.show {
            display: flex;
        }
        .ef-device-code-value {
            font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            font-size: 24px;
            font-weight: 800;
            letter-spacing: 0.14em;
            color: #fff;
            padding: 8px 12px;
            border-radius: 9px;
            background: rgba(0, 0, 0, 0.35);
            user-select: all;
            -webkit-user-select: all;
        }

        /* 已看過相簿標記樣式 */
        .ef-watched-card .ef-cover-img,
        .ef-watched-card img.album-thumbnail {
            opacity: 0.62 !important;
            filter: saturate(0.75);
        }
        .ef-watched-badge {
            position: absolute;
            left: 8px;
            bottom: 8px;
            z-index: 21;
            padding: 2px 7px;
            border-radius: 999px;
            font-size: 10px;
            font-weight: 700;
            color: #d1fae5;
            background: rgba(6, 78, 59, 0.86);
            border: 1px solid rgba(52, 211, 153, 0.55);
            backdrop-filter: blur(4px);
            pointer-events: none;
        }

        /* AI 畫面關鍵字命中標籤 */
        .ef-ai-badge {
            position: absolute;
            right: 8px;
            bottom: 8px;
            z-index: 22;
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 10.5px;
            font-weight: 800;
            color: #111827;
            background: linear-gradient(135deg, #fde047, #f59e0b);
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.55);
            pointer-events: none;
            max-width: calc(100% - 16px);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .ef-ai-matched-card {
            outline: 2px solid rgba(251, 191, 36, 0.85) !important;
            outline-offset: 1px;
            border-radius: 10px;
        }
        .ef-ai-preset-chip {
            border: 1px solid rgba(255, 255, 255, 0.16);
            background: rgba(255, 255, 255, 0.08);
            color: #f3f4f6;
            border-radius: 999px;
            padding: 4px 10px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
        }
        .ef-ai-preset-chip:hover {
            background: rgba(235, 99, 149, 0.35);
            border-color: #eb6395;
        }
        .ef-ai-progress-bar {
            width: 100%;
            height: 6px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.12);
            overflow: hidden;
        }
        .ef-ai-progress-fill {
            width: 0%;
            height: 100%;
            background: linear-gradient(90deg, #eb6395, #fbbf24);
            transition: width 0.2s ease;
        }

        /* 版本更新日誌輕提示卡 */
        #ef-changelog-toast {
            position: fixed;
            left: 14px;
            bottom: calc(14px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483645;
            width: min(340px, calc(100vw - 28px));
            padding: 12px 14px;
            border-radius: 14px;
            background: rgba(20, 20, 28, 0.96);
            border: 1px solid rgba(235, 99, 149, 0.6);
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.6);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            color: #f3f4f6;
            font-size: 12px;
            line-height: 1.5;
        }
        #ef-changelog-toast .ef-cl-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-weight: 700;
            font-size: 13px;
            color: #ffd1e1;
            margin-bottom: 6px;
        }
        #ef-changelog-toast ul {
            margin: 0;
            padding-left: 16px;
            color: #e5e7eb;
        }
        #ef-changelog-toast li {
            margin-bottom: 3px;
        }

        /* 浮動面板分類頁籤與主題樣式支援 */
        :root {
            --ef-accent: #eb6395;
            --ef-accent-soft: rgba(235, 99, 149, 0.25);
            --ef-accent-glow: rgba(235, 99, 149, 0.35);
            --ef-panel-bg: rgba(20, 20, 26, 0.94);
            --ef-panel-border: rgba(255, 255, 255, 0.14);
            --ef-modal-bg: #16161d;
            --ef-header-bg: rgba(255, 255, 255, 0.06);
        }
        #ef-panel {
            background: var(--ef-panel-bg) !important;
            border-color: var(--ef-panel-border) !important;
        }
        #ef-header {
            background: var(--ef-header-bg) !important;
        }
        .ef-modal-card {
            background: var(--ef-modal-bg) !important;
        }
        #ef-open-feed-btn,
        .ef-card-play-btn {
            background: var(--ef-accent) !important;
            box-shadow: 0 3px 10px var(--ef-accent-glow) !important;
        }
        .ef-badge:not(.ef-scanning),
        .ef-mode-tab.active,
        .ef-fav-cat-pill.active,
        .ef-cat-tab-btn.active,
        .ef-small-btn.primary,
        #ef-load-more-btn,
        #ef-feed-tail button {
            background: var(--ef-accent) !important;
            border-color: var(--ef-accent) !important;
        }
        .ef-pill-btn.active,
        .ef-action-btn.is-fav {
            background: var(--ef-accent) !important;
            border-color: var(--ef-accent) !important;
        }
        .ef-row input[type="checkbox"],
        #ef-rng-cover-size,
        #ef-rng-marquee-speed,
        .ef-fav-chk {
            accent-color: var(--ef-accent) !important;
        }
        .ef-progress::-webkit-slider-thumb {
            background: var(--ef-accent) !important;
        }
        .ef-panel-tabs {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 4px;
            background: rgba(255, 255, 255, 0.06);
            padding: 3px;
            border-radius: 10px;
        }
        .ef-panel-tab {
            border: none;
            background: transparent;
            color: #9ca3af;
            border-radius: 7px;
            padding: 5px 2px;
            font-size: 11px;
            font-weight: 700;
            cursor: pointer;
            white-space: nowrap;
            transition: background 0.15s ease, color 0.15s ease;
        }
        .ef-panel-tab.active {
            background: var(--ef-accent);
            color: #fff;
        }
        .ef-panel-pane {
            display: none;
            flex-direction: column;
            gap: 7px;
        }
        .ef-panel-pane.active {
            display: flex;
        }
        .ef-color-swatches {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
        }
        .ef-color-dot {
            width: 22px;
            height: 22px;
            border-radius: 50%;
            border: 2px solid rgba(255, 255, 255, 0.25);
            cursor: pointer;
            padding: 0;
            transition: transform 0.12s ease, border-color 0.12s ease;
        }
        .ef-color-dot.active {
            border-color: #fff;
            transform: scale(1.16);
            box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.35);
        }
        #ef-color-custom {
            width: 24px;
            height: 24px;
            border: none;
            border-radius: 50%;
            background: transparent;
            cursor: pointer;
            padding: 0;
        }

        /* 全域輕提示 Toast */
        #ef-toast {
            position: fixed;
            left: 50%;
            bottom: calc(82px + env(safe-area-inset-bottom, 0px));
            transform: translateX(-50%) translateY(12px);
            z-index: 2147483647;
            background: rgba(20, 20, 26, 0.92);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.16);
            padding: 8px 16px;
            border-radius: 999px;
            font-size: 13px;
            font-weight: 600;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.2s ease, transform 0.2s ease;
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
            max-width: 86vw;
            text-align: center;
        }
        #ef-toast.show {
            opacity: 1;
            transform: translateX(-50%) translateY(0);
        }
    `);

    // ==================== 5. 略過 18+ 驗證畫面 ====================
    let disclaimerApiSent = false;
    let enterButtonClicked = false;

    function restoreScroll() {
        if (document.documentElement && !document.documentElement.classList.contains('ef-feed-open')) {
            document.documentElement.style.setProperty('overflow', 'auto', 'important');
        }
        if (document.body && !document.body.classList.contains('ef-feed-open')) {
            document.body.style.setProperty('overflow', 'auto', 'important');
            document.body.classList.remove('modal-open');
        }
        document.querySelectorAll('.modal-backdrop').forEach((el) => el.remove());
    }

    function bypassAgeGate() {
        const disclaimerEl = document.querySelector('#disclaimer, .disclaimer');
        if (disclaimerEl) {
            const btn = disclaimerEl.querySelector('button, a, input[type="button"], input[type="submit"]');
            if (btn && !enterButtonClicked) {
                enterButtonClicked = true;
                try { btn.click(); } catch (_) {}
            }
            if (!disclaimerApiSent) {
                disclaimerApiSent = true;
                fetch('/user/disclaimer', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'X-Requested-With': 'XMLHttpRequest' },
                }).catch(() => {});
            }
            disclaimerEl.remove();
            restoreScroll();
        }

        if (!enterButtonClicked) {
            const candidates = document.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"]');
            for (const el of candidates) {
                const text = (el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
                if (/i\s*am\s*18\s*or\s*older/i.test(text) && /enter/i.test(text)) {
                    enterButtonClicked = true;
                    try { el.click(); } catch (_) {}
                    setTimeout(() => {
                        let parent = el.parentElement;
                        while (parent && parent !== document.body && parent !== document.documentElement) {
                            const style = window.getComputedStyle(parent);
                            if (style.position === 'fixed' && parent.offsetHeight >= window.innerHeight * 0.6) {
                                parent.remove();
                                break;
                            }
                            parent = parent.parentElement;
                        }
                        restoreScroll();
                    }, 100);
                    break;
                }
            }
        }
    }

    const earlyObserver = new MutationObserver(() => {
        bypassAgeGate();
        if (config.blockAds || config.hideSuggestedUsers) {
            scheduleCleanAds();
        }
    });
    earlyObserver.observe(document.documentElement, { childList: true, subtree: true });
    const ageCheckTimer = setInterval(bypassAgeGate, 150);
    setTimeout(() => clearInterval(ageCheckTimer), 5000);

    // ==================== 6. 工具函式與快取 ====================
    function loadCache() {
        try {
            return JSON.parse(sessionStorage.getItem(CACHE_KEY) || '{}');
        } catch (_) {
            return {};
        }
    }

    const albumCache = loadCache();
    function saveCache(key, value) {
        albumCache[key] = value;
        try {
            const keys = Object.keys(albumCache);
            if (keys.length > 250) delete albumCache[keys[0]];
            sessionStorage.setItem(CACHE_KEY, JSON.stringify(albumCache));
        } catch (_) {}
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function cssEscapeSafe(str) {
        if (window.CSS && typeof window.CSS.escape === 'function') {
            return window.CSS.escape(str);
        }
        return String(str).replace(/([ !"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, '\\$1');
    }

    function resolveUrl(raw, base = window.location.href) {
        if (!raw) return '';
        try {
            return new URL(raw, base).href;
        } catch (_) {
            return raw;
        }
    }

    function normalizePageUrl(raw, base = window.location.href) {
        if (!raw) return null;
        const trimmed = String(raw).trim();
        if (!trimmed || trimmed.startsWith('#') || /^javascript:/i.test(trimmed)) return null;
        try {
            const u = new URL(trimmed, base);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
            u.hash = '';
            return u.href;
        } catch (_) {
            return null;
        }
    }

    function buildAuthorProfileUrl(author) {
        const clean = String(author || '').replace(/^@+/, '').trim();
        if (!clean) return '';
        return `${window.location.origin}/${encodeURIComponent(clean)}`;
    }

    function extractAuthorFromDoc(doc, baseUrl, fallbackAuthor = '', fallbackAuthorUrl = '') {
        const linkEl = doc.querySelector('a#user_name, a.user-name, #user_name a, .user-name a, .album-user a');
        const textEl = doc.querySelector('#user_name, .user-name');
        const author = ((linkEl?.textContent || textEl?.textContent || fallbackAuthor || '')).replace(/^@+/, '').trim();
        const rawHref = linkEl?.getAttribute('href');
        const authorUrl = rawHref ? resolveUrl(rawHref, baseUrl) : (fallbackAuthorUrl || buildAuthorProfileUrl(author));
        return { author, authorUrl };
    }

    function formatTime(sec) {
        if (!Number.isFinite(sec) || sec < 0) return '0:00';
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return `${m}:${s < 10 ? '0' : ''}${s}`;
    }

    function formatRateLabel(rate) {
        return `${rate}x`;
    }

    function getFullscreenElement() {
        return document.fullscreenElement || document.webkitFullscreenElement || null;
    }

    let toastTimer = null;
    function showToast(msg) {
        const host = getFullscreenElement() || document.body;
        if (!host) return;
        let toast = document.getElementById('ef-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'ef-toast';
        }
        if (toast.parentElement !== host) {
            host.appendChild(toast);
        }
        toast.textContent = msg;
        toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
    }

    function isPortrait(width, height) {
        return width > 0 && height > 0 && height / width > PORTRAIT_RATIO_THRESHOLD;
    }

    function getImageDimensions(url, timeoutMs = 8000) {
        return new Promise((resolve) => {
            if (!url || url.startsWith('data:image/gif')) {
                resolve(null);
                return;
            }
            const img = new Image();
            let done = false;
            const finish = (res) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(res);
            };
            const timer = setTimeout(() => finish(null), timeoutMs);
            img.onload = () => finish({ width: img.naturalWidth, height: img.naturalHeight });
            img.onerror = () => finish(null);
            img.src = url;
        });
    }

    function extractVideoSrc(videoEl, baseUrl = window.location.href) {
        if (!videoEl) return null;
        const direct = videoEl.getAttribute('src') || videoEl.getAttribute('data-src') || videoEl.currentSrc;
        if (direct && !direct.startsWith('blob:')) return resolveUrl(direct, baseUrl);
        const source = videoEl.querySelector('source[src], source[data-src]');
        const sAttr = source ? (source.getAttribute('src') || source.getAttribute('data-src')) : null;
        return sAttr ? resolveUrl(sAttr, baseUrl) : null;
    }

    function extractPosterUrl(videoEl, container, baseUrl = window.location.href) {
        const attrPoster = videoEl?.getAttribute('poster') || videoEl?.getAttribute('data-poster');
        if (attrPoster) return resolveUrl(attrPoster, baseUrl);

        const vjsPoster = container?.querySelector('.vjs-poster');
        if (vjsPoster) {
            const bg = vjsPoster.style.backgroundImage || window.getComputedStyle(vjsPoster).backgroundImage;
            const match = bg && bg.match(/url\(["']?(.*?)["']?\)/i);
            if (match && match[1]) return resolveUrl(match[1], baseUrl);
        }
        return null;
    }

    // ==================== 7. 影片池、黑名單連動與收藏操作 ====================
    const allDiscoveredVideos = [];
    const feedVideos = [];
    const seenVideoSrcs = new Set();
    let pendingSkipAlbumUrl = null;

    function addFeedVideo(item) {
        if (!item || !item.src || seenVideoSrcs.has(item.src)) return;
        const normalizedItem = {
            ...item,
            author: String(item.author || '').replace(/^@+/, '').trim(),
            authorUrl: item.authorUrl || buildAuthorProfileUrl(item.author),
        };
        seenVideoSrcs.add(normalizedItem.src);
        allDiscoveredVideos.push(normalizedItem);

        if (isBlockedContent(normalizedItem.author, normalizedItem.title)) {
            return;
        }
        if (config.feedSkipWatched && isVideoWatched(normalizedItem.src, normalizedItem.albumUrl)) {
            return;
        }
        if (isVideoTooShort(normalizedItem.src)) {
            return;
        }
        if (config.aiOnlyMatched && aiMatchedAlbumKeys.size > 0 && !aiMatchedAlbumKeys.has(normalizeAlbumKey(normalizedItem.albumUrl))) {
            return;
        }

        feedVideos.push(normalizedItem);
        const newIdx = feedVideos.length - 1;

        if (feedMode === 'explore') {
            appendSlideToFeed(normalizedItem, newIdx);
            if (feedOpen && pendingSkipAlbumUrl && normalizedItem.albumUrl !== pendingSkipAlbumUrl) {
                pendingSkipAlbumUrl = null;
                scrollToSlide(newIdx, 'auto');
                activateSlide(newIdx);
                showToast('⏭️ 已自動切到下一篇新影片');
            } else if (feedOpen) {
                updateAlbumPositionBadge(activeSlideIndex);
            }
        }
        updateStats();
        updateModeTabLabels();
    }

    function syncBlocklistEffects() {
        document.querySelectorAll('[data-ef-processed]').forEach((el) => {
            const blocked = !!isBlockedContent(el.dataset.efAuthor, el.dataset.efTitle);
            el.dataset.efBlocked = blocked ? '1' : '';
            applyElementVisibility(el);
        });

        feedVideos.length = 0;
        for (const item of allDiscoveredVideos) {
            if (isBlockedContent(item.author, item.title)) continue;
            if (config.feedSkipWatched && isVideoWatched(item.src, item.albumUrl)) continue;
            if (isVideoTooShort(item.src)) continue;
            if (config.aiOnlyMatched && aiMatchedAlbumKeys.size > 0 && !aiMatchedAlbumKeys.has(normalizeAlbumKey(item.albumUrl))) continue;
            feedVideos.push(item);
        }

        if (feedMode === 'author' && currentBingeAuthor && blockedAuthorLowerSet.has(currentBingeAuthor.toLowerCase())) {
            switchFeedMode('explore');
        } else if (feedMode === 'explore') {
            const targetIdx = feedVideos.length > 0 ? Math.min(activeSlideIndex, feedVideos.length - 1) : 0;
            rebuildFeedSlides(targetIdx);
        } else {
            updateModeTabLabels();
        }
        updateStats();
        updatePageDividers();
    }

    function blockAuthor(authorName) {
        const clean = String(authorName || '').replace(/^@+/, '').trim();
        if (!clean) {
            showToast('此影片沒有標記作者名稱');
            return false;
        }
        if (blockedAuthorLowerSet.has(clean.toLowerCase())) {
            showToast(`@${clean} 已在封鎖名單中`);
            return false;
        }
        blockedAuthors.unshift(clean);
        saveBlocklists();
        syncBlocklistEffects();
        if (document.getElementById('ef-blacklist-modal')?.classList.contains('open')) {
            renderBlacklistModal();
        }
        showToast(`🚫 已封鎖作者 @${clean}`);
        return true;
    }

    function addBlockedKeywords(rawText) {
        const parts = String(rawText || '')
            .split(/[,，\n]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        let added = 0;
        for (const kw of parts) {
            if (!blockedKeywordLowerList.includes(kw.toLowerCase())) {
                blockedKeywords.unshift(kw);
                blockedKeywordLowerList.unshift(kw.toLowerCase());
                added++;
            }
        }
        if (added > 0) {
            saveBlocklists();
            syncBlocklistEffects();
            renderBlacklistModal();
            showToast(`已新增 ${added} 筆標題封鎖關鍵字`);
        } else {
            showToast('沒有新的關鍵字可新增');
        }
    }

    function createFavCategory(rawName) {
        const name = String(rawName || '').trim().slice(0, 24);
        if (!name) {
            showToast('請輸入類別名稱');
            return null;
        }
        if (name === '全部' || name === '未分類' || name === FAV_CAT_ALL || name === FAV_CAT_UNCATEGORIZED) {
            showToast('此名稱為系統保留字，請換個名稱');
            return null;
        }
        const existing = favCategories.find((c) => c.toLowerCase() === name.toLowerCase());
        if (existing) {
            return existing;
        }
        favCategories.push(name);
        saveFavCategories();
        updateFavCategoryBarUI();
        if (document.getElementById('ef-fav-modal')?.classList.contains('open')) {
            renderFavManagerList();
        }
        return name;
    }

    function renameFavCategory(oldName, rawNewName) {
        const idx = favCategories.indexOf(oldName);
        if (idx === -1) return false;
        const newName = String(rawNewName || '').trim().slice(0, 24);
        if (!newName || newName === oldName) return false;
        if (newName === '全部' || newName === '未分類' || newName === FAV_CAT_ALL || newName === FAV_CAT_UNCATEGORIZED) {
            showToast('此名稱為系統保留字，請換個名稱');
            return false;
        }
        if (favCategories.some((c) => c.toLowerCase() === newName.toLowerCase() && c !== oldName)) {
            showToast(`類別「${newName}」已存在`);
            return false;
        }

        favCategories[idx] = newName;
        favorites.forEach((f) => {
            if (f.category === oldName) f.category = newName;
        });
        if (activeFavCategory === oldName) activeFavCategory = newName;
        if (modalFavCategory === oldName) modalFavCategory = newName;
        if (lastUsedFavCategory === oldName) setLastUsedFavCategory(newName);

        saveFavCategories();
        saveFavorites();
        syncFavButtons();
        updateFavCategoryBarUI();
        if (document.getElementById('ef-fav-modal')?.classList.contains('open')) {
            renderFavManagerList();
        }
        showToast(`✏️ 已將類別改名為「${newName}」`);
        return true;
    }

    function deleteFavCategory(catName) {
        const idx = favCategories.indexOf(catName);
        if (idx === -1) return false;

        favCategories.splice(idx, 1);
        favorites.forEach((f) => {
            if (f.category === catName) f.category = '';
        });
        if (activeFavCategory === catName) activeFavCategory = FAV_CAT_ALL;
        if (modalFavCategory === catName) modalFavCategory = FAV_CAT_ALL;
        if (lastUsedFavCategory === catName) setLastUsedFavCategory('');

        saveFavCategories();
        saveFavorites();
        syncFavButtons();
        updateFavCategoryBarUI();
        if (document.getElementById('ef-fav-modal')?.classList.contains('open')) {
            renderFavManagerList();
        }
        if (feedOpen && feedMode === 'favorites') {
            rebuildFeedSlides(0);
        }
        showToast(`🗑️ 已刪除類別「${catName}」，原影片已移至未分類`);
        return true;
    }

    function saveFavoriteWithCategory(item, categoryName = '') {
        if (!item || !item.src) return false;
        const cleanCat = String(categoryName || '').trim();
        if (cleanCat && !favCategories.includes(cleanCat)) {
            favCategories.push(cleanCat);
            saveFavCategories();
        }

        const existing = getFavoriteItem(item.src);
        if (existing) {
            const changed = (existing.category || '') !== cleanCat;
            existing.category = cleanCat;
            saveFavorites();
            setLastUsedFavCategory(cleanCat);
            showToast(changed ? `📁 已移至「${getFavCategoryDisplayName(cleanCat)}」` : `已在「${getFavCategoryDisplayName(cleanCat)}」中`);
        } else {
            const cleanAuthor = String(item.author || '').replace(/^@+/, '').trim();
            favorites.unshift({
                src: item.src,
                poster: item.poster || '',
                title: item.title || 'Erome 影片',
                author: cleanAuthor,
                authorUrl: item.authorUrl || buildAuthorProfileUrl(cleanAuthor),
                albumUrl: item.albumUrl || window.location.href,
                category: cleanCat,
                savedAt: Date.now(),
            });
            favSrcSet.add(item.src);
            saveFavorites();
            setLastUsedFavCategory(cleanCat);
            showToast(`❤️ 已收藏至「${getFavCategoryDisplayName(cleanCat)}」`);
        }

        syncFavButtons();
        updateStats();
        updateModeTabLabels();
        updateFavCategoryBarUI();
        if (document.getElementById('ef-fav-modal')?.classList.contains('open')) {
            renderFavManagerList();
        }
        if (feedOpen && feedMode === 'favorites') {
            const curList = getActiveFeedList();
            if (!curList.some((f) => f.src === item.src)) {
                rebuildFeedSlides(Math.min(activeSlideIndex, Math.max(0, curList.length - 1)));
            }
        }
        return true;
    }

    function toggleFavorite(item, forceAdd = false, categoryName = null) {
        if (!item || !item.src) return false;
        const exists = favSrcSet.has(item.src);

        if (exists && !forceAdd) {
            favorites = favorites.filter((f) => f.src !== item.src);
            favSrcSet.delete(item.src);
            saveFavorites();
            showToast('已從收藏清單移除');
        } else if (!exists) {
            const targetCat = categoryName !== null ? categoryName : lastUsedFavCategory;
            return saveFavoriteWithCategory(item, targetCat);
        }

        syncFavButtons();
        updateStats();
        updateModeTabLabels();
        updateFavCategoryBarUI();
        if (document.getElementById('ef-fav-modal')?.classList.contains('open')) {
            renderFavManagerList();
        }
        if (feedOpen && feedMode === 'favorites') {
            const curList = getActiveFeedList();
            rebuildFeedSlides(Math.min(activeSlideIndex, Math.max(0, curList.length - 1)));
        }
        return favSrcSet.has(item.src);
    }

    let catPickerCurrentItem = null;

    function ensureCategoryPickerModal() {
        const overlay = document.getElementById('ef-feed-overlay');
        const host = overlay || getFullscreenElement() || document.body;
        if (!host) return null;

        let modal = document.getElementById('ef-cat-picker-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'ef-cat-picker-modal';
            modal.innerHTML = `
                <div class="ef-cat-picker-sheet">
                    <div class="ef-cat-picker-head">
                        <span id="ef-cat-picker-title">❤️ 選擇收藏類別</span>
                        <button id="ef-cat-picker-close" class="ef-small-btn" type="button">✕</button>
                    </div>
                    <div class="ef-input-row">
                        <input id="ef-cat-picker-input" class="ef-text-input" type="text" maxlength="24" placeholder="輸入新類別名稱（例如：日系、最愛）...">
                        <button id="ef-cat-picker-create" class="ef-small-btn primary" type="button">＋ 建立並收藏</button>
                    </div>
                    <div id="ef-cat-picker-list" class="ef-cat-picker-list"></div>
                    <button id="ef-cat-picker-remove" class="ef-small-btn danger" type="button" style="display:none;width:100%;padding:8px;">💔 取消收藏這部影片</button>
                </div>
            `;
            host.appendChild(modal);

            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeCategoryPicker();
            });
            modal.querySelector('#ef-cat-picker-close').addEventListener('click', closeCategoryPicker);

            const createAndSave = () => {
                const input = modal.querySelector('#ef-cat-picker-input');
                const created = createFavCategory(input.value);
                if (!created) return;
                input.value = '';
                if (catPickerCurrentItem) {
                    saveFavoriteWithCategory(catPickerCurrentItem, created);
                }
                closeCategoryPicker();
            };
            modal.querySelector('#ef-cat-picker-create').addEventListener('click', createAndSave);
            modal.querySelector('#ef-cat-picker-input').addEventListener('keydown', (e) => {
                e.stopPropagation();
                if (e.key === 'Enter') createAndSave();
                if (e.key === 'Escape') closeCategoryPicker();
            });
            modal.querySelector('#ef-cat-picker-remove').addEventListener('click', () => {
                if (catPickerCurrentItem) {
                    toggleFavorite(catPickerCurrentItem, false);
                }
                closeCategoryPicker();
            });
        } else if (modal.parentElement !== host) {
            host.appendChild(modal);
        }
        return modal;
    }

    function openCategoryPicker(item) {
        if (!item || !item.src) return;
        const modal = ensureCategoryPickerModal();
        if (!modal) return;

        catPickerCurrentItem = item;
        const existing = getFavoriteItem(item.src);
        const currentCat = existing ? (existing.category || '') : null;

        const titleEl = modal.querySelector('#ef-cat-picker-title');
        const listEl = modal.querySelector('#ef-cat-picker-list');
        const removeBtn = modal.querySelector('#ef-cat-picker-remove');
        const inputEl = modal.querySelector('#ef-cat-picker-input');

        if (titleEl) {
            titleEl.textContent = existing
                ? `📁 變更類別（目前：${getFavCategoryDisplayName(currentCat)}）`
                : '❤️ 收藏至類別';
        }
        if (removeBtn) removeBtn.style.display = existing ? 'block' : 'none';
        if (inputEl) inputEl.value = '';

        listEl.innerHTML = '';
        const options = [
            { value: '', label: '📌 未分類', count: getFavCategoryCount(FAV_CAT_UNCATEGORIZED) },
            ...favCategories.map((c) => ({ value: c, label: `📁 ${c}`, count: getFavCategoryCount(c) })),
        ];

        options.forEach((opt) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `ef-cat-option-btn${currentCat === opt.value ? ' active' : ''}`;
            btn.innerHTML = `<span>${escapeHtml(opt.label)}</span><span class="ef-cat-count">${opt.count}</span>`;
            btn.addEventListener('click', () => {
                saveFavoriteWithCategory(item, opt.value);
                closeCategoryPicker();
            });
            listEl.appendChild(btn);
        });

        modal.classList.add('open');
    }

    function closeCategoryPicker() {
        catPickerCurrentItem = null;
        document.getElementById('ef-cat-picker-modal')?.classList.remove('open');
    }

    // ==================== 8. 相簿內頁 (/a/...) 過濾 ====================
    const IS_ALBUM_PAGE = /^\/a\//.test(window.location.pathname);

    function processAlbumPage() {
        const pageTitle = document.querySelector('h1')?.textContent?.trim() || document.title || 'Erome 相簿';
        const { author: pageAuthor, authorUrl: pageAuthorUrl } = extractAuthorFromDoc(document, window.location.href);

        const groups = document.querySelectorAll('.media-group');
        groups.forEach((group) => {
            if (group.dataset.efProcessed || group.dataset.efAdBlocked === '1') return;
            group.dataset.efProcessed = '1';
            group.dataset.efTitle = pageTitle;
            group.dataset.efAuthor = pageAuthor;

            const videoEl = group.querySelector('video');
            if (!videoEl) {
                group.dataset.efType = 'photo';
                applyElementVisibility(group);
                updateStats();
                return;
            }

            group.dataset.efType = 'pending';
            applyElementVisibility(group);

            const classifyBySize = (w, h) => {
                if (!w || !h) return false;
                const vertical = isPortrait(w, h);
                group.dataset.efType = vertical ? 'vertical' : 'horizontal';
                if (vertical) {
                    const src = extractVideoSrc(videoEl);
                    const poster = extractPosterUrl(videoEl, group);
                    if (src) {
                        addFeedVideo({
                            src,
                            poster: poster || '',
                            title: pageTitle,
                            author: pageAuthor,
                            authorUrl: pageAuthorUrl,
                            albumUrl: window.location.href,
                        });
                    }
                }
                applyElementVisibility(group);
                updateStats();
                return true;
            };

            videoEl.addEventListener('loadedmetadata', () => {
                classifyBySize(videoEl.videoWidth, videoEl.videoHeight);
            });

            if (classifyBySize(videoEl.videoWidth, videoEl.videoHeight)) return;

            setTimeout(() => {
                if (group.dataset.efType === 'pending') {
                    group.dataset.efType = 'unknown';
                    applyElementVisibility(group);
                    updateStats();
                }
            }, 6000);

            const posterUrl = extractPosterUrl(videoEl, group);
            if (posterUrl) {
                getImageDimensions(posterUrl).then((dim) => {
                    if (group.dataset.efType !== 'pending') return;
                    if (dim) {
                        classifyBySize(dim.width, dim.height);
                    } else {
                        videoEl.preload = 'metadata';
                    }
                });
            } else {
                videoEl.preload = 'metadata';
            }
        });
    }

    // ==================== 9. 列表頁過濾 + 指定相簿開刷 + 深度掃描 ====================
    const scanQueue = [];
    const inFlightScans = new Map();
    let activeScans = 0;
    let rateLimitedUntil = 0;
    const seenAlbumIds = new Set();

    function setCardBadge(card, text, isScanning = false) {
        const container = card.querySelector('.album-thumbnail-container') || card;
        if (window.getComputedStyle(container).position === 'static') {
            container.style.position = 'relative';
        }
        let badge = container.querySelector('.ef-badge');
        if (!text) {
            if (badge) badge.remove();
            return;
        }
        if (!badge) {
            badge = document.createElement('div');
            badge.className = 'ef-badge';
            container.appendChild(badge);
        }
        badge.textContent = text;
        badge.classList.toggle('ef-scanning', isScanning);
    }

    function ensureCardPlayButton(card, meta) {
        const container = card.querySelector('.album-thumbnail-container') || card;
        if (window.getComputedStyle(container).position === 'static') {
            container.style.position = 'relative';
        }
        let btn = container.querySelector('.ef-card-play-btn');
        if (card.dataset.efType !== 'vertical') {
            if (btn) btn.remove();
            return;
        }
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ef-card-play-btn';
            btn.title = '直接從這篇相簿開始抖音模式上下滑動';
            btn.textContent = '▶ 開刷';
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                openFeedFromAlbumCard(btn, meta);
            });
            container.appendChild(btn);
        }
        attachCardPreview(card, meta);
    }

    async function openFeedFromAlbumCard(btn, meta) {
        const { card, albumUrl, cacheId, fallbackTitle, fallbackAuthor, fallbackAuthorUrl } = meta;

        let targetIdx = feedVideos.findIndex((v) => v.albumUrl === albumUrl);
        if (targetIdx !== -1) {
            openFeedMode('explore', targetIdx);
            return;
        }

        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = '⏳ 載入中';
        showToast('⏳ 正在載入該相簿的豎屏影片...');

        try {
            const qIdx = scanQueue.findIndex((j) => j.albumUrl === albumUrl);
            if (qIdx !== -1) scanQueue.splice(qIdx, 1);

            if (inFlightScans.has(albumUrl)) {
                await inFlightScans.get(albumUrl);
            } else {
                await inspectAlbumVerticalVideos({
                    card,
                    albumUrl,
                    cacheId,
                    fallbackTitle,
                    fallbackAuthor,
                    fallbackAuthorUrl,
                    priority: true,
                });
            }

            targetIdx = feedVideos.findIndex((v) => v.albumUrl === albumUrl);
            if (targetIdx !== -1) {
                openFeedMode('explore', targetIdx);
            } else if (isBlockedContent(card.dataset.efAuthor, card.dataset.efTitle)) {
                showToast('此相簿符合黑名單規則，已略過');
            } else {
                showToast('此相簿沒有可播放的豎屏影片');
            }
        } finally {
            btn.disabled = false;
            btn.textContent = origText;
        }
    }

    function processListingPage() {
        const albumsBox = getAlbumsContainer();
        if (albumsBox) albumsBox.classList.add('ef-grid-container');

        const cards = document.querySelectorAll('.album, div[id^="album-"]');
        cards.forEach((card) => {
            if (card.dataset.efProcessed || card.dataset.efAdBlocked === '1') return;

            if (!isValidAlbumCard(card)) {
                markAsBlockedAd(card);
                return;
            }

            const linkEl = card.querySelector('a.album-link, a[href*="/a/"]');
            const rawHref = linkEl ? linkEl.getAttribute('href') : null;
            const albumUrl = resolveUrl(rawHref, window.location.href);
            const fallbackTitle = card.querySelector('.album-title')?.textContent?.trim() || 'Erome 相簿';

            const authorEl = card.querySelector('.album-user');
            const authorLinkEl = authorEl?.tagName === 'A' ? authorEl : authorEl?.querySelector('a[href]');
            const fallbackAuthor = (authorEl?.textContent || '').replace(/^@+/, '').trim();
            const fallbackAuthorUrl = authorLinkEl?.getAttribute('href')
                ? resolveUrl(authorLinkEl.getAttribute('href'), window.location.href)
                : buildAuthorProfileUrl(fallbackAuthor);

            card.dataset.efProcessed = '1';
            if (!card.dataset.efPage) card.dataset.efPage = '1';
            if (!card.dataset.efPageUrl) card.dataset.efPageUrl = INITIAL_NORMALIZED_URL;
            if (!card.dataset.efRealPage) card.dataset.efRealPage = String(getCurrentPageNumber(INITIAL_NORMALIZED_URL));
            card.dataset.efAlbumUrl = albumUrl;
            card.dataset.efTitle = fallbackTitle;
            card.dataset.efAuthor = fallbackAuthor;
            applyCardWatchedState(card);

            const thumbElForShape = card.querySelector('img.album-thumbnail, img');
            if (thumbElForShape) {
                thumbElForShape.classList.add('ef-cover-img');
                const coverBox = card.querySelector('.album-thumbnail-container')
                    || thumbElForShape.closest('a.album-link')
                    || thumbElForShape.parentElement;
                if (coverBox && coverBox !== card) {
                    coverBox.classList.add('ef-cover-box');
                }
            }

            card.classList.add('ef-album-card');

            // 1) 常駐隱藏封面上的左下角觀看次數與右下角圖片／影片數量
            const coverArea = card.querySelector('.ef-cover-box') || card.querySelector('.album-thumbnail-container');
            if (coverArea) {
                coverArea.querySelectorAll('div, span, p, small').forEach((el) => {
                    if (isOurUiElement(el)) return;
                    if (el.classList.contains('ef-badge') || el.classList.contains('ef-preview-wrap') || el.classList.contains('ef-preview-status')) return;
                    if (el.querySelector('img.album-thumbnail, .ef-cover-img, video, .ef-badge, .ef-card-play-btn, .ef-preview-wrap')) return;
                    el.classList.add('ef-cover-stat-hide');
                });
            }

            // 2) 標題與作者：先徹底拆開成兩個獨立節點，再各自單行顯示與獨立跑馬燈
            ensureCardMarqueeTargets(card).forEach((el) => {
                requestAnimationFrame(() => updateElementMarquee(el, false));
            });

            // 3) 標記封面以外的所有區塊為 .ef-clean-hide（開啟「精簡封面與標題」時只留封面與按鈕）
            if (coverArea) {
                Array.from(card.children).forEach((ch) => {
                    if (isOurUiElement(ch)) return;
                    if (ch === coverArea || ch.contains(coverArea) || coverArea.contains(ch)) return;
                    ch.classList.add('ef-clean-hide');
                });
            }

            const cacheId = new URL(albumUrl).pathname;
            if (cacheId) seenAlbumIds.add(cacheId);

            if (isBlockedContent(fallbackAuthor, fallbackTitle)) {
                card.dataset.efBlocked = '1';
                card.dataset.efType = 'blocked';
                applyElementVisibility(card);
                updateStats();
                updatePageDividers();
                return;
            }

            const meta = { card, albumUrl, cacheId, fallbackTitle, fallbackAuthor, fallbackAuthorUrl };

            const hasVideoBadge = !!card.querySelector('.album-videos');
            if (hasVideoBadge) {
                attachCardPreview(card, meta);
            }
            if (!hasVideoBadge) {
                card.dataset.efType = 'photo';
                applyElementVisibility(card);
                updateStats();
                updatePageDividers();
                return;
            }

            if (cacheId && albumCache[cacheId]) {
                const cached = albumCache[cacheId];
                card.dataset.efType = cached.vertical ? 'vertical' : 'horizontal';
                if (cached.vertical && Array.isArray(cached.videos)) {
                    setCardBadge(card, `📱 豎屏 ×${cached.videos.length}`);
                    ensureCardPlayButton(card, meta);
                    cached.videos.forEach((v) => addFeedVideo(v));
                }
                applyElementVisibility(card);
                updateStats();
                updatePageDividers();
                return;
            }

            const thumbImg = card.querySelector('img.album-thumbnail, img');
            const rawThumb = thumbImg
                ? (thumbImg.dataset.src || thumbImg.getAttribute('data-src') || thumbImg.currentSrc || thumbImg.getAttribute('src'))
                : null;
            const thumbUrl = rawThumb ? resolveUrl(rawThumb, window.location.href) : null;

            card.dataset.efType = 'pending';
            applyElementVisibility(card);
            updatePageDividers();

            getImageDimensions(thumbUrl).then((dim) => {
                if (card.dataset.efBlocked === '1') return;

                const thumbIsPortrait = !!(dim && isPortrait(dim.width, dim.height));
                if (thumbIsPortrait) {
                    card.dataset.efType = 'vertical';
                    setCardBadge(card, '📱 豎屏');
                    ensureCardPlayButton(card, meta);
                    applyElementVisibility(card);
                    updateStats();
                    updatePageDividers();
                }

                if (config.deepScan && albumUrl && cacheId) {
                    enqueueAlbumScan({ ...meta, priority: thumbIsPortrait });
                } else if (!thumbIsPortrait) {
                    card.dataset.efType = dim ? 'horizontal' : 'unknown';
                    applyElementVisibility(card);
                    updateStats();
                    updatePageDividers();
                }
            });
        });
    }

    function enqueueAlbumScan(job) {
        if (!config.onlyVertical && !job.priority) {
            setCardBadge(job.card, '🔍 掃描中', true);
        }
        if (job.priority) {
            scanQueue.unshift(job);
        } else {
            scanQueue.push(job);
        }
        updateStats();
        updatePageDividers();
        runScanQueue();
    }

    async function runScanQueue() {
        if (!config.deepScan) return;
        while (activeScans < SCAN_CONCURRENCY && scanQueue.length > 0) {
            const now = Date.now();
            if (now < rateLimitedUntil) {
                setTimeout(runScanQueue, rateLimitedUntil - now + 100);
                return;
            }
            const job = scanQueue.shift();
            if (job.card.dataset.efBlocked === '1') continue;
            activeScans++;
            inspectAlbumVerticalVideos(job)
                .finally(() => {
                    activeScans--;
                    updateStats();
                    updatePageDividers();
                    updateFeedTailText();
                    setTimeout(runScanQueue, SCAN_DELAY_MS);
                });
        }
    }

    async function fetchAndParseAlbumVerticals(albumUrl, cacheId, fallbackTitle = 'Erome 相簿', fallbackAuthor = '', fallbackAuthorUrl = '') {
        const res = await fetch(albumUrl, { credentials: 'same-origin' });
        if (res.status === 429) {
            return { rateLimited: true };
        }
        if (!res.ok) throw new Error('HTTP ' + res.status);

        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const albumTitle = doc.querySelector('h1')?.textContent?.trim() || fallbackTitle;
        const { author: albumAuthor, authorUrl: albumAuthorUrl } = extractAuthorFromDoc(
            doc,
            albumUrl,
            fallbackAuthor,
            fallbackAuthorUrl
        );

        const videoNodes = Array.from(doc.querySelectorAll('video')).slice(0, MAX_VIDEOS_PER_ALBUM);
        const candidates = videoNodes
            .map((v) => ({
                src: extractVideoSrc(v, albumUrl),
                poster: extractPosterUrl(v, v.parentElement, albumUrl) || '',
            }))
            .filter((item) => item.poster);

        const dims = await Promise.all(candidates.map((c) => getImageDimensions(c.poster, 6000)));
        let checkedCount = 0;
        const verticalVideos = [];

        candidates.forEach((c, idx) => {
            const dim = dims[idx];
            if (!dim) return;
            checkedCount++;
            if (isPortrait(dim.width, dim.height)) {
                verticalVideos.push({
                    src: c.src,
                    poster: c.poster,
                    title: albumTitle,
                    author: albumAuthor,
                    authorUrl: albumAuthorUrl,
                    albumUrl,
                });
            }
        });

        const playable = verticalVideos.filter((v) => v.src);
        if (verticalVideos.length > 0 && cacheId) {
            saveCache(cacheId, { vertical: true, videos: playable });
        } else if (checkedCount > 0 && cacheId) {
            saveCache(cacheId, { vertical: false, videos: [] });
        }

        return {
            rateLimited: false,
            albumTitle,
            albumAuthor,
            albumAuthorUrl,
            videoNodesCount: videoNodes.length,
            hasMediaGroup: !!doc.querySelector('.media-group'),
            checkedCount,
            verticalVideos,
            playable,
        };
    }

    function inspectAlbumVerticalVideos(job) {
        const { card, albumUrl, cacheId, fallbackTitle, fallbackAuthor, fallbackAuthorUrl, priority } = job;
        if (inFlightScans.has(albumUrl)) {
            return inFlightScans.get(albumUrl);
        }

        const task = (async () => {
            try {
                const parsed = await fetchAndParseAlbumVerticals(
                    albumUrl,
                    cacheId,
                    fallbackTitle,
                    fallbackAuthor,
                    fallbackAuthorUrl
                );

                if (parsed.rateLimited) {
                    rateLimitedUntil = Date.now() + 10000;
                    scanQueue.unshift(job);
                    setCardBadge(card, '⏳ 限速等待', true);
                    updateStats('限速暫停 10 秒');
                    return;
                }

                card.dataset.efTitle = parsed.albumTitle;
                card.dataset.efAuthor = parsed.albumAuthor;

                if (isBlockedContent(parsed.albumAuthor, parsed.albumTitle)) {
                    card.dataset.efBlocked = '1';
                    card.dataset.efType = 'blocked';
                    applyElementVisibility(card);
                    return;
                }

                const nextMeta = {
                    card,
                    albumUrl,
                    cacheId,
                    fallbackTitle: parsed.albumTitle,
                    fallbackAuthor: parsed.albumAuthor,
                    fallbackAuthorUrl: parsed.albumAuthorUrl,
                };

                if (parsed.verticalVideos.length > 0) {
                    card.dataset.efType = 'vertical';
                    setCardBadge(card, `📱 豎屏 ×${parsed.verticalVideos.length}`);
                    ensureCardPlayButton(card, nextMeta);
                    parsed.playable.forEach((v) => addFeedVideo(v));
                    applyElementVisibility(card);
                    return;
                }

                if (parsed.checkedCount > 0) {
                    if (priority) {
                        card.dataset.efType = 'vertical';
                        setCardBadge(card, '📱 豎屏');
                    } else {
                        card.dataset.efType = 'horizontal';
                        setCardBadge(card, '');
                    }
                    ensureCardPlayButton(card, nextMeta);
                    applyElementVisibility(card);
                    return;
                }

                if (parsed.videoNodesCount === 0 && parsed.hasMediaGroup) {
                    card.dataset.efType = 'photo';
                    setCardBadge(card, '');
                } else {
                    card.dataset.efType = priority ? 'vertical' : 'unknown';
                    setCardBadge(card, priority ? '📱 豎屏' : '');
                }
                ensureCardPlayButton(card, nextMeta);
                applyElementVisibility(card);
            } catch (_) {
                card.dataset.efType = priority ? 'vertical' : 'unknown';
                setCardBadge(card, priority ? '📱 豎屏' : '');
                ensureCardPlayButton(card, { card, albumUrl, cacheId, fallbackTitle, fallbackAuthor, fallbackAuthorUrl });
                applyElementVisibility(card);
            }
        })();

        inFlightScans.set(albumUrl, task);
        task.finally(() => inFlightScans.delete(albumUrl));
        return task;
    }

    // ==================== 10. 網站最底部無限滾動 ====================
    const INITIAL_NORMALIZED_URL = normalizePageUrl(window.location.href) || window.location.href;
    let nextPageUrl = null;
    let lastFetchedPageUrl = INITIAL_NORMALIZED_URL;
    let currentPageCount = 1;
    let isLoadingNextPage = false;
    let reachedTrueEnd = false;
    let nextPageCooldownUntil = 0;
    let autoEmptyPageStreak = 0;
    const loadedPageUrls = new Set([INITIAL_NORMALIZED_URL]);

    function getCurrentPageNumber(urlStr) {
        try {
            const u = new URL(urlStr);
            const qPage = parseInt(u.searchParams.get('page') || '', 10);
            if (Number.isFinite(qPage) && qPage >= 1) return qPage;
            const pathMatch = u.pathname.match(/\/page\/(\d+)(?:\/|$)/i);
            if (pathMatch) return parseInt(pathMatch[1], 10);
        } catch (_) {}
        return 1;
    }

    function isValidNextPageUrl(rawHref, baseUrl, visitedSet = loadedPageUrls) {
        const norm = normalizePageUrl(rawHref, baseUrl);
        if (!norm) return null;
        const baseNorm = normalizePageUrl(baseUrl);
        if (norm === baseNorm || visitedSet.has(norm)) return null;
        try {
            const u = new URL(norm);
            if (u.origin !== window.location.origin) return null;
            if (/^\/(a|login|register|logout|user\/disclaimer)\b/i.test(u.pathname)) return null;
        } catch (_) {
            return null;
        }
        return norm;
    }

    function findNextPageUrl(doc, baseUrl = window.location.href, visitedSet = loadedPageUrls) {
        const curUrl = new URL(baseUrl);
        const curPage = getCurrentPageNumber(baseUrl);
        const targetPage = String(curPage + 1);
        const curQuery = curUrl.searchParams.get('q');

        const isDisabled = (el) =>
            !el ||
            el.classList.contains('disabled') ||
            el.getAttribute('aria-disabled') === 'true' ||
            !!el.closest('.disabled, [aria-disabled="true"]');

        const relNextList = doc.querySelectorAll('link[rel="next"][href], a[rel="next"][href]');
        for (const el of relNextList) {
            if (el.tagName === 'A' && isDisabled(el)) continue;
            const valid = isValidNextPageUrl(el.getAttribute('href'), baseUrl, visitedSet);
            if (valid) return { url: valid, fallback: false };
        }

        const pageLinks = doc.querySelectorAll('.pagination a[href], [class*="paginat"] a[href], a[href*="page="]');
        for (const a of pageLinks) {
            if (isDisabled(a)) continue;
            const valid = isValidNextPageUrl(a.getAttribute('href'), baseUrl, visitedSet);
            if (!valid) continue;
            try {
                const u = new URL(valid);
                if (u.searchParams.get('page') !== targetPage) continue;
                if (curQuery !== null && u.searchParams.get('q') !== curQuery) continue;
                if (curUrl.pathname !== '/' && u.pathname !== curUrl.pathname) continue;
                return { url: valid, fallback: false };
            } catch (_) {}
        }

        const activeNext = doc.querySelector(
            '.pagination li.active + li:not(.disabled) a[href], .pagination .page-item.active + .page-item:not(.disabled) a[href], .pagination .active + a[href]'
        );
        if (activeNext && !isDisabled(activeNext)) {
            const valid = isValidNextPageUrl(activeNext.getAttribute('href'), baseUrl, visitedSet);
            if (valid) return { url: valid, fallback: false };
        }

        const pagLinks = doc.querySelectorAll('.pagination a[href], [class*="paginat"] a[href], [aria-label*="paginat" i] a[href]');
        for (const a of pagLinks) {
            if (isDisabled(a)) continue;
            const t = (a.textContent || '').replace(/\s+/g, ' ').trim();
            if (t === targetPage || /^(›|»|→|next|下一頁|>)$/i.test(t)) {
                const valid = isValidNextPageUrl(a.getAttribute('href'), baseUrl, visitedSet);
                if (valid) return { url: valid, fallback: false };
            }
        }

        const hasAlbums = !!doc.querySelector('.album, div[id^="album-"]');
        if (hasAlbums) {
            try {
                const fallbackUrl = new URL(baseUrl);
                fallbackUrl.hash = '';
                fallbackUrl.searchParams.set('page', targetPage);
                const valid = isValidNextPageUrl(fallbackUrl.href, baseUrl, visitedSet);
                if (valid) return { url: valid, fallback: true };
            } catch (_) {}
        }

        return null;
    }

    function setNextPageFromDoc(doc, baseUrl) {
        const info = findNextPageUrl(doc, baseUrl, loadedPageUrls);
        nextPageUrl = info ? info.url : null;
        if (!nextPageUrl) reachedTrueEnd = true;
    }

    function getAlbumsContainer() {
        const explicit = document.querySelector('#albums');
        if (explicit) return explicit;
        const firstCard = document.querySelector('.album, div[id^="album-"]');
        return firstCard ? firstCard.parentElement : null;
    }

    function isNearWebsiteBottom() {
        const scrollTop = window.scrollY || document.documentElement.scrollTop || (document.body ? document.body.scrollTop : 0) || 0;
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
        const docHeight = Math.max(
            document.documentElement.scrollHeight || 0,
            document.body ? document.body.scrollHeight : 0
        );
        return scrollTop + viewportHeight >= docHeight - WEBSITE_BOTTOM_THRESHOLD_PX;
    }

    function getPageScanSummary(pageNum) {
        const cards = document.querySelectorAll(`[data-ef-page="${pageNum}"]`);
        let visible = 0;
        let pending = 0;
        cards.forEach((c) => {
            if (c.dataset.efType === 'pending') pending++;
            if (!c.classList.contains('ef-hidden') && !c.classList.contains('ef-ad-hidden')) visible++;
        });
        return { total: cards.length, visible, pending };
    }

    function updatePageDividers() {
        if (IS_ALBUM_PAGE) return;
        document.querySelectorAll('.ef-page-divider[data-page]').forEach((div) => {
            const pageNum = Number(div.dataset.page);
            const { total, visible, pending } = getPageScanSummary(pageNum);
            if (!config.onlyVertical) {
                div.textContent = `── 第 ${pageNum} 頁（顯示 ${visible} / 共 ${total} 篇）──`;
            } else if (pending > 0) {
                div.textContent = `── 第 ${pageNum} 頁 · 篩選豎屏中（已顯示 ${visible} 篇｜剩餘 ${pending} 篇）──`;
            } else if (visible > 0) {
                div.textContent = `── 第 ${pageNum} 頁（共 ${visible} 篇豎屏影片）──`;
            } else {
                div.textContent = `── 第 ${pageNum} 頁（本頁沒有符合條件的豎屏影片）──`;
            }
        });

        if (!feedOpen && config.onlyVertical && config.autoNextPage && currentPageCount > 1 && nextPageUrl && !isLoadingNextPage) {
            const latest = getPageScanSummary(currentPageCount);
            if (latest.total > 0 && latest.pending === 0) {
                if (latest.visible > 0) {
                    autoEmptyPageStreak = 0;
                } else if (autoEmptyPageStreak < MAX_AUTO_EMPTY_PAGES && isNearWebsiteBottom() && Date.now() >= nextPageCooldownUntil) {
                    autoEmptyPageStreak++;
                    loadNextPage(false);
                }
            }
        }
    }

    function checkWebsiteBottomAndLoad(isUserGesture = false) {
        if (IS_ALBUM_PAGE || feedOpen || pickerActive || !config.autoNextPage || !nextPageUrl || isLoadingNextPage) return;
        if (isUserGesture) autoEmptyPageStreak = 0;
        if (Date.now() < nextPageCooldownUntil) return;

        const latest = getPageScanSummary(currentPageCount);
        if (currentPageCount > 1 && latest.pending > 0 && latest.visible === 0) return;

        if (isNearWebsiteBottom()) {
            loadNextPage(false);
        }
    }

    function setupInfiniteScroll() {
        if (IS_ALBUM_PAGE) return;
        setNextPageFromDoc(document, lastFetchedPageUrl);

        const container = getAlbumsContainer();
        if (!container || !document.body) return;

        let sentinel = document.getElementById('ef-infinite-sentinel');
        if (!sentinel) {
            sentinel = document.createElement('div');
            sentinel.id = 'ef-infinite-sentinel';
            sentinel.innerHTML = `
                <span id="ef-infinite-status"></span>
                <button id="ef-load-more-btn" type="button">載入第 2 頁</button>
            `;
            document.body.appendChild(sentinel);
            sentinel.querySelector('#ef-load-more-btn').addEventListener('click', () => {
                autoEmptyPageStreak = 0;
                loadNextPage(true);
            });
        }
        updateInfiniteUI();

        let scrollRaf = false;
        window.addEventListener(
            'scroll',
            () => {
                if (scrollRaf) return;
                scrollRaf = true;
                requestAnimationFrame(() => {
                    scrollRaf = false;
                    checkWebsiteBottomAndLoad(false);
                });
            },
            { passive: true }
        );

        window.addEventListener(
            'wheel',
            (e) => {
                if (e.deltaY > 0) checkWebsiteBottomAndLoad(true);
            },
            { passive: true }
        );

        let touchStartY = 0;
        window.addEventListener(
            'touchstart',
            (e) => {
                if (e.touches && e.touches.length === 1) {
                    touchStartY = e.touches[0].clientY;
                }
            },
            { passive: true }
        );
        window.addEventListener(
            'touchend',
            (e) => {
                if (e.changedTouches && e.changedTouches.length === 1) {
                    const dy = touchStartY - e.changedTouches[0].clientY;
                    if (dy > 25) checkWebsiteBottomAndLoad(true);
                }
            },
            { passive: true }
        );
    }

    function updateInfiniteUI(customMsg = '', allowRetry = false) {
        const statusEl = document.getElementById('ef-infinite-status');
        const btn = document.getElementById('ef-load-more-btn');
        if (!statusEl || !btn) return;

        if (customMsg) {
            statusEl.textContent = customMsg;
            btn.disabled = !allowRetry;
            btn.style.display = allowRetry ? 'inline-block' : 'none';
            if (allowRetry) btn.textContent = '重試載入下一頁';
            return;
        }
        if (isLoadingNextPage) {
            statusEl.textContent = `⏳ 正在載入第 ${currentPageCount + 1} 頁...`;
            btn.disabled = true;
            btn.style.display = 'inline-block';
            btn.textContent = '載入中...';
        } else if (nextPageUrl) {
            statusEl.textContent = `已載入 ${currentPageCount} 頁（滑至網站最底部自動接續下一頁）`;
            btn.disabled = false;
            btn.style.display = 'inline-block';
            btn.textContent = `載入第 ${currentPageCount + 1} 頁`;
        } else {
            statusEl.textContent = `已到達最後一頁（共 ${currentPageCount} 頁）`;
            btn.style.display = 'none';
        }
    }

    async function loadNextPage(manual = false) {
        if (IS_ALBUM_PAGE || isLoadingNextPage) return;
        if (!manual && Date.now() < nextPageCooldownUntil) return;

        if (!nextPageUrl && !reachedTrueEnd) {
            setNextPageFromDoc(document, lastFetchedPageUrl);
        }
        if (!nextPageUrl) {
            updateInfiniteUI();
            return;
        }

        let targetUrl = normalizePageUrl(nextPageUrl, lastFetchedPageUrl);
        if (!targetUrl || loadedPageUrls.has(targetUrl)) {
            const retryNext = findNextPageUrl(document, lastFetchedPageUrl, loadedPageUrls);
            if (retryNext && !loadedPageUrls.has(retryNext.url)) {
                targetUrl = retryNext.url;
                nextPageUrl = retryNext.url;
            } else {
                reachedTrueEnd = true;
                nextPageUrl = null;
                updateInfiniteUI();
                return;
            }
        }

        isLoadingNextPage = true;
        let keepCustomStatus = false;
        updateInfiniteUI();
        updateFeedTailText();

        try {
            let res = await fetch(targetUrl, { credentials: 'same-origin' });
            if (res.status === 429) {
                nextPageCooldownUntil = Date.now() + 10000;
                keepCustomStatus = true;
                updateInfiniteUI('⚠️ 請求過快，請稍候 10 秒再滑到底部或點擊重試', true);
                return;
            }
            if (res.status === 404) {
                reachedTrueEnd = true;
                nextPageUrl = null;
                return;
            }
            if (!res.ok) throw new Error('HTTP ' + res.status);

            let finalUrl = normalizePageUrl(res.url || targetUrl, targetUrl) || targetUrl;
            let html = await res.text();
            let doc = new DOMParser().parseFromString(html, 'text/html');
            let uniqueCards = extractUniqueCards(doc, finalUrl);

            if (uniqueCards.length === 0 && currentPageCount === 1 && new URL(targetUrl).pathname === '/') {
                const explorePage2 = normalizePageUrl('/explore?page=2', window.location.origin);
                if (explorePage2 && !loadedPageUrls.has(explorePage2)) {
                    loadedPageUrls.add(targetUrl);
                    const altRes = await fetch(explorePage2, { credentials: 'same-origin' });
                    if (altRes.ok) {
                        targetUrl = explorePage2;
                        finalUrl = normalizePageUrl(altRes.url || explorePage2, explorePage2) || explorePage2;
                        html = await altRes.text();
                        doc = new DOMParser().parseFromString(html, 'text/html');
                        uniqueCards = extractUniqueCards(doc, finalUrl);
                    }
                }
            }

            loadedPageUrls.add(targetUrl);
            if (finalUrl) loadedPageUrls.add(finalUrl);

            if (uniqueCards.length === 0) {
                reachedTrueEnd = true;
                nextPageUrl = null;
                if (!feedOpen) showToast(`已到達最後一頁（共 ${currentPageCount} 頁）`);
                return;
            }

            lastFetchedPageUrl = finalUrl;
            saveResumeBookmark(finalUrl);
            currentPageCount++;
            const thisPageNum = currentPageCount;
            nextPageCooldownUntil = Date.now() + 1200;

            const container = getAlbumsContainer();
            const prevScrollY = window.scrollY;

            cleanAds();

            if (container) {
                const frag = document.createDocumentFragment();
                const divider = document.createElement('div');
                divider.className = 'ef-page-divider';
                divider.dataset.page = String(thisPageNum);
                divider.textContent = `── 第 ${thisPageNum} 頁 · 載入中 ──`;
                frag.appendChild(divider);

                uniqueCards.forEach((rawCard) => {
                    const imported = document.importNode(rawCard, true);
                    imported.dataset.efPage = String(thisPageNum);
                    imported.dataset.efPageUrl = finalUrl;
                    imported.dataset.efRealPage = String(getCurrentPageNumber(finalUrl));

                    imported.querySelectorAll('img').forEach((img) => {
                        const ds = img.getAttribute('data-src');
                        if (ds && (!img.getAttribute('src') || img.getAttribute('src').includes('data:image'))) {
                            img.setAttribute('src', resolveUrl(ds, finalUrl));
                        }
                        img.classList.remove('lazyload', 'lazy');
                        img.classList.add('lazyloaded', 'ef-loaded-img');
                    });

                    if (config.onlyVertical) {
                        imported.classList.add('ef-hidden');
                    }

                    frag.appendChild(imported);
                });

                container.appendChild(frag);
                if (!feedOpen) {
                    requestAnimationFrame(() => {
                        if (Math.abs(window.scrollY - prevScrollY) > 80) {
                            window.scrollTo(0, prevScrollY);
                        }
                    });
                }
            }

            setNextPageFromDoc(doc, lastFetchedPageUrl);

            document.querySelectorAll('.pagination').forEach((p) => {
                p.style.display = 'none';
            });

            cleanAds();
            processListingPage();
            updatePageDividers();
            if (!feedOpen) showToast(`已載入第 ${thisPageNum} 頁，正在篩選豎屏影片`);
        } catch (_) {
            keepCustomStatus = true;
            updateInfiniteUI('載入下一頁失敗，請點擊重試', true);
        } finally {
            isLoadingNextPage = false;
            if (!keepCustomStatus) {
                updateInfiniteUI();
            }
            updateStats();
            updatePageDividers();
            updateFeedTailText();
        }
    }

    function extractUniqueCards(doc, baseUrl, excludeSet = seenAlbumIds) {
        const rawCards = Array.from(doc.querySelectorAll('.album, div[id^="album-"]'));
        const localSeen = new Set();
        const result = [];
        for (const card of rawCards) {
            const linkEl = card.querySelector('a.album-link, a[href*="/a/"]');
            const rawHref = linkEl ? linkEl.getAttribute('href') : null;
            if (!rawHref) continue;
            const resolvedHref = resolveUrl(rawHref, baseUrl);
            if (!isSameOriginUrl(resolvedHref)) continue;

            let albumId = null;
            try {
                const u = new URL(resolvedHref);
                if (!/\/a\//.test(u.pathname)) continue;
                albumId = u.pathname;
            } catch (_) {
                continue;
            }
            if (excludeSet.has(albumId) || localSeen.has(albumId)) continue;
            localSeen.add(albumId);
            result.push(card);
        }
        return result;
    }

    // ==================== 10.5 斷點續刷 + 觀看紀錄 + 卡片邊框標註 ====================
    const RESUME_STORAGE_KEY = 'ef_page_bookmarks_v1';
    const WATCH_HISTORY_KEY = 'ef_watch_history_v1';
    const PENDING_RESUME_ACTION_KEY = 'ef_pending_resume_action_v1';

    let watchHistory = loadArrayValue(WATCH_HISTORY_KEY);
    let pendingResumeAction = null;
    let pendingResumeHandled = false;

    function saveWatchHistory() {
        GM_setValue(WATCH_HISTORY_KEY, watchHistory.slice(0, 80));
        markLocalDataDirty();
    }

    function getCurrentListLabel(urlStr = window.location.href) {
        try {
            const u = new URL(urlStr, window.location.origin);
            const q = (u.searchParams.get('q') || '').trim();
            if (q) return `🔍 搜尋：${q}`;
            const path = u.pathname.replace(/\/+$/, '') || '/';
            if (path === '/' || path === '/explore') return '🏠 首頁探索';
            if (path.startsWith('/search')) return '🔍 搜尋結果';
            const cleanPath = decodeURIComponent(path.replace(/^\//, ''));
            return `📂 ${cleanPath}`;
        } catch (_) {
            return document.title || 'Erome 列表';
        }
    }

    function getResumeRouteKey(urlStr = window.location.href) {
        try {
            const u = new URL(urlStr, window.location.origin);
            // 首頁 / 與 /explore 共用斷點，回首頁就能直接接續上次頁數
            const path = u.pathname === '/' ? '/explore' : (u.pathname.replace(/\/+$/, '') || '/');
            const params = new URLSearchParams(u.search);
            params.delete('page');
            const qs = params.toString();
            return qs ? `${path}?${qs}` : path;
        } catch (_) {
            return window.location.pathname || '/';
        }
    }

    function loadResumeBookmarks() {
        try {
            const raw = GM_getValue(RESUME_STORAGE_KEY, {});
            return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        } catch (_) {
            return {};
        }
    }

    function saveResumeBookmark(urlStr, extra = null) {
        if (IS_ALBUM_PAGE || !urlStr) return;
        const realPage = getCurrentPageNumber(urlStr);
        const hasVideoMeta = !!(extra && (extra.albumUrl || extra.videoSrc));
        if (realPage <= 1 && !hasVideoMeta) return;

        const key = getResumeRouteKey(urlStr);
        const map = loadResumeBookmarks();
        const prev = map[key] || {};
        map[key] = {
            ...prev,
            page: realPage,
            url: normalizePageUrl(urlStr) || urlStr,
            listTitle: getCurrentListLabel(urlStr),
            ...(extra || {}),
            updatedAt: Date.now(),
        };

        // 最多保留最近 40 個列表／搜尋紀錄，避免儲存空間膨脹
        const entries = Object.entries(map).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
        GM_setValue(RESUME_STORAGE_KEY, Object.fromEntries(entries.slice(0, 40)));
    }

    function clearResumeBookmark(key) {
        const map = loadResumeBookmarks();
        if (map[key]) {
            delete map[key];
            GM_setValue(RESUME_STORAGE_KEY, map);
        }
    }

    function recordWatchHistory(item, slideIdx) {
        if (!item || !item.src || feedMode !== 'explore') return;

        // 找出這部影片所屬卡片的實際頁碼、頁面網址，並建立「相簿 -> 頁碼」對照表以計算穩定的「頁內第幾部」
        let pageUrl = lastFetchedPageUrl || INITIAL_NORMALIZED_URL;
        let realPage = getCurrentPageNumber(pageUrl);
        const albumToRealPage = new Map();
        document.querySelectorAll('.album[data-ef-album-url], div[id^="album-"][data-ef-album-url]').forEach((c) => {
            const aUrl = c.dataset.efAlbumUrl;
            if (!aUrl) return;
            const rp = Number(c.dataset.efRealPage) || getCurrentPageNumber(c.dataset.efPageUrl || INITIAL_NORMALIZED_URL);
            albumToRealPage.set(aUrl, rp);
            if (item.albumUrl && aUrl === item.albumUrl) {
                if (c.dataset.efPageUrl) pageUrl = c.dataset.efPageUrl;
                if (c.dataset.efRealPage) realPage = Number(c.dataset.efRealPage) || realPage;
            }
        });

        const routeKey = getResumeRouteKey(window.location.href);
        const listTitle = getCurrentListLabel(window.location.href);

        // 改用「頁內編號」：只計算同一頁 (realPage) 中截至此部的影片順序
        let pageClipNumber = 0;
        for (let i = 0; i <= slideIdx && i < feedVideos.length; i++) {
            const fv = feedVideos[i];
            if (!fv) continue;
            const fvPage = albumToRealPage.get(fv.albumUrl) || realPage;
            if (fvPage === realPage) {
                pageClipNumber++;
            }
        }
        const clipNumber = pageClipNumber > 0 ? pageClipNumber : 1;

        const entry = {
            routeKey,
            listTitle,
            pageUrl: normalizePageUrl(pageUrl) || pageUrl,
            page: realPage,
            clipIndex: clipNumber,
            albumUrl: item.albumUrl || window.location.href,
            videoSrc: item.src,
            videoTitle: item.title || 'Erome 影片',
            poster: item.poster || '',
            author: String(item.author || '').replace(/^@+/, '').trim(),
            updatedAt: Date.now(),
        };

        // 0) 標記此相簿與影片為「已看過」
        markAsWatched(item.albumUrl, item.src);

        // 1) 合併同一部影片（比對 videoSrc / albumUrl / routeKey），避免續播時同一部影片拆成兩筆不同計數
        const isSameVideoEntry = (h) => {
            if (!h) return false;
            if (entry.videoSrc && h.videoSrc && h.videoSrc === entry.videoSrc) return true;
            if (entry.albumUrl && h.albumUrl && normalizeAlbumKey(h.albumUrl) === normalizeAlbumKey(entry.albumUrl)) return true;
            if (h.routeKey === routeKey) return true;
            return false;
        };
        const prevMatch = watchHistory.find(isSameVideoEntry);
        const mergedEntry = {
            ...entry,
            // 若本次 page 退回 1 但先前已記錄更高頁碼（且本次未翻到新頁），保留較高的實際頁碼
            page: (realPage <= 1 && prevMatch && Number(prevMatch.page) > 1 && (!entry.albumUrl || pageUrl === INITIAL_NORMALIZED_URL))
                ? Number(prevMatch.page)
                : realPage,
        };
        watchHistory = [mergedEntry, ...watchHistory.filter((h) => !isSameVideoEntry(h))].slice(0, 80);
        saveWatchHistory();

        // 2) 同步更新該列表的斷點續刷資料（保留既有較高頁碼，避免重載在第一頁時把第 10 頁蓋回第 1 頁）
        if (!IS_ALBUM_PAGE) {
            const bmKey = getResumeRouteKey(mergedEntry.pageUrl || window.location.href);
            const curBmMap = loadResumeBookmarks();
            const existingBm = curBmMap[bmKey] || loadResumeBookmarks()[routeKey] || {};
            const effectivePage = (Number(mergedEntry.page) <= 1 && Number(existingBm.page) > 1)
                ? Number(existingBm.page)
                : Number(mergedEntry.page) || 1;
            const effectivePageUrl = (effectivePage > 1 && mergedEntry.pageUrl)
                ? mergedEntry.pageUrl
                : (existingBm.url || mergedEntry.pageUrl);
            saveResumeBookmark(effectivePageUrl, {
                page: effectivePage,
                url: effectivePageUrl,
                listTitle: mergedEntry.listTitle,
                albumUrl: mergedEntry.albumUrl,
                videoSrc: mergedEntry.videoSrc,
                videoTitle: mergedEntry.videoTitle,
                clipIndex: mergedEntry.clipIndex,
                poster: mergedEntry.poster,
                author: mergedEntry.author,
            });
        }

        updateStats();
        updateResumeSummaryUI();
        if (document.getElementById('ef-history-modal')?.classList.contains('open')) {
            renderWatchHistoryModal();
        }
    }

    function formatRelativeTime(ts) {
        const diffMin = Math.max(1, Math.round((Date.now() - (ts || Date.now())) / 60000));
        if (diffMin < 60) return `${diffMin} 分鐘前`;
        if (diffMin < 1440) return `${Math.floor(diffMin / 60)} 小時前`;
        return `${Math.floor(diffMin / 1440)} 天前`;
    }

    function highlightAlbumCardOnPage(albumUrl, clipIndex = 0) {
        if (!albumUrl) return false;
        const cards = document.querySelectorAll('.album, div[id^="album-"]');
        let matchedCard = null;
        for (const c of cards) {
            const cUrl = c.dataset.efAlbumUrl || resolveUrl(c.querySelector('a.album-link, a[href*="/a/"]')?.getAttribute('href') || '', window.location.href);
            if (cUrl === albumUrl) {
                matchedCard = c;
                break;
            }
        }
        if (!matchedCard) return false;

        document.querySelectorAll('.ef-resume-highlight').forEach((el) => {
            el.classList.remove('ef-resume-highlight');
            el.querySelector('.ef-resume-pin-tag')?.remove();
        });

        matchedCard.classList.remove('ef-hidden');
        matchedCard.classList.add('ef-resume-highlight');
        const container = matchedCard.querySelector('.album-thumbnail-container') || matchedCard;
        if (window.getComputedStyle(container).position === 'static') {
            container.style.position = 'relative';
        }
        const tag = document.createElement('div');
        tag.className = 'ef-resume-pin-tag';
        tag.textContent = clipIndex > 0 ? `🔖 上次看到這裡 · 本頁第 ${clipIndex} 部` : '🔖 上次看到這裡';
        container.appendChild(tag);

        setTimeout(() => {
            matchedCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 120);
        showToast(clipIndex > 0 ? `🔖 已標註上次看到的第 ${clipIndex} 部影片` : '🔖 已標註上次看到的影片');
        return true;
    }

    async function launchFeedAtRecordedVideo(record) {
        if (!record) return false;
        const { albumUrl, videoSrc, clipIndex } = record;

        const albumKey = normalizeAlbumKey(albumUrl);
        const sameUrl = (a, b) => {
            if (!a || !b) return false;
            if (a === b) return true;
            try {
                const ua = new URL(a, window.location.origin);
                const ub = new URL(b, window.location.origin);
                return ua.origin === ub.origin && ua.pathname === ub.pathname;
            } catch (_) {
                return false;
            }
        };

        // 1) 若已在影片池中，直接開啟抖音模式跳到該影片
        let targetIdx = videoSrc ? feedVideos.findIndex((v) => sameUrl(v.src, videoSrc)) : -1;
        if (targetIdx === -1 && albumUrl) {
            targetIdx = feedVideos.findIndex((v) => sameUrl(v.albumUrl, albumUrl) || (albumKey && normalizeAlbumKey(v.albumUrl) === albumKey));
        }
        if (targetIdx !== -1) {
            openFeedMode('explore', targetIdx);
            showToast(`🎬 已接續播放本頁第 ${clipIndex || targetIdx + 1} 部`);
            return true;
        }

        // 2) 若尚未掃描到，尋找頁面上對應的相簿卡片並優先掃描後開啟
        if (albumUrl) {
            const cards = document.querySelectorAll('.album, div[id^="album-"]');
            for (const card of cards) {
                const cUrl = card.dataset.efAlbumUrl || resolveUrl(card.querySelector('a.album-link, a[href*="/a/"]')?.getAttribute('href') || '', window.location.href);
                if (cUrl === albumUrl) {
                    let cacheId = '';
                    try { cacheId = new URL(albumUrl).pathname; } catch (_) {}
                    showToast('⏳ 正在定位上次觀看的影片並開啟抖音模式...');
                    if (inFlightScans.has(albumUrl)) {
                        await inFlightScans.get(albumUrl);
                    } else {
                        await inspectAlbumVerticalVideos({
                            card,
                            albumUrl,
                            cacheId,
                            fallbackTitle: card.dataset.efTitle || 'Erome 相簿',
                            fallbackAuthor: card.dataset.efAuthor || '',
                            fallbackAuthorUrl: buildAuthorProfileUrl(card.dataset.efAuthor || ''),
                            priority: true,
                        });
                    }
                    targetIdx = videoSrc ? feedVideos.findIndex((v) => v.src === videoSrc) : -1;
                    if (targetIdx === -1) targetIdx = feedVideos.findIndex((v) => v.albumUrl === albumUrl);
                    if (targetIdx !== -1) {
                        openFeedMode('explore', targetIdx);
                        showToast(`🎬 已接續播放本頁第 ${clipIndex || targetIdx + 1} 部`);
                        return true;
                    }
                    break;
                }
            }
        }
        return false;
    }

    function executeResumeAction(record, mode = 'highlight') {
        if (!record) return;
        const targetUrl = normalizePageUrl(record.pageUrl || record.url) || (record.pageUrl || record.url);
        const curUrl = normalizePageUrl(window.location.href);

        // 若已經在目標頁面，直接執行不重整
        if (targetUrl && curUrl === targetUrl) {
            if (mode === 'feed') {
                launchFeedAtRecordedVideo(record).then((ok) => {
                    if (!ok) {
                        openFeedMode('explore', 0);
                        if (feedVideos.length === 0 && !IS_ALBUM_PAGE && nextPageUrl && !isLoadingNextPage) {
                            loadNextPage(true);
                        }
                    }
                });
            } else {
                if (feedOpen) closeFeedMode();
                if (!highlightAlbumCardOnPage(record.albumUrl, record.clipIndex)) {
                    showToast('已位於該頁面');
                }
            }
            return;
        }

        // 跨頁跳轉：先寫入待執行動作，再導向目標頁
        try {
            GM_setValue(PENDING_RESUME_ACTION_KEY, {
                mode,
                targetUrl,
                albumUrl: record.albumUrl || '',
                videoSrc: record.videoSrc || '',
                videoTitle: record.videoTitle || '',
                clipIndex: Number(record.clipIndex) || 0,
                ts: Date.now(),
            });
        } catch (_) {}
        if (targetUrl) {
            window.location.href = targetUrl;
        }
    }

    function tryConsumePendingResumeAction() {
        if (pendingResumeHandled) return;
        if (!pendingResumeAction) {
            try {
                const raw = GM_getValue(PENDING_RESUME_ACTION_KEY, null);
                if (!raw || typeof raw !== 'object' || Date.now() - (raw.ts || 0) > 60000) {
                    return;
                }
                pendingResumeAction = raw;
            } catch (_) {
                return;
            }
        }

        const act = pendingResumeAction;
        if (!act.albumUrl && !act.videoSrc) {
            pendingResumeHandled = true;
            try { GM_setValue(PENDING_RESUME_ACTION_KEY, null); } catch (_) {}
            return;
        }

        if (act.mode === 'highlight') {
            if (highlightAlbumCardOnPage(act.albumUrl, act.clipIndex)) {
                pendingResumeHandled = true;
                pendingResumeAction = null;
                try { GM_setValue(PENDING_RESUME_ACTION_KEY, null); } catch (_) {}
            }
        } else if (act.mode === 'feed') {
            pendingResumeHandled = true;
            pendingResumeAction = null;
            try { GM_setValue(PENDING_RESUME_ACTION_KEY, null); } catch (_) {}
            launchFeedAtRecordedVideo(act).then((ok) => {
                if (!ok) {
                    openFeedMode('explore', 0);
                    showToast('已開啟抖音模式（原記錄影片可能已移頁）');
                }
            });
        }
    }

    function createWatchHistoryModal() {
        if (document.getElementById('ef-history-modal') || !document.body) return;
        const modal = document.createElement('div');
        modal.id = 'ef-history-modal';
        modal.className = 'ef-modal-backdrop';
        modal.innerHTML = `
            <div class="ef-modal-card">
                <div class="ef-modal-head">
                    <span id="ef-hist-title">📜 觀看紀錄</span>
                    <button id="ef-hist-close" class="ef-small-btn" type="button">✕ 關閉</button>
                </div>
                <div class="ef-modal-tools">
                    <button id="ef-hist-clear" class="ef-small-btn danger" type="button">🗑️ 清空觀看紀錄</button>
                    <button id="ef-hist-clear-watched" class="ef-small-btn" type="button">🧹 清除已看過標記</button>
                </div>
                <div id="ef-hist-list" class="ef-modal-body"></div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeWatchHistoryModal();
        });
        modal.querySelector('#ef-hist-close').addEventListener('click', closeWatchHistoryModal);
        modal.querySelector('#ef-hist-clear-watched').addEventListener('click', () => {
            if (watchedAlbums.length === 0 && watchedVideos.length === 0) {
                showToast('目前沒有已看過標記');
                return;
            }
            if (!window.confirm(`確定要清除全部 ${watchedAlbums.length} 筆已看過標記嗎？`)) return;
            clearWatchedRecords();
        });
        modal.querySelector('#ef-hist-clear').addEventListener('click', () => {
            if (watchHistory.length === 0) return;
            if (!window.confirm(`確定要清空全部 ${watchHistory.length} 筆觀看紀錄嗎？`)) return;
            watchHistory = [];
            saveWatchHistory();
            updateStats();
            renderWatchHistoryModal();
            showToast('🗑️ 已清空觀看紀錄');
        });
    }

    function renderWatchHistoryModal() {
        const titleEl = document.getElementById('ef-hist-title');
        const listEl = document.getElementById('ef-hist-list');
        if (!listEl) return;
        if (titleEl) titleEl.textContent = `📜 觀看紀錄 (${watchHistory.length})`;

        if (watchHistory.length === 0) {
            listEl.innerHTML = `<div style="text-align:center;color:#9ca3af;padding:36px 12px;">尚無觀看紀錄。<br>搜尋或瀏覽列表後開啟「抖音滑動模式」觀看影片，系統會自動記下搜尋標題、頁碼與第幾部。</div>`;
            return;
        }

        listEl.innerHTML = '';
        watchHistory.forEach((rec, idx) => {
            const row = document.createElement('div');
            row.className = 'ef-fav-item';
            const posText = `第 ${Number(rec.page) || 1} 頁 · 本頁第 ${Number(rec.clipIndex) || 1} 部`;
            row.innerHTML = `
                ${rec.poster
                    ? `<img class="ef-fav-thumb" src="${escapeHtml(rec.poster)}" alt="" loading="lazy">`
                    : `<div class="ef-fav-thumb" style="display:flex;align-items:center;justify-content:center;font-size:20px;">🎬</div>`}
                <div class="ef-fav-info">
                    <div class="ef-fav-title" style="color:#f9a8d4;">${escapeHtml(rec.listTitle || 'Erome 列表')}</div>
                    <div class="ef-fav-title" style="font-size:12px;margin-top:2px;">${escapeHtml(rec.videoTitle || 'Erome 影片')}</div>
                    <div class="ef-fav-meta">${escapeHtml(posText)}${rec.author ? ` · @${escapeHtml(rec.author)}` : ''} · ${escapeHtml(formatRelativeTime(rec.updatedAt))}</div>
                    <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">
                        <button class="ef-small-btn ef-hist-go-page" type="button">📄 頁面標註</button>
                        <button class="ef-small-btn primary ef-hist-go-feed" type="button">🎬 抖音續刷</button>
                    </div>
                </div>
                <div class="ef-fav-item-actions">
                    <button class="ef-small-btn danger ef-hist-del" type="button" title="移除這筆紀錄">✕</button>
                </div>
            `;

            row.querySelector('.ef-hist-go-page').addEventListener('click', (e) => {
                e.stopPropagation();
                closeWatchHistoryModal();
                executeResumeAction(rec, 'highlight');
            });
            row.querySelector('.ef-hist-go-feed').addEventListener('click', (e) => {
                e.stopPropagation();
                closeWatchHistoryModal();
                executeResumeAction(rec, 'feed');
            });
            row.querySelector('.ef-fav-thumb').addEventListener('click', () => {
                closeWatchHistoryModal();
                executeResumeAction(rec, 'feed');
            });
            row.querySelector('.ef-hist-del').addEventListener('click', (e) => {
                e.stopPropagation();
                watchHistory.splice(idx, 1);
                saveWatchHistory();
                updateStats();
                renderWatchHistoryModal();
            });
            listEl.appendChild(row);
        });
    }

    function openWatchHistoryModal() {
        createWatchHistoryModal();
        const modal = document.getElementById('ef-history-modal');
        const host = getFullscreenElement() || document.body;
        if (modal && host && modal.parentElement !== host) {
            host.appendChild(modal);
        }
        renderWatchHistoryModal();
        modal?.classList.add('open');
    }

    function closeWatchHistoryModal() {
        document.getElementById('ef-history-modal')?.classList.remove('open');
    }


    function getLatestResumeRecord() {
        const routeKey = getResumeRouteKey(window.location.href);
        const map = loadResumeBookmarks();
        let saved = map[routeKey];
        const latestHist = watchHistory.find((h) => h && h.routeKey === routeKey) || watchHistory[0];
        if (latestHist && (latestHist.albumUrl || latestHist.videoSrc)) {
            if (!saved || !(saved.albumUrl || saved.videoSrc)) {
                saved = {
                    ...latestHist,
                    url: latestHist.pageUrl || window.location.href,
                };
            } else if (Number(latestHist.page) > Number(saved.page) || (Number(latestHist.updatedAt) || 0) > (Number(saved.updatedAt) || 0)) {
                saved = {
                    ...saved,
                    ...latestHist,
                    page: Math.max(Number(latestHist.page) || 1, Number(saved.page) || 1),
                    url: latestHist.pageUrl || saved.url,
                };
            }
        }
        return saved || null;
    }

    function getResumeSummaryText(rec = null) {
        const r = rec || getLatestResumeRecord();
        if (!r || !(r.albumUrl || r.videoSrc || Number(r.page) > 1)) {
            return '';
        }
        const p = Number(r.page) || 1;
        const c = Number(r.clipIndex) || 0;
        const t = formatRelativeTime(r.updatedAt);
        return c > 0 ? `第 ${p} 頁·本頁第 ${c} 部 (${t})` : `第 ${p} 頁 (${t})`;
    }

    function updateResumeSummaryUI() {
        const rec = getLatestResumeRecord();
        const summary = getResumeSummaryText(rec);
        const panelBtn = document.getElementById('ef-resume-last-btn');
        if (panelBtn) {
            panelBtn.textContent = summary ? `⏯️ 續看：${summary}` : '⏯️ 續看上次影片';
            panelBtn.title = rec?.videoTitle
                ? `續看上次影片：「${rec.videoTitle}」${summary ? ' · ' + summary : ''}`
                : (summary || '目前沒有可續看的影片紀錄');
        }
        const feedBtn = document.getElementById('ef-feed-resume-btn');
        if (feedBtn) {
            feedBtn.title = summary ? `續看上次影片（${summary}）` : '續看上次影片';
        }
    }

    function resumeLastWatchedVideo() {
        const rec = getLatestResumeRecord();
        if (!rec || !(rec.albumUrl || rec.videoSrc || Number(rec.page) > 1)) {
            showToast('目前沒有可續看的影片紀錄');
            return;
        }
        executeResumeAction(rec, 'feed');
    }

    let isLoadingPrevPage = false;
    let prevPageCooldownUntil = 0;

    function buildPrevPageUrl(baseUrl) {
        try {
            const u = new URL(baseUrl, window.location.origin);
            const curPage = getCurrentPageNumber(u.href);
            if (curPage <= 1) return null;
            const prevPage = curPage - 1;
            if (u.searchParams.has('page')) {
                if (prevPage === 1) {
                    u.searchParams.delete('page');
                } else {
                    u.searchParams.set('page', String(prevPage));
                }
            } else if (/\/page\/\d+/i.test(u.pathname)) {
                u.pathname = prevPage === 1
                    ? u.pathname.replace(/\/page\/\d+\/?/i, '/')
                    : u.pathname.replace(/\/page\/\d+/i, `/page/${prevPage}`);
            } else {
                return null;
            }
            u.hash = '';
            return u.href;
        } catch (_) {
            return null;
        }
    }

    function prependFeedVideo(item) {
        if (!item || !item.src || seenVideoSrcs.has(item.src)) return;
        const normalizedItem = {
            ...item,
            author: String(item.author || '').replace(/^@+/, '').trim(),
            authorUrl: item.authorUrl || buildAuthorProfileUrl(item.author),
        };
        seenVideoSrcs.add(normalizedItem.src);
        allDiscoveredVideos.unshift(normalizedItem);

        if (isBlockedContent(normalizedItem.author, normalizedItem.title)) return;
        if (config.feedSkipWatched && isVideoWatched(normalizedItem.src, normalizedItem.albumUrl)) return;
        if (isVideoTooShort(normalizedItem.src)) return;
        if (config.aiOnlyMatched && aiMatchedAlbumKeys.size > 0 && !aiMatchedAlbumKeys.has(normalizeAlbumKey(normalizedItem.albumUrl))) return;

        feedVideos.unshift(normalizedItem);
        activeSlideIndex++;
        if (feedMode === 'explore') {
            exploreLastIndex = activeSlideIndex;
        }
        updateStats();
        updateModeTabLabels();
    }

    async function loadPrevPage(manual = false) {
        if (IS_ALBUM_PAGE || feedMode !== 'explore' || isLoadingPrevPage) return;
        if (!manual && Date.now() < prevPageCooldownUntil) return;

        const firstCard = document.querySelector('.album[data-ef-real-page], div[id^="album-"][data-ef-real-page]');
        const basePageUrl = firstCard?.dataset?.efPageUrl || INITIAL_NORMALIZED_URL;
        const rawPrevUrl = buildPrevPageUrl(basePageUrl);
        const prevUrl = normalizePageUrl(rawPrevUrl, basePageUrl);
        if (!prevUrl || loadedPageUrls.has(prevUrl)) return;

        isLoadingPrevPage = true;
        prevPageCooldownUntil = Date.now() + 3000;
        if (feedOpen) showToast('⏳ 正在往上載入上一頁影片...');

        try {
            const res = await fetch(prevUrl, { credentials: 'same-origin' });
            if (res.status === 429) {
                prevPageCooldownUntil = Date.now() + 10000;
                if (feedOpen) showToast('⚠️ 請求過快，請稍候 10 秒再試');
                return;
            }
            if (!res.ok) return;

            const finalUrl = normalizePageUrl(res.url || prevUrl, prevUrl) || prevUrl;
            // 若重新導向到已載入過的頁面（例如第 1 頁別名），標記並中止防重複插入
            if (loadedPageUrls.has(finalUrl) && finalUrl !== prevUrl) {
                loadedPageUrls.add(prevUrl);
                return;
            }

            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const uniqueCards = extractUniqueCards(doc, finalUrl);

            loadedPageUrls.add(prevUrl);
            loadedPageUrls.add(finalUrl);

            if (uniqueCards.length === 0) return;

            const prevPageNum = getCurrentPageNumber(finalUrl);
            const container = getAlbumsContainer();
            const insertedCards = [];
            const insertedAlbumIds = new Set();

            if (container) {
                const existingAlbumIds = new Set(
                    Array.from(container.querySelectorAll('.album[data-ef-album-url], div[id^="album-"][data-ef-album-url]'))
                        .map((c) => normalizeAlbumKey(c.dataset.efAlbumUrl))
                        .filter(Boolean)
                );

                const frag = document.createDocumentFragment();
                uniqueCards.forEach((rawCard) => {
                    const linkEl = rawCard.querySelector('a.album-link, a[href*="/a/"]');
                    const rawHref = linkEl ? linkEl.getAttribute('href') : null;
                    if (!rawHref) return;
                    const albumUrl = resolveUrl(rawHref, finalUrl);
                    const albumKey = normalizeAlbumKey(albumUrl);
                    if (!albumKey || existingAlbumIds.has(albumKey) || insertedAlbumIds.has(albumKey)) return;

                    existingAlbumIds.add(albumKey);
                    insertedAlbumIds.add(albumKey);
                    if (albumKey) seenAlbumIds.add(albumKey);

                    const imported = document.importNode(rawCard, true);
                    imported.dataset.efPage = String(prevPageNum);
                    imported.dataset.efPageUrl = finalUrl;
                    imported.dataset.efRealPage = String(prevPageNum);
                    imported.dataset.efAlbumUrl = albumUrl;
                    frag.appendChild(imported);
                    insertedCards.push({ card: imported, albumUrl, albumKey });
                });

                if (insertedCards.length > 0) {
                    container.insertBefore(frag, container.firstChild);
                }
            }

            const prependedVideos = [];
            const prependedSrcs = new Set();
            for (const entry of insertedCards) {
                const cacheId = entry.albumKey;
                if (cacheId && albumCache[cacheId]?.vertical && Array.isArray(albumCache[cacheId].videos)) {
                    for (const v of albumCache[cacheId].videos) {
                        if (!v || !v.src) continue;
                        if (seenVideoSrcs.has(v.src) || prependedSrcs.has(v.src)) continue;
                        prependedSrcs.add(v.src);
                        prependedVideos.push(v);
                    }
                }
            }

            if (prependedVideos.length > 0) {
                let actuallyPrepended = 0;
                for (let i = prependedVideos.length - 1; i >= 0; i--) {
                    const beforeLen = feedVideos.length;
                    prependFeedVideo(prependedVideos[i]);
                    if (feedVideos.length > beforeLen) actuallyPrepended++;
                }
                if (actuallyPrepended > 0 && feedOpen) {
                    rebuildFeedSlides(activeSlideIndex);
                    showToast(`⬆️ 已插入上一頁 ${actuallyPrepended} 部影片`);
                }
            }
        } catch (_) {
        } finally {
            isLoadingPrevPage = false;
        }
    }

    function initResumeBreakpoint() {
        if (IS_ALBUM_PAGE || !document.body) return;

        injectStyle(`
            #ef-resume-bar {
                position: fixed;
                top: calc(12px + env(safe-area-inset-top, 0px));
                left: 50%;
                transform: translateX(-50%);
                z-index: 2147483641;
                display: flex;
                align-items: center;
                justify-content: center;
                flex-wrap: wrap;
                gap: 8px;
                max-width: calc(100vw - 24px);
                padding: 8px 12px;
                border-radius: 14px;
                background: rgba(20, 20, 28, 0.94);
                border: 1px solid rgba(235, 99, 149, 0.55);
                box-shadow: 0 8px 26px rgba(0, 0, 0, 0.55);
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-size: 13px;
                color: #f3f4f6;
            }
            #ef-resume-bar .ef-rb-text {
                font-weight: 600;
                color: #ffd1e1;
            }
            #ef-resume-bar .ef-rb-actions {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px;
            }
            #ef-resume-bar button {
                border-radius: 999px;
                padding: 5px 11px;
                font-size: 12px;
                font-weight: 700;
                cursor: pointer;
                border: 1px solid rgba(255, 255, 255, 0.18);
                background: rgba(255, 255, 255, 0.1);
                color: #fff;
                white-space: nowrap;
            }
            #ef-resume-bar .ef-rb-go {
                background: rgba(245, 158, 11, 0.28);
                border-color: rgba(251, 191, 36, 0.75);
                color: #fef3c7;
            }
            #ef-resume-bar .ef-rb-feed {
                background: linear-gradient(135deg, #eb6395, #ff4d79);
                border-color: transparent;
            }

            /* 頁面標註上次看到的卡片：醒目發光邊框與標籤 */
            .ef-resume-highlight {
                outline: 3px solid #fbbf24 !important;
                outline-offset: 2px !important;
                border-radius: 12px !important;
                box-shadow: 0 0 0 4px rgba(251, 191, 36, 0.28), 0 0 24px rgba(235, 99, 149, 0.65) !important;
                animation: efResumePulse 1.6s ease-in-out 3;
            }
            @keyframes efResumePulse {
                0%, 100% { box-shadow: 0 0 0 4px rgba(251, 191, 36, 0.28), 0 0 20px rgba(235, 99, 149, 0.6); }
                50% { box-shadow: 0 0 0 7px rgba(251, 191, 36, 0.55), 0 0 32px rgba(235, 99, 149, 0.9); }
            }
            .ef-resume-pin-tag {
                position: absolute;
                left: 8px;
                bottom: 8px;
                z-index: 26;
                padding: 3px 9px;
                border-radius: 999px;
                font-size: 11px;
                font-weight: 800;
                color: #111827;
                background: linear-gradient(135deg, #fde047, #fbbf24);
                box-shadow: 0 3px 10px rgba(0, 0, 0, 0.55);
                pointer-events: none;
            }
        `);

        // 先檢查是否有剛跨頁跳轉過來的「標註」或「直接開抖音」待執行任務
        tryConsumePendingResumeAction();

        if (!config.resumePromptEnabled) {
            document.getElementById('ef-resume-bar')?.remove();
            return;
        }

        const curPage = getCurrentPageNumber(window.location.href);
        const routeKey = getResumeRouteKey(window.location.href);

        // 若已位於第 2 頁以上，順手更新斷點頁碼，不顯示頂部跳轉條
        if (curPage > 1) {
            saveResumeBookmark(window.location.href);
            return;
        }

        if (config.autoResumeOnLoad && !pendingResumeHandled) {
            const autoRec = getLatestResumeRecord();
            if (autoRec && (autoRec.albumUrl || autoRec.videoSrc || Number(autoRec.page) > 1)) {
                pendingResumeHandled = true;
                setTimeout(() => executeResumeAction(autoRec, 'feed'), 450);
                return;
            }
        }

        const map = loadResumeBookmarks();
        let saved = map[routeKey];
        // 優先比對同路由或最近一筆觀看紀錄，取實際頁碼較高且最新的紀錄
        const latestHist = watchHistory.find((h) => h && h.routeKey === routeKey) || watchHistory[0];
        if (latestHist && (latestHist.albumUrl || latestHist.videoSrc)) {
            if (!saved || !(saved.albumUrl || saved.videoSrc)) {
                saved = {
                    ...latestHist,
                    url: latestHist.pageUrl || window.location.href,
                };
            } else if (Number(latestHist.page) > Number(saved.page) || (Number(latestHist.updatedAt) || 0) > (Number(saved.updatedAt) || 0)) {
                saved = {
                    ...saved,
                    ...latestHist,
                    page: Math.max(Number(latestHist.page) || 1, Number(saved.page) || 1),
                    url: latestHist.pageUrl || saved.url,
                };
            }
        }

        if (!saved || !saved.url) return;
        const hasVideoPos = !!(saved.albumUrl || saved.videoSrc);
        const savedPage = Number(saved.page) || 1;
        if (savedPage <= 1 && !hasVideoPos) return;

        const timeHint = formatRelativeTime(saved.updatedAt);
        const clipHint = Number(saved.clipIndex) > 0 ? `本頁第 ${Number(saved.clipIndex)} 部` : '';
        const cleanTitle = String(saved.videoTitle || '').replace(/\s+/g, ' ').trim();
        const shortTitle = cleanTitle.length > 20 ? `${cleanTitle.slice(0, 20)}…` : cleanTitle;
        const authorTag = saved.author ? `@${String(saved.author).replace(/^@+/, '').trim()}` : '';
        const posParts = [`第 ${savedPage} 頁`];
        if (clipHint) posParts.push(clipHint);
        if (authorTag) posParts.push(authorTag);
        posParts.push(timeHint);

        const labelText = shortTitle
            ? `🔖 上次看到「${shortTitle}」· ${posParts.join(' · ')}`
            : (clipHint
                ? `🔖 上次看到 ${posParts.join(' · ')}`
                : `🔖 上次刷到第 ${savedPage} 頁（${timeHint}）`);

        if (document.getElementById('ef-resume-bar')) return;
        const bar = document.createElement('div');
        bar.id = 'ef-resume-bar';
        bar.innerHTML = `
            <span class="ef-rb-text" title="${escapeHtml(cleanTitle || labelText)}">${escapeHtml(labelText)}</span>
            <div class="ef-rb-actions">
                <button class="ef-rb-feed" type="button">🎬 從這部繼續看</button>
                ${savedPage > 1 ? `<button class="ef-rb-go" type="button">📄 跳至第 ${savedPage} 頁${hasVideoPos ? '並標註' : ''}</button>` : ''}
                <button class="ef-rb-clear" type="button" title="清除此列表斷點">清除</button>
                <button class="ef-rb-close" type="button" title="暫時關閉">✕</button>
            </div>
        `;
        document.body.appendChild(bar);

        bar.querySelector('.ef-rb-go').addEventListener('click', () => {
            bar.remove();
            executeResumeAction(saved, 'highlight');
        });
        bar.querySelector('.ef-rb-feed').addEventListener('click', () => {
            bar.remove();
            executeResumeAction(saved, 'feed');
        });
        bar.querySelector('.ef-rb-clear').addEventListener('click', () => {
            clearResumeBookmark(routeKey);
            bar.remove();
            showToast('🗑️ 已清除此列表的斷點紀錄');
        });
        bar.querySelector('.ef-rb-close').addEventListener('click', () => {
            bar.remove();
        });
    }

    // ==================== 10.6 列表頁封面點一下預覽／點第二下開啟 ====================
    let activePreviewWrap = null;
    let activePreviewContainer = null;
    let activePreviewCard = null;

    let activeMarqueeAnims = [];

    let marqueeMeasureCtx = null;

    function measureTextPixelWidth(el, text) {
        if (!text) return 0;
        try {
            if (!marqueeMeasureCtx) {
                marqueeMeasureCtx = document.createElement('canvas').getContext('2d');
            }
            if (!marqueeMeasureCtx) return 0;
            const st = window.getComputedStyle(el);
            const fontStr = st.font && st.font.trim()
                ? st.font
                : `${st.fontStyle || 'normal'} ${st.fontVariant || 'normal'} ${st.fontWeight || '400'} ${st.fontSize || '14px'} ${st.fontFamily || 'sans-serif'}`;
            marqueeMeasureCtx.font = fontStr;
            const baseW = marqueeMeasureCtx.measureText(text).width || 0;
            const ls = parseFloat(st.letterSpacing) || 0;
            return baseW + (ls > 0 ? ls * Math.max(0, text.length - 1) : 0);
        } catch (_) {
            return 0;
        }
    }

    function ensureCardMarqueeTargets(card) {
        if (!card) return [];
        const wrapTarget = (el, roleClass, stripSelector = '') => {
            if (!el) return;
            el.classList.add(roleClass);
            if (!el.querySelector(':scope > .ef-marquee-inner')) {
                const clone = el.cloneNode(true);
                if (stripSelector) {
                    clone.querySelectorAll(stripSelector).forEach((n) => n.remove());
                }
                const cleanText = (clone.textContent || '').replace(/\s+/g, ' ').trim();
                if (cleanText) {
                    const innerSpan = document.createElement('span');
                    innerSpan.className = 'ef-marquee-inner';
                    innerSpan.textContent = cleanText;
                    el.textContent = '';
                    el.appendChild(innerSpan);
                }
            }
        };

        const rawTitleEl = card.querySelector('.album-title');
        let titleEl = card.querySelector('.ef-clean-title');
        if (!titleEl) {
            titleEl = rawTitleEl
                ? (rawTitleEl.tagName === 'A' ? rawTitleEl : (rawTitleEl.querySelector('a[href*="/a/"]') || rawTitleEl))
                : Array.from(card.querySelectorAll('a[href*="/a/"]')).find(
                    (a) => !a.closest('.ef-cover-box, .album-thumbnail-container') && !a.querySelector('img') && (a.textContent || '').trim().length > 0
                );
        }

        const rawAuthorEl =
            card.querySelector('.album-user, .album-author, .album-username, .user-name') ||
            Array.from(card.querySelectorAll('a[href]')).find((a) => {
                if (a === titleEl || a.contains(titleEl) || titleEl?.contains(a)) return false;
                if (a.closest('.ef-cover-box, .album-thumbnail-container')) return false;
                if (a.querySelector('img')) return false;
                const href = a.getAttribute('href') || '';
                return href && !/\/a\//i.test(href) && (a.textContent || '').trim().length > 0;
            });

        // 若作者節點原本包在標題節點裡面，先把它移出到標題正後方成為獨立兄弟行，避免兩者混在一起跑馬燈
        if (titleEl && rawAuthorEl && titleEl !== rawAuthorEl && titleEl.contains(rawAuthorEl)) {
            titleEl.insertAdjacentElement('afterend', rawAuthorEl);
        }

        if (titleEl) {
            wrapTarget(titleEl, 'ef-clean-title', '.album-user, .album-author, .album-username, .user-name, .album-views, .album-videos');
        }

        let authorEl = card.querySelector('.ef-clean-author');
        if (!authorEl && rawAuthorEl && rawAuthorEl !== titleEl) {
            authorEl = rawAuthorEl.tagName === 'A' ? rawAuthorEl : (rawAuthorEl.querySelector('a[href]') || rawAuthorEl);
        }
        if (authorEl && authorEl !== titleEl) {
            wrapTarget(authorEl, 'ef-clean-author');
        }

        return Array.from(card.querySelectorAll('.ef-clean-title, .ef-clean-author'));
    }

    function updateElementMarquee(el, runAnimation = false) {
        if (!el || !el.isConnected) return;
        let inner = el.querySelector('.ef-marquee-inner');
        if (!inner) {
            const cleanText = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!cleanText) return;
            inner = document.createElement('span');
            inner.className = 'ef-marquee-inner';
            inner.textContent = cleanText;
            el.textContent = '';
            el.appendChild(inner);
        }

        // 強制行內樣式避免被原站 CSS 覆蓋（確保 block 裁切盒 + nowrap 不換行）
        el.style.setProperty('display', 'block', 'important');
        el.style.setProperty('width', '100%', 'important');
        el.style.setProperty('max-width', '100%', 'important');
        el.style.setProperty('overflow', 'hidden', 'important');
        el.style.setProperty('white-space', 'nowrap', 'important');
        el.style.setProperty('text-overflow', 'clip', 'important');

        inner.style.setProperty('display', 'inline-block', 'important');
        inner.style.setProperty('white-space', 'nowrap', 'important');
        inner.style.setProperty('width', 'max-content', 'important');
        inner.style.setProperty('max-width', 'none', 'important');

        const getContentWidth = (node) => {
            if (!node) return 0;
            const st = window.getComputedStyle(node);
            const px = (parseFloat(st.paddingLeft) || 0) + (parseFloat(st.paddingRight) || 0);
            const w = node.clientWidth || node.getBoundingClientRect().width || 0;
            return Math.floor(Math.max(0, w - px));
        };

        // 以封面／卡片實際可視寬度為裁切上限，避免文字容器被撐寬導致 overflow 永遠為 0
        const card = el.closest('.ef-album-card, .album, div[id^="album-"]');
        const coverBox = card ? card.querySelector('.ef-cover-box, .album-thumbnail-container') : null;
        const widths = [
            getContentWidth(el),
            getContentWidth(card),
            coverBox ? Math.floor(coverBox.getBoundingClientRect().width || 0) : 0,
        ].filter((w) => w > 10);
        const boxW = widths.length > 0 ? Math.min(...widths) : 0;
        if (boxW > 0) {
            el.style.setProperty('max-width', `${boxW}px`, 'important');
        }

        let rangeW = 0;
        try {
            const range = document.createRange();
            range.selectNodeContents(inner);
            rangeW = range.getBoundingClientRect().width || 0;
        } catch (_) {}
        const textW = Math.ceil(Math.max(
            rangeW,
            inner.getBoundingClientRect().width || 0,
            inner.scrollWidth || 0
        ));
        const overflow = textW - boxW;

        if (overflow > 0 && boxW > 0) {
            el.classList.add('ef-marquee-on');
            if (runAnimation) {
                const shift = -(overflow + 14);
                const speedMult = Math.max(0.4, Math.min(2.5, Number(config.marqueeSpeed) || 1.0));
                const baseDurMs = Math.max(3200, Math.min(18000, Math.round(overflow * 28 + 2000)));
                const durMs = Math.max(1200, Math.round(baseDurMs / speedMult));
                el.style.setProperty('text-overflow', 'clip', 'important');
                inner.style.setProperty('will-change', 'transform');

                let rafId = 0;
                let anim = null;
                if (typeof inner.animate === 'function') {
                    anim = inner.animate(
                        [
                            { transform: 'translateX(0px)', opacity: 1, offset: 0 },
                            { transform: 'translateX(0px)', opacity: 1, offset: 0.12 },
                            { transform: `translateX(${shift}px)`, opacity: 1, offset: 0.82 },
                            { transform: `translateX(${shift}px)`, opacity: 1, offset: 0.92 },
                            { transform: `translateX(${shift}px)`, opacity: 0, offset: 0.96 },
                            { transform: 'translateX(0px)', opacity: 0, offset: 0.97 },
                            { transform: 'translateX(0px)', opacity: 1, offset: 1 },
                        ],
                        { duration: durMs, iterations: Infinity, easing: 'linear' }
                    );
                } else {
                    const startTs = performance.now();
                    const step = (now) => {
                        const p = ((now - startTs) % durMs) / durMs;
                        let x = 0;
                        let op = 1;
                        if (p < 0.12) x = 0;
                        else if (p < 0.82) x = shift * ((p - 0.12) / 0.7);
                        else if (p < 0.92) x = shift;
                        else if (p < 0.96) { x = shift; op = 0; }
                        else { x = 0; op = 0; }
                        inner.style.transform = `translateX(${x.toFixed(1)}px)`;
                        inner.style.opacity = String(op);
                        rafId = requestAnimationFrame(step);
                    };
                    rafId = requestAnimationFrame(step);
                }
                activeMarqueeAnims.push({ anim, getRaf: () => rafId, el, inner });
                return;
            }
        } else {
            el.classList.remove('ef-marquee-on');
        }

        el.style.removeProperty('text-overflow');
        inner.style.removeProperty('display');
        inner.style.removeProperty('white-space');
        inner.style.removeProperty('width');
        inner.style.removeProperty('max-width');
    }

    function refreshAllCardMarquees() {
        document.querySelectorAll('.ef-album-card .ef-clean-title, .ef-album-card .ef-clean-author').forEach((el) => {
            const isPreviewing = !!el.closest('.ef-card-previewing');
            updateElementMarquee(el, isPreviewing);
        });
    }

    function startTitleMarquee(card) {
        stopTitleMarquee();
        if (!card) return;
        activePreviewCard = card;
        card.classList.add('ef-card-previewing');
        const runTargets = () => {
            if (activePreviewCard !== card || !card.isConnected) return;
            const targets = ensureCardMarqueeTargets(card);
            targets.forEach((el) => {
                if (!activeMarqueeAnims.some((a) => a.el === el)) {
                    updateElementMarquee(el, true);
                }
            });
        };
        runTargets();
        requestAnimationFrame(runTargets);
    }

    function stopTitleMarquee() {
        activeMarqueeAnims.forEach(({ anim, getRaf, el, inner }) => {
            if (anim) {
                try { anim.cancel(); } catch (_) {}
            }
            if (getRaf) {
                const id = getRaf();
                if (id) cancelAnimationFrame(id);
            }
            if (el) el.style.removeProperty('text-overflow');
            if (inner) {
                inner.style.removeProperty('display');
                inner.style.removeProperty('width');
                inner.style.removeProperty('max-width');
                inner.style.removeProperty('transform');
                inner.style.removeProperty('opacity');
                inner.style.removeProperty('will-change');
            }
        });
        activeMarqueeAnims = [];
        if (!activePreviewCard) return;
        activePreviewCard.classList.remove('ef-card-previewing', 'ef-marquee-active');
        activePreviewCard = null;
    }
    
    let activePreviewTimer = null;
    let previewToken = 0;
    let previewStartScrollY = 0;

    function initCardPreview() {
        if (IS_ALBUM_PAGE) return;

        injectStyle(`
            .ef-preview-active {
                outline: 2px solid #eb6395 !important;
                outline-offset: -2px;
            }
            .ef-preview-wrap {
                position: absolute;
                inset: 0;
                z-index: 15;
                background: #000;
                pointer-events: none;
                overflow: hidden;
                border-radius: inherit;
            }
            .ef-preview-video {
                width: 100%;
                height: 100%;
                object-fit: cover;
                display: block;
                background: #000;
            }
            .ef-preview-status {
                position: absolute;
                left: 8px;
                bottom: 8px;
                z-index: 16;
                padding: 3px 9px;
                border-radius: 999px;
                font-size: 11px;
                font-weight: 700;
                color: #fff;
                background: rgba(15, 15, 22, 0.82);
                border: 1px solid rgba(235, 99, 149, 0.55);
                backdrop-filter: blur(4px);
                pointer-events: none;
            }
        `);

        // 捲動超過 60px 時才停止預覽（避免手機輕點微晃就誤關預覽）
        window.addEventListener(
            'scroll',
            () => {
                if (activePreviewContainer && Math.abs(window.scrollY - previewStartScrollY) > 60) {
                    stopCardPreview();
                }
            },
            { passive: true }
        );

        // 點擊封面以外的區域自動停止預覽
        document.addEventListener('click', (e) => {
            if (!activePreviewContainer) return;
            if (!activePreviewContainer.contains(e.target)) {
                stopCardPreview();
            }
        });

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) stopCardPreview();
        });
    }

    function stopCardPreview() {
        stopTitleMarquee();
        clearTimeout(activePreviewTimer);
        activePreviewTimer = null;
        previewToken++;

        if (activePreviewContainer) {
            activePreviewContainer.classList.remove('ef-preview-active');
            activePreviewContainer = null;
        }
        if (activePreviewWrap) {
            const video = activePreviewWrap.querySelector('video');
            if (video) {
                try {
                    video.pause();
                    video.removeAttribute('src');
                    video.load();
                } catch (_) {}
            }
            activePreviewWrap.remove();
            activePreviewWrap = null;
        }
    }

    function getCachedFirstVerticalVideo(meta) {
        const inPool = feedVideos.find((v) => v.albumUrl === meta.albumUrl && v.src);
        if (inPool) return inPool;

        if (meta.cacheId && albumCache[meta.cacheId]?.videos?.length > 0) {
            const cachedFirst = albumCache[meta.cacheId].videos.find((v) => v.src);
            if (cachedFirst) return cachedFirst;
        }
        return null;
    }

    async function startCardPreview(container, meta) {
        if (IS_ALBUM_PAGE || feedOpen || pickerActive) return;

        stopCardPreview();
        const myToken = ++previewToken;

        if (window.getComputedStyle(container).position === 'static') {
            container.style.position = 'relative';
        }

        activePreviewContainer = container;
        previewStartScrollY = window.scrollY;
        container.classList.add('ef-preview-active');
        const previewCard = meta?.card || container.closest('.album, div[id^="album-"]');
        if (previewCard) startTitleMarquee(previewCard);

        const wrap = document.createElement('div');
        wrap.className = 'ef-preview-wrap';
        wrap.innerHTML = `<div class="ef-preview-status">⏳ 預覽載入中 · 再點開啟</div>`;
        container.appendChild(wrap);
        activePreviewWrap = wrap;

        let targetVideo = getCachedFirstVerticalVideo(meta);

        // 若背景深度掃描還沒掃到這篇，當下優先抓一次
        if (!targetVideo) {
            try {
                const qIdx = scanQueue.findIndex((j) => j.albumUrl === meta.albumUrl);
                if (qIdx !== -1) scanQueue.splice(qIdx, 1);

                if (inFlightScans.has(meta.albumUrl)) {
                    await inFlightScans.get(meta.albumUrl);
                } else {
                    await inspectAlbumVerticalVideos({ ...meta, priority: true });
                }
            } catch (_) {}

            if (myToken !== previewToken || !wrap.isConnected) return;
            targetVideo = getCachedFirstVerticalVideo(meta);
        }

        if (myToken !== previewToken || !wrap.isConnected) return;

        if (!targetVideo || !targetVideo.src) {
            const statusEl = wrap.querySelector('.ef-preview-status');
            if (statusEl) statusEl.textContent = '無可預覽影片 · 再點開啟';
            return;
        }

        const video = document.createElement('video');
        video.className = 'ef-preview-video';
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.preload = 'auto';
        if (targetVideo.poster) video.poster = targetVideo.poster;
        video.src = targetVideo.src;

        const statusEl = wrap.querySelector('.ef-preview-status');
        video.addEventListener('playing', () => {
            if (statusEl) statusEl.textContent = '🔇 預覽中 · 再點開啟';
        });
        video.addEventListener('error', () => {
            if (statusEl) statusEl.textContent = '預覽失敗 · 再點開啟';
        });

        wrap.prepend(video);
        video.play().catch(() => {});
    }

    function attachCardPreview(card, meta) {
        if (IS_ALBUM_PAGE) return;
        const container = card.querySelector('.ef-cover-box') || card.querySelector('.album-thumbnail-container') || card;
        if (container.dataset.efPreviewBound === '1') return;
        container.dataset.efPreviewBound = '1';

        // 封面第 1 下點擊：靜音預覽；第 2 下點擊：放行打開相簿內容
        container.addEventListener(
            'click',
            (e) => {
                if (feedOpen || pickerActive) return;
                if (e.target && e.target.closest && e.target.closest('.ef-card-play-btn')) return;

                if (activePreviewContainer !== container) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    startCardPreview(container, meta);
                    return;
                }

                // 已經在預覽中 → 不攔截，直接打開相簿（延遲釋放預覽資源以防開新分頁繼續播放）
                setTimeout(stopCardPreview, 150);
            },
            true
        );

        // 電腦滑鼠仍保留懸停自動預覽（僅限真實滑鼠，不會干擾手機觸控）
        container.addEventListener('pointerenter', (e) => {
            if (e.pointerType !== 'mouse' || feedOpen || pickerActive) return;
            if (activePreviewContainer === container) return;
            clearTimeout(activePreviewTimer);
            activePreviewTimer = setTimeout(() => {
                startCardPreview(container, meta);
            }, 350);
        });

        container.addEventListener('pointerleave', (e) => {
            if (e.pointerType !== 'mouse') return;
            clearTimeout(activePreviewTimer);
            if (activePreviewContainer === container) {
                stopCardPreview();
            }
        });
    }

    // ==================== 11. 視覺化「點選隱藏」工具 ====================
    let pickerActive = false;
    let pickerLockedEl = null;
    let pickerHistoryStack = [];

    function generateSmartSelector(el) {
        if (!el || el.nodeType !== 1) return '';

        if (el.id && !/^album-|^ef-/i.test(el.id)) {
            const idSel = `#${cssEscapeSafe(el.id)}`;
            try {
                if (document.querySelectorAll(idSel).length === 1) return idSel;
            } catch (_) {}
        }

        if (el.hasAttribute('data-zoneid')) {
            return `${el.tagName.toLowerCase()}[data-zoneid="${cssEscapeSafe(el.getAttribute('data-zoneid'))}"]`;
        }
        if (el.tagName === 'IFRAME' && el.getAttribute('src')) {
            try {
                const host = new URL(el.getAttribute('src'), location.href).hostname;
                if (host && host !== location.hostname) {
                    return `iframe[src*="${cssEscapeSafe(host)}"]`;
                }
            } catch (_) {}
        }

        const cleanClasses = Array.from(el.classList || []).filter(
            (c) => c && !/^ef-|^active$|^open$|^show$|^hidden$|^lazyload/i.test(c)
        );
        if (cleanClasses.length > 0) {
            const classSel = `${el.tagName.toLowerCase()}.${cleanClasses.slice(0, 3).map(cssEscapeSafe).join('.')}`;
            try {
                const count = document.querySelectorAll(classSel).length;
                if (count >= 1 && count <= 8) return classSel;
            } catch (_) {}
        }

        const pathParts = [];
        let cur = el;
        let depth = 0;
        while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 5) {
            if (cur.id && !/^album-|^ef-/i.test(cur.id)) {
                pathParts.unshift(`#${cssEscapeSafe(cur.id)}`);
                break;
            }
            const tag = cur.tagName.toLowerCase();
            const parent = cur.parentElement;
            if (!parent) {
                pathParts.unshift(tag);
                break;
            }
            const sameTagSiblings = Array.from(parent.children).filter((ch) => ch.tagName === cur.tagName);
            if (sameTagSiblings.length > 1) {
                const idx = sameTagSiblings.indexOf(cur) + 1;
                pathParts.unshift(`${tag}:nth-of-type(${idx})`);
            } else {
                pathParts.unshift(tag);
            }
            cur = parent;
            depth++;
        }
        return pathParts.join(' > ');
    }

    function isForbiddenPickerTarget(el) {
        if (!el || el.nodeType !== 1) return true;
        if (el === document.body || el === document.documentElement) return true;
        if (isOurUiElement(el)) return true;
        if (el.id === 'albums' || el.querySelector('#albums, .media-group')) return true;
        return false;
    }

    function positionHighlightBox(el, locked = false) {
        const box = document.getElementById('ef-picker-highlight');
        if (!box) return;
        if (!el || !el.isConnected) {
            box.style.display = 'none';
            return;
        }
        const rect = el.getBoundingClientRect();
        box.style.display = 'block';
        box.style.left = `${rect.left}px`;
        box.style.top = `${rect.top}px`;
        box.style.width = `${Math.max(rect.width, 4)}px`;
        box.style.height = `${Math.max(rect.height, 4)}px`;
        box.classList.toggle('locked', locked);
    }

    function updatePickerBarUI() {
        const info = document.getElementById('ef-picker-info');
        const btnParent = document.getElementById('ef-pk-parent');
        const btnChild = document.getElementById('ef-pk-child');
        const btnConfirm = document.getElementById('ef-pk-confirm');
        const btnUndo = document.getElementById('ef-pk-undo');
        const btnManage = document.getElementById('ef-pk-manage');
        if (!info) return;

        if (btnManage) btnManage.textContent = `📋 規則 (${customHiddenSelectors.length})`;
        if (btnUndo) btnUndo.disabled = customHiddenSelectors.length === 0;

        if (!pickerLockedEl) {
            info.textContent = '🎯 請點擊頁面上想隱藏的廣告或區塊（點選後可調整範圍再確認隱藏）';
            if (btnParent) btnParent.disabled = true;
            if (btnChild) btnChild.disabled = true;
            if (btnConfirm) btnConfirm.disabled = true;
            return;
        }

        const rect = pickerLockedEl.getBoundingClientRect();
        const sel = generateSmartSelector(pickerLockedEl);
        info.textContent = `已選中 (${Math.round(rect.width)}×${Math.round(rect.height)})：${sel}`;
        if (btnParent) btnParent.disabled = isForbiddenPickerTarget(pickerLockedEl.parentElement);
        if (btnChild) btnChild.disabled = pickerHistoryStack.length === 0;
        if (btnConfirm) btnConfirm.disabled = false;
    }

    function createPickerUI() {
        if (document.getElementById('ef-picker-bar') || !document.body) return;

        const highlight = document.createElement('div');
        highlight.id = 'ef-picker-highlight';
        document.body.appendChild(highlight);

        const bar = document.createElement('div');
        bar.id = 'ef-picker-bar';
        bar.innerHTML = `
            <div id="ef-picker-drag-handle" title="按住此處拖曳移動工具列">
                <span>⠿ 按住拖曳移動</span>
                <button id="ef-pk-flip" class="ef-small-btn" type="button" style="padding:3px 9px;font-size:11px;">⇅ 移到底部</button>
            </div>
            <div id="ef-picker-info"></div>
            <div id="ef-picker-actions">
                <button id="ef-pk-confirm" class="ef-small-btn success" type="button" disabled>🙈 隱藏此區塊</button>
                <button id="ef-pk-parent" class="ef-small-btn" type="button" disabled>⬆️ 擴大一層</button>
                <button id="ef-pk-child" class="ef-small-btn" type="button" disabled>⬇️ 縮小一層</button>
                <button id="ef-pk-undo" class="ef-small-btn" type="button">↩️ 復原上一筆</button>
                <button id="ef-pk-manage" class="ef-small-btn" type="button">📋 規則 (0)</button>
                <button id="ef-pk-exit" class="ef-small-btn danger" type="button">✕ 結束</button>
            </div>
        `;
        document.body.appendChild(bar);

        const flipBtn = bar.querySelector('#ef-pk-flip');

        const updateFlipLabel = () => {
            if (!flipBtn) return;
            const rect = bar.getBoundingClientRect();
            const isInLowerHalf = rect.top + rect.height / 2 > window.innerHeight / 2;
            flipBtn.textContent = isInLowerHalf ? '⇅ 移到頂部' : '⇅ 移到底部';
        };

        const setBarPosition = (left, top) => {
            const rect = bar.getBoundingClientRect();
            const margin = 8;
            const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
            const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
            const clampedLeft = Math.max(margin, Math.min(left, maxLeft));
            const clampedTop = Math.max(margin, Math.min(top, maxTop));

            bar.style.transform = 'none';
            bar.style.bottom = 'auto';
            bar.style.right = 'auto';
            bar.style.left = `${Math.round(clampedLeft)}px`;
            bar.style.top = `${Math.round(clampedTop)}px`;
            bar.dataset.efPositioned = '1';
            updateFlipLabel();
        };

        // 視窗縮放或手機旋轉時，確保工具列維持在可視範圍內
        window.addEventListener('resize', () => {
            if (bar.classList.contains('open') && bar.dataset.efPositioned === '1') {
                const rect = bar.getBoundingClientRect();
                setBarPosition(rect.left, rect.top);
            }
        });

        // 一鍵快速切換停靠頂部／底部
        flipBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const rect = bar.getBoundingClientRect();
            const isInLowerHalf = rect.top + rect.height / 2 > window.innerHeight / 2;
            const centeredLeft = (window.innerWidth - rect.width) / 2;
            const targetTop = isInLowerHalf ? 12 : (window.innerHeight - rect.height - 16);
            setBarPosition(centeredLeft, targetTop);
        });

        // 自由拖曳（手把區、提示文字區及非按鈕空白處皆可按住拖曳）
        let dragging = false;
        let dragPointerId = null;
        let dragStartX = 0;
        let dragStartY = 0;
        let dragOriginLeft = 0;
        let dragOriginTop = 0;

        bar.addEventListener('pointerdown', (e) => {
            if (e.target && e.target.closest && e.target.closest('button')) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;

            const rect = bar.getBoundingClientRect();
            dragging = true;
            dragPointerId = e.pointerId;
            dragStartX = e.clientX;
            dragStartY = e.clientY;
            dragOriginLeft = rect.left;
            dragOriginTop = rect.top;

            bar.classList.add('dragging');
            setBarPosition(dragOriginLeft, dragOriginTop);
            try { bar.setPointerCapture(e.pointerId); } catch (_) {}
            e.preventDefault();
            e.stopPropagation();
        });

        bar.addEventListener('pointermove', (e) => {
            if (!dragging || e.pointerId !== dragPointerId) return;
            const dx = e.clientX - dragStartX;
            const dy = e.clientY - dragStartY;
            setBarPosition(dragOriginLeft + dx, dragOriginTop + dy);
            e.preventDefault();
            e.stopPropagation();
        });

        const endDrag = (e) => {
            if (!dragging || (dragPointerId !== null && e.pointerId !== dragPointerId)) return;
            dragging = false;
            bar.classList.remove('dragging');
            try { bar.releasePointerCapture(dragPointerId); } catch (_) {}
            dragPointerId = null;
        };
        bar.addEventListener('pointerup', endDrag);
        bar.addEventListener('pointercancel', endDrag);

        bar.querySelector('#ef-pk-parent').addEventListener('click', () => {
            if (!pickerLockedEl || isForbiddenPickerTarget(pickerLockedEl.parentElement)) return;
            pickerHistoryStack.push(pickerLockedEl);
            pickerLockedEl = pickerLockedEl.parentElement;
            positionHighlightBox(pickerLockedEl, true);
            updatePickerBarUI();
        });

        bar.querySelector('#ef-pk-child').addEventListener('click', () => {
            if (pickerHistoryStack.length === 0) return;
            pickerLockedEl = pickerHistoryStack.pop();
            positionHighlightBox(pickerLockedEl, true);
            updatePickerBarUI();
        });

        bar.querySelector('#ef-pk-confirm').addEventListener('click', () => {
            if (!pickerLockedEl) return;
            const sel = generateSmartSelector(pickerLockedEl);
            if (!sel) {
                showToast('無法產生該元素的隱藏規則');
                return;
            }
            if (!customHiddenSelectors.includes(sel)) {
                customHiddenSelectors.push(sel);
                saveCustomHiddenSelectors();
                updateStats();
            }
            pickerLockedEl = null;
            pickerHistoryStack = [];
            positionHighlightBox(null);
            updatePickerBarUI();
            showToast('✅ 已永久隱藏此區塊');
        });

        bar.querySelector('#ef-pk-undo').addEventListener('click', () => {
            if (customHiddenSelectors.length === 0) return;
            customHiddenSelectors.pop();
            saveCustomHiddenSelectors();
            updateStats();
            updatePickerBarUI();
            showToast('↩️ 已復原上一筆隱藏規則');
        });

        bar.querySelector('#ef-pk-manage').addEventListener('click', () => {
            openHiddenRulesModal();
        });

        bar.querySelector('#ef-pk-exit').addEventListener('click', stopElementPicker);
    }

    function onPickerMouseMove(e) {
        if (!pickerActive || pickerLockedEl) return;
        const target = e.target;
        if (isForbiddenPickerTarget(target)) {
            positionHighlightBox(null);
            return;
        }
        positionHighlightBox(target, false);
    }

    function onPickerClick(e) {
        if (!pickerActive) return;
        if (isOurUiElement(e.target)) return;

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        if (isForbiddenPickerTarget(e.target)) {
            showToast('此為主內容區或保護區域，無法直接隱藏');
            return;
        }

        pickerLockedEl = e.target;
        pickerHistoryStack = [];
        positionHighlightBox(pickerLockedEl, true);
        updatePickerBarUI();
    }

    function onPickerScrollResize() {
        if (pickerActive && pickerLockedEl) {
            positionHighlightBox(pickerLockedEl, true);
        }
    }

    function onPickerKeydown(e) {
        if (pickerActive && e.key === 'Escape') {
            stopElementPicker();
        }
    }

    function startElementPicker() {
        if (feedOpen) closeFeedMode();
        createPickerUI();
        pickerActive = true;
        pickerLockedEl = null;
        pickerHistoryStack = [];

        const panel = document.getElementById('ef-panel');
        if (panel) panel.style.display = 'none';

        document.getElementById('ef-picker-bar')?.classList.add('open');
        positionHighlightBox(null);
        updatePickerBarUI();

        document.addEventListener('mousemove', onPickerMouseMove, true);
        document.addEventListener('click', onPickerClick, true);
        window.addEventListener('scroll', onPickerScrollResize, { passive: true });
        window.addEventListener('resize', onPickerScrollResize, { passive: true });
        window.addEventListener('keydown', onPickerKeydown, true);
    }

    function stopElementPicker() {
        pickerActive = false;
        pickerLockedEl = null;
        pickerHistoryStack = [];

        document.getElementById('ef-picker-bar')?.classList.remove('open');
        positionHighlightBox(null);

        const panel = document.getElementById('ef-panel');
        if (panel) panel.style.display = '';

        document.removeEventListener('mousemove', onPickerMouseMove, true);
        document.removeEventListener('click', onPickerClick, true);
        window.removeEventListener('scroll', onPickerScrollResize);
        window.removeEventListener('resize', onPickerScrollResize);
        window.removeEventListener('keydown', onPickerKeydown, true);
    }

    function createHiddenRulesModal() {
        if (document.getElementById('ef-hidden-rules-modal') || !document.body) return;
        const modal = document.createElement('div');
        modal.id = 'ef-hidden-rules-modal';
        modal.className = 'ef-modal-backdrop';
        modal.innerHTML = `
            <div class="ef-modal-card">
                <div class="ef-modal-head">
                    <span id="ef-hidden-rules-title">🎯 自訂隱藏元件規則</span>
                    <button id="ef-hr-close" class="ef-small-btn" type="button">✕ 關閉</button>
                </div>
                <div class="ef-modal-tools">
                    <button id="ef-hr-start-picker" class="ef-small-btn primary" type="button">🎯 開始點選畫面元素</button>
                    <button id="ef-hr-clear" class="ef-small-btn danger" type="button">🗑️ 清空所有規則</button>
                </div>
                <div id="ef-hr-list" class="ef-modal-body"></div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeHiddenRulesModal();
        });
        modal.querySelector('#ef-hr-close').addEventListener('click', closeHiddenRulesModal);
        modal.querySelector('#ef-hr-start-picker').addEventListener('click', () => {
            closeHiddenRulesModal();
            startElementPicker();
        });
        modal.querySelector('#ef-hr-clear').addEventListener('click', () => {
            if (customHiddenSelectors.length === 0) return;
            if (!window.confirm(`確定要清空全部 ${customHiddenSelectors.length} 條自訂隱藏規則嗎？`)) return;
            customHiddenSelectors = [];
            saveCustomHiddenSelectors();
            updateStats();
            updatePickerBarUI();
            renderHiddenRulesList();
            showToast('已清空所有自訂隱藏規則');
        });
    }

    function renderHiddenRulesList() {
        const listEl = document.getElementById('ef-hr-list');
        const titleEl = document.getElementById('ef-hidden-rules-title');
        if (!listEl) return;
        if (titleEl) titleEl.textContent = `🎯 自訂隱藏元件規則 (${customHiddenSelectors.length})`;

        if (customHiddenSelectors.length === 0) {
            listEl.innerHTML = `<div style="text-align:center;color:#9ca3af;padding:28px 12px;">尚未設定自訂隱藏規則。<br>點擊上方「開始點選畫面元素」即可選取並隱藏任意廣告或干擾區塊。</div>`;
            return;
        }

        listEl.innerHTML = '';
        customHiddenSelectors.forEach((sel, idx) => {
            const row = document.createElement('div');
            row.className = 'ef-rule-row';
            row.innerHTML = `
                <code>${escapeHtml(sel)}</code>
                <button class="ef-small-btn danger" type="button">移除</button>
            `;
            row.querySelector('button').addEventListener('click', () => {
                customHiddenSelectors.splice(idx, 1);
                saveCustomHiddenSelectors();
                updateStats();
                updatePickerBarUI();
                renderHiddenRulesList();
                showToast('已移除規則並恢復顯示');
            });
            listEl.appendChild(row);
        });
    }

    function openHiddenRulesModal() {
        createHiddenRulesModal();
        renderHiddenRulesList();
        document.getElementById('ef-hidden-rules-modal')?.classList.add('open');
    }

    function closeHiddenRulesModal() {
        document.getElementById('ef-hidden-rules-modal')?.classList.remove('open');
    }

    // ==================== 12. 黑名單管理彈窗 ====================
    function createBlacklistModal() {
        if (document.getElementById('ef-blacklist-modal') || !document.body) return;
        const modal = document.createElement('div');
        modal.id = 'ef-blacklist-modal';
        modal.className = 'ef-modal-backdrop';
        modal.innerHTML = `
            <div class="ef-modal-card">
                <div class="ef-modal-head">
                    <span id="ef-bl-title">🚫 黑名單管理</span>
                    <button id="ef-bl-close" class="ef-small-btn" type="button">✕ 關閉</button>
                </div>
                <div class="ef-modal-body">
                    <div>
                        <div class="ef-section-title">🔤 標題關鍵字黑名單（不分大小寫，可用逗號一次輸入多個）</div>
                        <div class="ef-input-row">
                            <input id="ef-bl-kw-input" class="ef-text-input" type="text" placeholder="輸入不想看到的標題關鍵字...">
                            <button id="ef-bl-kw-add" class="ef-small-btn primary" type="button">新增</button>
                        </div>
                        <div id="ef-bl-kw-list" class="ef-chip-list"></div>
                    </div>
                    <div style="border-top:1px solid rgba(255,255,255,0.1);padding-top:12px;">
                        <div class="ef-section-title">👤 封鎖作者名單（亦可在抖音模式右側點 🚫 一鍵封鎖）</div>
                        <div class="ef-input-row">
                            <input id="ef-bl-author-input" class="ef-text-input" type="text" placeholder="輸入作者名稱...">
                            <button id="ef-bl-author-add" class="ef-small-btn primary" type="button">封鎖</button>
                        </div>
                        <div id="ef-bl-author-list" class="ef-chip-list"></div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeBlacklistModal();
        });
        modal.querySelector('#ef-bl-close').addEventListener('click', closeBlacklistModal);

        const kwInput = modal.querySelector('#ef-bl-kw-input');
        const addKw = () => {
            if (!kwInput.value.trim()) return;
            addBlockedKeywords(kwInput.value);
            kwInput.value = '';
        };
        modal.querySelector('#ef-bl-kw-add').addEventListener('click', addKw);
        kwInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') addKw();
        });

        const authorInput = modal.querySelector('#ef-bl-author-input');
        const addAuth = () => {
            if (!authorInput.value.trim()) return;
            if (blockAuthor(authorInput.value)) {
                authorInput.value = '';
                renderBlacklistModal();
            }
        };
        modal.querySelector('#ef-bl-author-add').addEventListener('click', addAuth);
        authorInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') addAuth();
        });
    }

    function renderBlacklistModal() {
        const titleEl = document.getElementById('ef-bl-title');
        const kwListEl = document.getElementById('ef-bl-kw-list');
        const authListEl = document.getElementById('ef-bl-author-list');
        if (!kwListEl || !authListEl) return;

        const total = blockedAuthors.length + blockedKeywords.length;
        if (titleEl) titleEl.textContent = `🚫 黑名單管理 (${total})`;

        if (blockedKeywords.length === 0) {
            kwListEl.innerHTML = `<span style="font-size:12px;color:#9ca3af;">目前沒有封鎖關鍵字</span>`;
        } else {
            kwListEl.innerHTML = '';
            blockedKeywords.forEach((kw, idx) => {
                const chip = document.createElement('span');
                chip.className = 'ef-chip';
                chip.innerHTML = `<span>${escapeHtml(kw)}</span><button type="button" title="移除">✕</button>`;
                chip.querySelector('button').addEventListener('click', () => {
                    blockedKeywords.splice(idx, 1);
                    saveBlocklists();
                    syncBlocklistEffects();
                    renderBlacklistModal();
                    showToast(`已解除關鍵字「${kw}」`);
                });
                kwListEl.appendChild(chip);
            });
        }

        if (blockedAuthors.length === 0) {
            authListEl.innerHTML = `<span style="font-size:12px;color:#9ca3af;">目前沒有封鎖作者</span>`;
        } else {
            authListEl.innerHTML = '';
            blockedAuthors.forEach((author, idx) => {
                const chip = document.createElement('span');
                chip.className = 'ef-chip';
                chip.innerHTML = `<span>@${escapeHtml(author)}</span><button type="button" title="解除封鎖">✕</button>`;
                chip.querySelector('button').addEventListener('click', () => {
                    blockedAuthors.splice(idx, 1);
                    saveBlocklists();
                    syncBlocklistEffects();
                    renderBlacklistModal();
                    showToast(`已解除封鎖 @${author}`);
                });
                authListEl.appendChild(chip);
            });
        }
    }

    function openBlacklistModal() {
        createBlacklistModal();
        createFollowModal();
        const modal = document.getElementById('ef-blacklist-modal');
        const host = getFullscreenElement() || document.body;
        if (modal && host && modal.parentElement !== host) {
            host.appendChild(modal);
        }
        renderBlacklistModal();
        modal?.classList.add('open');
    }

    function closeBlacklistModal() {
        document.getElementById('ef-blacklist-modal')?.classList.remove('open');
    }

    // ==================== 12.5 追蹤作者管理與更新檢查彈窗 ====================
    let isCheckingFollowUpdates = false;

    function createFollowModal() {
        if (document.getElementById('ef-follow-modal') || !document.body) return;
        const modal = document.createElement('div');
        modal.id = 'ef-follow-modal';
        modal.className = 'ef-modal-backdrop';
        modal.innerHTML = `
            <div class="ef-modal-card">
                <div class="ef-modal-head">
                    <span id="ef-fl-title">⭐ 追蹤作者列表</span>
                    <button id="ef-fl-close" class="ef-small-btn" type="button">✕ 關閉</button>
                </div>
                <div class="ef-modal-tools">
                    <button id="ef-fl-check-updates" class="ef-small-btn primary" type="button">🔄 檢查作者新相簿</button>
                    <button id="ef-fl-clear-new" class="ef-small-btn" type="button">✓ 全部標為已讀</button>
                </div>
                <div class="ef-modal-body">
                    <div class="ef-input-row">
                        <input id="ef-fl-input" class="ef-text-input" type="text" placeholder="輸入作者名稱（例如：username）...">
                        <button id="ef-fl-add" class="ef-small-btn primary" type="button">＋ 追蹤</button>
                    </div>
                    <div id="ef-fl-list" style="display:flex;flex-direction:column;gap:8px;"></div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeFollowModal();
        });
        modal.querySelector('#ef-fl-close').addEventListener('click', closeFollowModal);

        const input = modal.querySelector('#ef-fl-input');
        const addHandler = () => {
            const name = input.value.replace(/^@+/, '').trim();
            if (!name) return;
            if (!isAuthorFollowed(name)) {
                toggleFollowAuthor(name, buildAuthorProfileUrl(name));
            } else {
                showToast(`@${name} 已在追蹤名單中`);
            }
            input.value = '';
            renderFollowModal();
        };
        modal.querySelector('#ef-fl-add').addEventListener('click', addHandler);
        input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') addHandler();
        });

        modal.querySelector('#ef-fl-check-updates').addEventListener('click', checkFollowedAuthorsUpdates);
        modal.querySelector('#ef-fl-clear-new').addEventListener('click', () => {
            let changed = false;
            followedAuthors.forEach((a) => {
                if (a.hasNew) {
                    a.hasNew = false;
                    changed = true;
                }
            });
            if (changed) {
                saveFollowedAuthors();
                renderFollowModal();
                showToast('✓ 已清除所有新相簿提醒');
            }
        });
    }

    async function checkFollowedAuthorsUpdates() {
        if (isCheckingFollowUpdates) return;
        if (followedAuthors.length === 0) {
            showToast('追蹤名單目前是空的');
            return;
        }
        isCheckingFollowUpdates = true;
        const btn = document.getElementById('ef-fl-check-updates');
        if (btn) {
            btn.disabled = true;
            btn.textContent = '⏳ 檢查更新中...';
        }

        let newCount = 0;
        let checked = 0;
        try {
            for (const author of followedAuthors) {
                const profileUrl = author.url || buildAuthorProfileUrl(author.name);
                if (!profileUrl) continue;
                try {
                    const res = await fetch(profileUrl, { credentials: 'same-origin' });
                    if (res.status === 429) {
                        showToast('⚠️ 檢查過快遭網站限速，已暫停剩餘項目');
                        break;
                    }
                    if (res.ok) {
                        const html = await res.text();
                        const doc = new DOMParser().parseFromString(html, 'text/html');
                        const firstLink = doc.querySelector('.album a.album-link, .album a[href*="/a/"], div[id^="album-"] a[href*="/a/"]');
                        const rawHref = firstLink?.getAttribute('href') || '';
                        let latestId = '';
                        if (rawHref) {
                            try {
                                latestId = new URL(rawHref, profileUrl).pathname;
                            } catch (_) {}
                        }
                        if (latestId) {
                            if (author.lastAlbumId && author.lastAlbumId !== latestId) {
                                author.hasNew = true;
                                newCount++;
                            }
                            author.lastAlbumId = latestId;
                        }
                        author.lastCheckedAt = Date.now();
                        checked++;
                    }
                } catch (_) {}

                if (btn) btn.textContent = `⏳ 檢查中 (${checked}/${followedAuthors.length})...`;
                await new Promise((r) => setTimeout(r, 350));
            }
            saveFollowedAuthors();
            renderFollowModal();
            showToast(newCount > 0 ? `🆕 發現 ${newCount} 位作者有新相簿！` : `✅ 已檢查 ${checked} 位作者，目前皆為最新`);
        } finally {
            isCheckingFollowUpdates = false;
            if (btn) {
                btn.disabled = false;
                btn.textContent = '🔄 檢查作者新相簿';
            }
        }
    }

    function renderFollowModal() {
        const titleEl = document.getElementById('ef-fl-title');
        const listEl = document.getElementById('ef-fl-list');
        if (!listEl) return;

        const newCnt = followedAuthors.filter((a) => a.hasNew).length;
        if (titleEl) {
            titleEl.textContent = newCnt > 0
                ? `⭐ 追蹤作者列表 (${followedAuthors.length}｜${newCnt} 有更新)`
                : `⭐ 追蹤作者列表 (${followedAuthors.length})`;
        }

        if (followedAuthors.length === 0) {
            listEl.innerHTML = `<div style="text-align:center;color:#9ca3af;padding:30px 12px;">尚未追蹤任何作者。<br>可在抖音模式點作者旁的「＋ 追蹤」，或在上方輸入作者名稱加入。</div>`;
            return;
        }

        listEl.innerHTML = '';
        // 有新相簿的排在最前面
        const sorted = [...followedAuthors].sort((a, b) => (b.hasNew ? 1 : 0) - (a.hasNew ? 1 : 0) || (b.addedAt || 0) - (a.addedAt || 0));

        sorted.forEach((author) => {
            const row = document.createElement('div');
            row.className = 'ef-fav-item';
            const profileUrl = author.url || buildAuthorProfileUrl(author.name);
            const checkedHint = author.lastCheckedAt
                ? `上次檢查：${formatRelativeTime(author.lastCheckedAt)}`
                : '尚未檢查更新';

            row.innerHTML = `
                <div class="ef-fav-info">
                    <div class="ef-fav-title">
                        @${escapeHtml(author.name)}
                        ${author.hasNew ? '<span class="ef-follow-new-badge">NEW</span>' : ''}
                    </div>
                    <div class="ef-fav-meta">${escapeHtml(checkedHint)}</div>
                </div>
                <div class="ef-fav-item-actions">
                    <button class="ef-small-btn primary ef-fl-binge" type="button">🎬 追片</button>
                    <a class="ef-small-btn" href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener" style="text-decoration:none;">🔗</a>
                    <button class="ef-small-btn danger ef-fl-del" type="button" title="取消追蹤">✕</button>
                </div>
            `;

            const startBinge = () => {
                if (author.hasNew) {
                    author.hasNew = false;
                    saveFollowedAuthors();
                }
                closeFollowModal();
                if (!feedOpen) {
                    openFeedMode('explore', 0);
                }
                openAuthorFeed(author.name, profileUrl);
            };

            row.querySelector('.ef-fl-binge').addEventListener('click', (e) => {
                e.stopPropagation();
                startBinge();
            });
            row.querySelector('.ef-fav-info').addEventListener('click', startBinge);
            row.querySelector('.ef-fl-del').addEventListener('click', (e) => {
                e.stopPropagation();
                toggleFollowAuthor(author.name);
            });
            listEl.appendChild(row);
        });
    }

    function openFollowModal() {
        createFollowModal();
        const modal = document.getElementById('ef-follow-modal');
        const host = getFullscreenElement() || document.body;
        if (modal && host && modal.parentElement !== host) {
            host.appendChild(modal);
        }
        renderFollowModal();
        modal?.classList.add('open');
    }

    function closeFollowModal() {
        document.getElementById('ef-follow-modal')?.classList.remove('open');
    }

    // ==================== 12.8 本機 AI 畫面關鍵字偵測引擎（Transformers.js CLIP） ====================
    const AI_ZH_TO_EN = {
        '眼鏡': 'person wearing glasses',
        '墨鏡': 'person wearing sunglasses',
        '黑絲': 'black stockings',
        '白絲': 'white stockings',
        '絲襪': 'stockings',
        '網襪': 'fishnet stockings',
        '制服': 'school uniform',
        '水手服': 'sailor uniform',
        '女僕': 'maid outfit',
        '兔女郎': 'bunny girl costume',
        '泳裝': 'swimsuit',
        '比基尼': 'bikini',
        '內衣': 'lingerie',
        '睡衣': 'pajamas',
        '旗袍': 'cheongsam dress',
        '和服': 'kimono',
        '運動': 'sportswear',
        '瑜珈': 'yoga pants',
        '高跟鞋': 'high heels',
        '戶外': 'outdoors',
        '街頭': 'street outdoors',
        '海邊': 'beach',
        '車內': 'inside a car',
        '浴室': 'bathroom shower',
        '鏡子': 'mirror selfie',
        '臥室': 'bedroom',
        '床上': 'on a bed',
        '沙發': 'on a sofa',
        '辦公室': 'office',
        '健身房': 'gym',
        '紋身': 'tattoo on skin',
        '刺青': 'tattoo on skin',
        '貓耳': 'cat ears headband',
        '雙馬尾': 'pigtails hairstyle',
        '短髮': 'short hair',
        '長髮': 'long hair',
        '金髮': 'blonde hair',
        '黑髮': 'black hair',
        '口罩': 'wearing a face mask',
        '自拍': 'selfie',
    };

    const AI_PRESET_TAGS = ['眼鏡', '黑絲', '白絲', '制服', '泳裝', '戶外', '車內', '浴室', '鏡子', '紋身', '貓耳', '高跟鞋'];
    const AI_CONTRAST_LABELS = ['a plain normal photo', 'an empty background', 'a blurry dark scene'];

    let aiClassifier = null;
    let aiLoadingModel = false;
    let aiScanning = false;
    let aiStopRequested = false;
    let aiScannedCount = 0;
    let aiTotalCount = 0;
    let aiMatchedCount = 0;
    const aiResultCache = new Map(); // key: `${keywordsKey}||${imgUrl}` -> { matched, label, score }
    const aiMatchedAlbumKeys = new Set();

    function parseAiKeywordList(raw) {
        return String(raw || '')
            .split(/[,，、\n]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 12);
    }

    function translateAiKeywordToPrompt(kw) {
        const clean = String(kw || '').trim();
        const mapped = AI_ZH_TO_EN[clean];
        return mapped ? `a photo of ${mapped}` : `a photo of ${clean}`;
    }

    function updateAiStatusUI(msg, progressPct = null) {
        const statusEl = document.getElementById('ef-ai-status');
        const fillEl = document.getElementById('ef-ai-progress-fill');
        const runBtn = document.getElementById('ef-ai-run-btn');
        const stopBtn = document.getElementById('ef-ai-stop-btn');
        if (statusEl && msg !== null) statusEl.textContent = msg;
        if (fillEl && progressPct !== null) {
            fillEl.style.width = `${Math.max(0, Math.min(100, progressPct))}%`;
        }
        if (runBtn) {
            runBtn.disabled = aiLoadingModel || aiScanning;
            runBtn.textContent = aiLoadingModel
                ? '⏳ 下載／載入模型中...'
                : (aiScanning ? '🔍 掃描中...' : '🚀 開始掃描目前頁面封面');
        }
        if (stopBtn) {
            stopBtn.style.display = aiScanning ? 'inline-block' : 'none';
        }
    }

    async function ensureAiClassifierLoaded() {
        if (aiClassifier) return aiClassifier;
        if (aiLoadingModel) return null;
        aiLoadingModel = true;
        updateAiStatusUI('⏳ 首次載入本機 AI 視覺模型（約 150MB，載完會自動快取）...', 5);

        try {
            const transformers = await import('https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2');
            if (transformers.env) {
                transformers.env.allowLocalModels = false;
                transformers.env.useBrowserCache = true;
            }
            aiClassifier = await transformers.pipeline(
                'zero-shot-image-classification',
                'Xenova/clip-vit-base-patch32',
                {
                    quantized: true,
                    progress_callback: (p) => {
                        if (p && typeof p.progress === 'number') {
                            const pct = Math.round(p.progress);
                            updateAiStatusUI(`⏳ 下載模型檔案：${p.file || 'CLIP'} (${pct}%)`, pct);
                        }
                    },
                }
            );
            updateAiStatusUI('✅ 本機 AI 模型已就緒！', 100);
            return aiClassifier;
        } catch (err) {
            updateAiStatusUI(`❌ 模型載入失敗：${err?.message || err}`, 0);
            showToast('❌ AI 模型載入失敗，請確認網路或瀏覽器支援 WASM');
            return null;
        } finally {
            aiLoadingModel = false;
            updateAiStatusUI(null);
        }
    }

    function fetchImageAsBlobUrl(imgUrl) {
        return new Promise((resolve, reject) => {
            if (!imgUrl) {
                reject(new Error('empty url'));
                return;
            }
            if (typeof GM_xmlhttpRequest !== 'function') {
                resolve({ url: imgUrl, revoke: false });
                return;
            }
            GM_xmlhttpRequest({
                method: 'GET',
                url: imgUrl,
                responseType: 'blob',
                timeout: 15000,
                onload: (res) => {
                    if (res.status >= 200 && res.status < 300 && res.response) {
                        const blobUrl = URL.createObjectURL(res.response);
                        resolve({ url: blobUrl, revoke: true });
                    } else {
                        reject(new Error(`HTTP ${res.status}`));
                    }
                },
                onerror: () => reject(new Error('network error')),
                ontimeout: () => reject(new Error('timeout')),
            });
        });
    }

    function setCardAiBadge(card, result) {
        if (!card) return;
        const container = card.querySelector('.album-thumbnail-container') || card;
        let badge = container.querySelector('.ef-ai-badge');
        if (!result || !result.matched) {
            card.dataset.efAiMatched = '';
            card.classList.remove('ef-ai-matched-card');
            if (badge) badge.remove();
            return;
        }
        card.dataset.efAiMatched = '1';
        card.classList.add('ef-ai-matched-card');
        if (!badge) {
            if (window.getComputedStyle(container).position === 'static') {
                container.style.position = 'relative';
            }
            badge = document.createElement('div');
            badge.className = 'ef-ai-badge';
            container.appendChild(badge);
        }
        badge.textContent = `🎯 ${result.label} ${Math.round(result.score * 100)}%`;
    }

    function clearAllAiBadges() {
        aiMatchedAlbumKeys.clear();
        document.querySelectorAll('.album[data-ef-processed], div[id^="album-"][data-ef-processed]').forEach((card) => {
            setCardAiBadge(card, null);
            applyElementVisibility(card);
        });
    }

    async function classifyImageWithKeywords(imgUrl, keywords) {
        const keywordsKey = keywords.join('|').toLowerCase();
        const cacheKey = `${keywordsKey}||${imgUrl}`;
        const threshold = Math.max(0.35, Math.min(0.95, (Number(config.aiThreshold) || 60) / 100));

        if (aiResultCache.has(cacheKey)) {
            const cached = aiResultCache.get(cacheKey);
            return { ...cached, matched: cached.score >= threshold };
        }

        const classifier = await ensureAiClassifierLoaded();
        if (!classifier) return null;

        const promptToDisplay = new Map();
        const candidateLabels = [];
        for (const kw of keywords) {
            const prompt = translateAiKeywordToPrompt(kw);
            if (!promptToDisplay.has(prompt)) {
                promptToDisplay.set(prompt, kw);
                candidateLabels.push(prompt);
            }
        }
        const allLabels = [...candidateLabels, ...AI_CONTRAST_LABELS];

        let imgHandle = null;
        try {
            imgHandle = await fetchImageAsBlobUrl(imgUrl);
            const outputs = await classifier(imgHandle.url, allLabels);
            let bestLabel = '';
            let bestScore = 0;
            if (Array.isArray(outputs)) {
                for (const item of outputs) {
                    if (promptToDisplay.has(item.label) && item.score > bestScore) {
                        bestScore = item.score;
                        bestLabel = promptToDisplay.get(item.label);
                    }
                }
            }
            const rec = { label: bestLabel, score: bestScore };
            aiResultCache.set(cacheKey, rec);
            return { ...rec, matched: bestScore >= threshold };
        } catch (_) {
            return { label: '', score: 0, matched: false };
        } finally {
            if (imgHandle && imgHandle.revoke) {
                try { URL.revokeObjectURL(imgHandle.url); } catch (_) {}
            }
        }
    }

    function getCardCoverUrl(card) {
        const thumbImg = card.querySelector('img.album-thumbnail, img');
        const rawThumb = thumbImg
            ? (thumbImg.dataset.src || thumbImg.getAttribute('data-src') || thumbImg.currentSrc || thumbImg.getAttribute('src'))
            : null;
        return rawThumb ? resolveUrl(rawThumb, window.location.href) : '';
    }

    async function runAiScanOnCurrentPage() {
        const keywords = parseAiKeywordList(config.aiKeywords);
        if (keywords.length === 0) {
            showToast('請先輸入至少一個關鍵字（例如：眼鏡、黑絲）');
            return;
        }
        if (aiScanning || aiLoadingModel) return;

        const classifier = await ensureAiClassifierLoaded();
        if (!classifier) return;

        const cards = Array.from(document.querySelectorAll('.album[data-ef-processed], div[id^="album-"][data-ef-processed]')).filter(
            (c) => c.dataset.efAdBlocked !== '1' && c.dataset.efBlocked !== '1'
        );

        if (cards.length === 0) {
            showToast('目前頁面沒有可掃描的相簿封面');
            return;
        }

        aiScanning = true;
        aiStopRequested = false;
        aiScannedCount = 0;
        aiTotalCount = cards.length;
        aiMatchedCount = 0;
        aiMatchedAlbumKeys.clear();
        updateAiStatusUI(`🔍 開始偵測 0 / ${aiTotalCount}（關鍵字：${keywords.join('、')}）`, 0);

        try {
            for (const card of cards) {
                if (aiStopRequested) break;

                // 優先檢查封面圖，若有已快取的豎屏影片縮圖則一併比對取最高分
                const urlsToCheck = [];
                const coverUrl = getCardCoverUrl(card);
                if (coverUrl) urlsToCheck.push(coverUrl);

                const albumUrl = card.dataset.efAlbumUrl || '';
                const albumKey = normalizeAlbumKey(albumUrl);
                if (albumKey && albumCache[albumKey]?.videos?.length > 0) {
                    const firstPoster = albumCache[albumKey].videos[0]?.poster;
                    if (firstPoster && firstPoster !== coverUrl) {
                        urlsToCheck.push(firstPoster);
                    }
                }

                let bestRes = { label: '', score: 0, matched: false };
                for (const u of urlsToCheck) {
                    if (aiStopRequested) break;
                    const r = await classifyImageWithKeywords(u, keywords);
                    if (r && r.score > bestRes.score) bestRes = r;
                    if (bestRes.matched) break;
                }

                setCardAiBadge(card, bestRes);
                if (bestRes.matched) {
                    aiMatchedCount++;
                    if (albumKey) aiMatchedAlbumKeys.add(albumKey);
                }
                applyElementVisibility(card);

                aiScannedCount++;
                const pct = Math.round((aiScannedCount / Math.max(1, aiTotalCount)) * 100);
                updateAiStatusUI(
                    `🔍 掃描進度：${aiScannedCount} / ${aiTotalCount} · 🎯 命中 ${aiMatchedCount} 篇`,
                    pct
                );
            }

            if (config.aiOnlyMatched) {
                syncBlocklistEffects();
            }
            updatePageDividers();
            updateAiStatusUI(
                aiStopRequested
                    ? `⏹️ 已停止（已掃描 ${aiScannedCount} / ${aiTotalCount} · 🎯 命中 ${aiMatchedCount} 篇）`
                    : `✅ 掃描完成！共掃描 ${aiScannedCount} 篇 · 🎯 命中 ${aiMatchedCount} 篇`,
                aiStopRequested ? null : 100
            );
            showToast(`🤖 AI 掃描完成：命中 ${aiMatchedCount} 篇`);
        } finally {
            aiScanning = false;
            aiStopRequested = false;
            updateAiStatusUI(null);
        }
    }

    function createAiModal() {
        if (document.getElementById('ef-ai-modal') || !document.body) return;
        const modal = document.createElement('div');
        modal.id = 'ef-ai-modal';
        modal.className = 'ef-modal-backdrop';
        modal.innerHTML = `
            <div class="ef-modal-card">
                <div class="ef-modal-head">
                    <span>🤖 本機 AI 畫面關鍵字偵測</span>
                    <button id="ef-ai-close" class="ef-small-btn" type="button">✕ 關閉</button>
                </div>
                <div class="ef-modal-body">
                    <div class="ef-cloud-hint">
                        透過瀏覽器本機開源 CLIP 模型比對封面與影片縮圖（不經外部伺服器、不擋成人內容）。首次執行需下載約 150MB 模型並自動快取。
                    </div>
                    <div>
                        <div class="ef-section-title">🔎 偵測關鍵字（支援中／英文，可用逗號分隔多個）</div>
                        <div class="ef-input-row">
                            <input id="ef-ai-kw-input" class="ef-text-input" type="text" placeholder="例如：眼鏡, 黑絲, outdoor, car...">
                            <button id="ef-ai-kw-clear" class="ef-small-btn" type="button">清空</button>
                        </div>
                        <div id="ef-ai-presets" class="ef-chip-list"></div>
                    </div>
                    <div class="ef-cloud-box">
                        <div class="ef-size-head">
                            <span>🎯 命中信心門檻（越高越嚴格）</span>
                            <span id="ef-ai-thresh-val" style="color:#f9a8d4;font-weight:700;">60%</span>
                        </div>
                        <input id="ef-ai-thresh-rng" type="range" min="40" max="90" step="5" value="60" style="width:100%;accent-color:#eb6395;cursor:pointer;">
                        <label class="ef-row">
                            <span>只顯示 AI 命中項目（列表與抖音模式同步過濾）</span>
                            <input type="checkbox" id="ef-ai-only-matched">
                        </label>
                    </div>
                    <div class="ef-cloud-actions">
                        <button id="ef-ai-run-btn" class="ef-small-btn primary" type="button" style="flex:1;padding:9px;">🚀 開始掃描目前頁面封面</button>
                        <button id="ef-ai-stop-btn" class="ef-small-btn danger" type="button" style="display:none;padding:9px;">⏹️ 停止</button>
                        <button id="ef-ai-clear-badges" class="ef-small-btn" type="button" style="padding:9px;">🧹 清除標記</button>
                    </div>
                    <div class="ef-ai-progress-bar"><div id="ef-ai-progress-fill" class="ef-ai-progress-fill"></div></div>
                    <div id="ef-ai-status" class="ef-cloud-status-box">尚未開始掃描。輸入關鍵字後點擊「開始掃描目前頁面封面」。</div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeAiModal();
        });
        modal.querySelector('#ef-ai-close').addEventListener('click', closeAiModal);

        const kwInput = modal.querySelector('#ef-ai-kw-input');
        kwInput.addEventListener('input', () => {
            config.aiKeywords = kwInput.value;
            saveConfig();
        });
        kwInput.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') runAiScanOnCurrentPage();
        });

        modal.querySelector('#ef-ai-kw-clear').addEventListener('click', () => {
            kwInput.value = '';
            config.aiKeywords = '';
            saveConfig();
        });

        const presetsBox = modal.querySelector('#ef-ai-presets');
        AI_PRESET_TAGS.forEach((tag) => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'ef-ai-preset-chip';
            chip.textContent = `＋ ${tag}`;
            chip.addEventListener('click', () => {
                const cur = parseAiKeywordList(kwInput.value);
                if (!cur.includes(tag)) {
                    cur.push(tag);
                    kwInput.value = cur.join(', ');
                    config.aiKeywords = kwInput.value;
                    saveConfig();
                }
            });
            presetsBox.appendChild(chip);
        });

        const threshRng = modal.querySelector('#ef-ai-thresh-rng');
        const threshVal = modal.querySelector('#ef-ai-thresh-val');
        threshRng.addEventListener('input', () => {
            config.aiThreshold = Number(threshRng.value) || 60;
            threshVal.textContent = `${config.aiThreshold}%`;
            saveConfig();
        });

        const onlyChk = modal.querySelector('#ef-ai-only-matched');
        onlyChk.addEventListener('change', () => {
            config.aiOnlyMatched = !!onlyChk.checked;
            saveConfig();
            applyAllFilters();
            syncBlocklistEffects();
            showToast(config.aiOnlyMatched ? '🎯 已開啟：只顯示 AI 命中項目' : '已恢復顯示全部項目');
        });

        modal.querySelector('#ef-ai-run-btn').addEventListener('click', runAiScanOnCurrentPage);
        modal.querySelector('#ef-ai-stop-btn').addEventListener('click', () => {
            aiStopRequested = true;
            updateAiStatusUI('⏹️ 正在停止掃描...');
        });
        modal.querySelector('#ef-ai-clear-badges').addEventListener('click', () => {
            clearAllAiBadges();
            config.aiOnlyMatched = false;
            onlyChk.checked = false;
            saveConfig();
            syncBlocklistEffects();
            updateAiStatusUI('已清除所有 AI 命中標記', 0);
            showToast('🧹 已清除 AI 命中標記');
        });
    }

    function openAiModal() {
        createAiModal();
        const modal = document.getElementById('ef-ai-modal');
        const host = getFullscreenElement() || document.body;
        if (modal && host && modal.parentElement !== host) {
            host.appendChild(modal);
        }
        const kwInput = modal.querySelector('#ef-ai-kw-input');
        const threshRng = modal.querySelector('#ef-ai-thresh-rng');
        const threshVal = modal.querySelector('#ef-ai-thresh-val');
        const onlyChk = modal.querySelector('#ef-ai-only-matched');
        if (kwInput) kwInput.value = config.aiKeywords || '';
        if (threshRng) threshRng.value = String(Number(config.aiThreshold) || 60);
        if (threshVal) threshVal.textContent = `${Number(config.aiThreshold) || 60}%`;
        if (onlyChk) onlyChk.checked = !!config.aiOnlyMatched;
        updateAiStatusUI(null);
        modal?.classList.add('open');
    }

    function closeAiModal() {
        document.getElementById('ef-ai-modal')?.classList.remove('open');
    }

    // ==================== 13. 點擊 @作者名 快速追片引擎 ====================
    let currentBingeAuthor = '';
    let currentBingeAuthorUrl = '';
    let authorSessionId = 0;
    const authorVideos = [];
    const authorSeenSrcs = new Set();
    const authorSeenAlbums = new Set();
    const authorScanQueue = [];
    let authorActiveScans = 0;
    let authorNextPageUrl = null;
    let authorLoadedPages = new Set();
    let authorIsLoadingPage = false;
    let authorPageCount = 0;

    function resetAuthorBingeState() {
        authorSessionId++;
        currentBingeAuthor = '';
        currentBingeAuthorUrl = '';
        authorVideos.length = 0;
        authorSeenSrcs.clear();
        authorSeenAlbums.clear();
        authorScanQueue.length = 0;
        authorActiveScans = 0;
        authorNextPageUrl = null;
        authorLoadedPages.clear();
        authorIsLoadingPage = false;
        authorPageCount = 0;
        updateAuthorBarUI();
    }

    function updateAuthorBarUI() {
        const bar = document.getElementById('ef-author-bar');
        const label = document.getElementById('ef-author-bar-label');
        const profileLink = document.getElementById('ef-author-profile-link');
        if (!bar) return;

        if (feedMode !== 'author' || !currentBingeAuthor) {
            bar.classList.remove('show');
            return;
        }
        bar.classList.add('show');
        const scanning = authorActiveScans + authorScanQueue.length;
        if (label) {
            label.textContent = scanning > 0 || authorIsLoadingPage
                ? `👤 追片 @${currentBingeAuthor} (${authorVideos.length} 部 · 掃描中)`
                : `👤 追片 @${currentBingeAuthor} (共 ${authorVideos.length} 部豎屏)`;
        }
        if (profileLink) {
            profileLink.href = currentBingeAuthorUrl || buildAuthorProfileUrl(currentBingeAuthor);
        }
        syncFollowButtons();
    }

    function addAuthorVideo(item, sid) {
        if (sid !== authorSessionId || feedMode !== 'author') return;
        if (!item || !item.src || authorSeenSrcs.has(item.src)) return;

        const cleanItem = {
            ...item,
            author: String(item.author || currentBingeAuthor).replace(/^@+/, '').trim(),
            authorUrl: item.authorUrl || currentBingeAuthorUrl,
        };

        authorSeenSrcs.add(cleanItem.src);
        authorVideos.push(cleanItem);
        const newIdx = authorVideos.length - 1;

        appendSlideToFeed(cleanItem, newIdx);

        if (feedOpen && pendingSkipAlbumUrl && cleanItem.albumUrl !== pendingSkipAlbumUrl) {
            pendingSkipAlbumUrl = null;
            scrollToSlide(newIdx, 'auto');
            activateSlide(newIdx);
            showToast('⏭️ 已切到該作者下一篇影片');
        } else if (feedOpen) {
            updateAlbumPositionBadge(activeSlideIndex);
        }

        updateAuthorBarUI();
        updateFeedCounter();
        updateFeedTailText();
    }

    function openAuthorFeed(authorName, authorUrl = '', startSrc = '') {
        const cleanAuthor = String(authorName || '').replace(/^@+/, '').trim();
        if (!cleanAuthor) {
            showToast('此影片沒有標記作者名稱');
            return;
        }

        if (feedMode === 'explore') exploreLastIndex = activeSlideIndex;
        if (feedMode === 'favorites') favoritesLastIndex = activeSlideIndex;

        authorSessionId++;
        const sid = authorSessionId;
        currentBingeAuthor = cleanAuthor;
        currentBingeAuthorUrl = authorUrl || buildAuthorProfileUrl(cleanAuthor);
        authorVideos.length = 0;
        authorSeenSrcs.clear();
        authorSeenAlbums.clear();
        authorScanQueue.length = 0;
        authorActiveScans = 0;
        authorNextPageUrl = null;
        authorLoadedPages = new Set();
        authorIsLoadingPage = false;
        authorPageCount = 0;

        // 1) 先把目前已掃到的同作者影片塞進來，讓使用者無縫繼續看
        const targetLower = cleanAuthor.toLowerCase();
        const seeded = [];
        for (const srcList of [allDiscoveredVideos, favorites]) {
            for (const v of srcList) {
                if (!v || !v.src || authorSeenSrcs.has(v.src)) continue;
                const a = String(v.author || '').replace(/^@+/, '').trim().toLowerCase();
                if (a === targetLower) {
                    authorSeenSrcs.add(v.src);
                    seeded.push({
                        ...v,
                        author: cleanAuthor,
                        authorUrl: v.authorUrl || currentBingeAuthorUrl,
                    });
                }
            }
        }
        seeded.forEach((v) => authorVideos.push(v));

        // 切換到作者追片模式
        feedMode = 'author';
        document.getElementById('ef-tab-explore')?.classList.remove('active');
        document.getElementById('ef-tab-fav')?.classList.remove('active');
        updateAuthorBarUI();

        const startIdx = startSrc ? Math.max(0, authorVideos.findIndex((v) => v.src === startSrc)) : 0;
        rebuildFeedSlides(startIdx);
        showToast(`👤 開始追片 @${cleanAuthor}，背景載入更多豎屏影片...`);

        // 2) 背景抓取作者主頁相簿列表
        loadAuthorProfilePage(currentBingeAuthorUrl, sid);
    }

    async function loadAuthorProfilePage(pageUrl, sid = authorSessionId) {
        if (sid !== authorSessionId || feedMode !== 'author' || !pageUrl || authorIsLoadingPage) return;
        const normUrl = normalizePageUrl(pageUrl, window.location.origin);
        if (!normUrl || authorLoadedPages.has(normUrl)) {
            authorNextPageUrl = null;
            updateFeedTailText();
            return;
        }

        authorIsLoadingPage = true;
        updateAuthorBarUI();
        updateFeedTailText();

        try {
            const res = await fetch(normUrl, { credentials: 'same-origin' });
            if (sid !== authorSessionId) return;

            if (res.status === 429) {
                showToast('⚠️ 作者頁面請求過快，請稍候幾秒再試');
                return;
            }
            if (!res.ok) {
                authorNextPageUrl = null;
                return;
            }

            const finalUrl = normalizePageUrl(res.url || normUrl, normUrl) || normUrl;
            authorLoadedPages.add(normUrl);
            authorLoadedPages.add(finalUrl);

            const html = await res.text();
            if (sid !== authorSessionId) return;

            const doc = new DOMParser().parseFromString(html, 'text/html');
            const cards = extractUniqueCards(doc, finalUrl, authorSeenAlbums);

            if (cards.length === 0) {
                authorNextPageUrl = null;
                return;
            }

            authorPageCount++;
            const nextInfo = findNextPageUrl(doc, finalUrl, authorLoadedPages);
            authorNextPageUrl = nextInfo ? nextInfo.url : null;

            for (const card of cards) {
                const linkEl = card.querySelector('a.album-link, a[href*="/a/"]');
                const rawHref = linkEl ? linkEl.getAttribute('href') : null;
                if (!rawHref) continue;
                const albumUrl = resolveUrl(rawHref, finalUrl);
                let cacheId = null;
                try {
                    cacheId = new URL(albumUrl).pathname;
                } catch (_) {
                    continue;
                }
                if (authorSeenAlbums.has(cacheId)) continue;
                authorSeenAlbums.add(cacheId);

                // 略過純圖片相簿
                if (!card.querySelector('.album-videos')) continue;

                const title = card.querySelector('.album-title')?.textContent?.trim() || 'Erome 相簿';
                if (isBlockedContent('', title)) continue;

                // 優先讀快取
                if (albumCache[cacheId]) {
                    const cached = albumCache[cacheId];
                    if (cached.vertical && Array.isArray(cached.videos)) {
                        cached.videos.forEach((v) => addAuthorVideo(v, sid));
                    }
                    continue;
                }

                authorScanQueue.push({
                    albumUrl,
                    cacheId,
                    fallbackTitle: title,
                    fallbackAuthor: currentBingeAuthor,
                    fallbackAuthorUrl: currentBingeAuthorUrl,
                });
            }

            runAuthorScanQueue(sid);
        } catch (_) {
            showToast('讀取作者主頁失敗');
        } finally {
            if (sid === authorSessionId) {
                authorIsLoadingPage = false;
                updateAuthorBarUI();
                updateFeedCounter();
                updateFeedTailText();
            }
        }
    }

    async function runAuthorScanQueue(sid) {
        if (sid !== authorSessionId || feedMode !== 'author') return;
        while (authorActiveScans < SCAN_CONCURRENCY && authorScanQueue.length > 0) {
            if (sid !== authorSessionId) return;
            const now = Date.now();
            if (now < rateLimitedUntil) {
                setTimeout(() => runAuthorScanQueue(sid), rateLimitedUntil - now + 120);
                return;
            }
            const job = authorScanQueue.shift();
            authorActiveScans++;
            fetchAndParseAlbumVerticals(
                job.albumUrl,
                job.cacheId,
                job.fallbackTitle,
                job.fallbackAuthor,
                job.fallbackAuthorUrl
            )
                .then((parsed) => {
                    if (sid !== authorSessionId) return;
                    if (parsed.rateLimited) {
                        rateLimitedUntil = Date.now() + 10000;
                        authorScanQueue.unshift(job);
                        return;
                    }
                    if (parsed.playable && parsed.playable.length > 0) {
                        parsed.playable.forEach((v) => addAuthorVideo(v, sid));
                    }
                })
                .catch(() => {})
                .finally(() => {
                    if (sid !== authorSessionId) return;
                    authorActiveScans--;
                    updateAuthorBarUI();
                    updateFeedCounter();
                    updateFeedTailText();
                    setTimeout(() => runAuthorScanQueue(sid), SCAN_DELAY_MS);
                });
        }
    }

    // ==================== 14. 抖音式全螢幕上下滑動播放器 ====================
    let feedOpen = false;
    let feedMuted = false;
    let feedFocusMode = false;
    let feedMode = 'explore'; // 'explore' | 'favorites' | 'author'
    let activeSlideIndex = 0;
    let exploreLastIndex = 0;
    let favoritesLastIndex = 0;
    let slideElements = [];

    // 滑動防亂跳狀態鎖與播放權杖（防止舊 Promise 誤觸發全域靜音）
    let feedIsTouching = false;
    let feedProgrammaticScrolling = false;
    let feedScrollSettleTimer = null;
    let feedLastScrollAt = 0;
    let feedUnloadTimer = null;
    let playAttemptToken = 0;
    let shortSkipStreak = 0;

    function getActiveFeedList() {
        if (feedMode === 'favorites') return getFilteredFavorites(activeFavCategory);
        if (feedMode === 'author') return authorVideos;
        return feedVideos;
    }

    function showUnmuteHint() {
        document.getElementById('ef-unmute-hint')?.classList.add('show');
    }

    function hideUnmuteHint() {
        document.getElementById('ef-unmute-hint')?.classList.remove('show');
    }

    // 畫面旋轉 90° 與雙指縮放／平移狀態
    const videoTransform = {
        slideIndex: -1,
        rotate: 0,
        scale: 1,
        tx: 0,
        ty: 0,
    };

    function updateTransformResetPill() {
        const btn = document.getElementById('ef-transform-reset-btn');
        if (!btn) return;
        const active = videoTransform.rotate !== 0 || videoTransform.scale > 1.01;
        btn.classList.toggle('show', active && feedOpen);
        if (active) {
            const parts = [];
            if (videoTransform.rotate !== 0) parts.push(`${videoTransform.rotate}°`);
            if (videoTransform.scale > 1.01) parts.push(`${videoTransform.scale.toFixed(1)}x`);
            btn.textContent = `🔄 ${parts.join(' · ')} 還原`;
        }
    }

    function clampVideoPan(slide) {
        if (!slide || videoTransform.scale <= 1.01) {
            videoTransform.tx = 0;
            videoTransform.ty = 0;
            return;
        }
        const rect = slide.getBoundingClientRect();
        const maxX = Math.max(0, ((rect.width || window.innerWidth) * (videoTransform.scale - 1)) / 2 + 40);
        const maxY = Math.max(0, ((rect.height || window.innerHeight) * (videoTransform.scale - 1)) / 2 + 40);
        videoTransform.tx = Math.max(-maxX, Math.min(maxX, videoTransform.tx));
        videoTransform.ty = Math.max(-maxY, Math.min(maxY, videoTransform.ty));
    }

    function applyActiveVideoTransform(smooth = false) {
        const slide = slideElements[activeSlideIndex];
        const video = slide?.querySelector('video');
        const scroller = document.getElementById('ef-feed-scroller');
        if (!slide || !video) return;

        videoTransform.slideIndex = activeSlideIndex;
        clampVideoPan(slide);

        const isRotated90 = videoTransform.rotate % 180 !== 0;
        let fitScale = 1;
        if (isRotated90 && video.videoWidth > 0 && video.videoHeight > 0) {
            const rect = slide.getBoundingClientRect();
            const cw = rect.width || window.innerWidth || 1;
            const ch = rect.height || window.innerHeight || 1;
            // 計算原本 object-fit: contain 的顯示寬高，旋轉 90° 後縮放至剛好塞滿畫面
            const baseScale = Math.min(cw / video.videoWidth, ch / video.videoHeight);
            const dispW = video.videoWidth * baseScale;
            const dispH = video.videoHeight * baseScale;
            if (dispW > 0 && dispH > 0) {
                fitScale = Math.min(cw / dispH, ch / dispW);
            }
        }

        const totalScale = videoTransform.scale * fitScale;
        video.style.transition = smooth ? 'transform 0.2s ease' : 'none';
        if (videoTransform.rotate === 0 && videoTransform.scale <= 1.01) {
            video.style.transform = '';
        } else {
            video.style.transform = `translate3d(${videoTransform.tx.toFixed(1)}px, ${videoTransform.ty.toFixed(1)}px, 0) scale(${totalScale.toFixed(3)}) rotate(${videoTransform.rotate}deg)`;
        }

        if (scroller) {
            scroller.classList.toggle('ef-zoom-locked', videoTransform.scale > 1.02);
        }
        updateTransformResetPill();
    }

    function resetActiveVideoTransform(silent = true) {
        if (videoTransform.slideIndex >= 0 && slideElements[videoTransform.slideIndex]) {
            const oldVideo = slideElements[videoTransform.slideIndex].querySelector('video');
            if (oldVideo) {
                oldVideo.style.transition = 'none';
                oldVideo.style.transform = '';
            }
        }
        const curVideo = slideElements[activeSlideIndex]?.querySelector('video');
        if (curVideo) {
            curVideo.style.transition = silent ? 'none' : 'transform 0.18s ease';
            curVideo.style.transform = '';
        }
        videoTransform.slideIndex = activeSlideIndex;
        videoTransform.rotate = 0;
        videoTransform.scale = 1;
        videoTransform.tx = 0;
        videoTransform.ty = 0;
        document.getElementById('ef-feed-scroller')?.classList.remove('ef-zoom-locked');
        updateTransformResetPill();
        if (!silent) showToast('🔄 已還原畫面方向與縮放');
    }

    function rotateActiveVideo() {
        videoTransform.rotate = (videoTransform.rotate + 90) % 360;
        if (videoTransform.rotate === 0 && videoTransform.scale <= 1.01) {
            videoTransform.tx = 0;
            videoTransform.ty = 0;
        }
        applyActiveVideoTransform(true);
        showToast(videoTransform.rotate === 0 ? '🔄 畫面已還原 0°' : `🔄 畫面已旋轉 ${videoTransform.rotate}°`);
    }

    function tryRestoreTempMutedAudio() {
        if (!feedOpen || feedMuted) {
            hideUnmuteHint();
            return;
        }
        const video = slideElements[activeSlideIndex]?.querySelector('video');
        if (!video) return;
        if (video.dataset.efTempMuted === '1' || video.muted) {
            delete video.dataset.efTempMuted;
            video.muted = false;
            hideUnmuteHint();
            if (video.paused && !slideElements[activeSlideIndex]?.classList.contains('paused')) {
                video.play().catch(() => {});
            }
        }
    }

    function closeAllSideMoreMenus(exceptMenu = null) {
        document.querySelectorAll('.ef-side-more-menu.open').forEach((menu) => {
            if (menu === exceptMenu) return;
            menu.classList.remove('open');
            menu.closest('.ef-side-more-wrap')?.querySelector('.ef-btn-more')?.classList.remove('open');
        });
    }

    function toggleFullscreen() {
        const overlay = document.getElementById('ef-feed-overlay');
        if (!overlay) return;

        if (!getFullscreenElement()) {
            const req = overlay.requestFullscreen || overlay.webkitRequestFullscreen;
            if (typeof req === 'function') {
                Promise.resolve(req.call(overlay)).catch(() => {
                    showToast('此瀏覽器目前不支援全螢幕 API');
                });
            } else {
                showToast('此瀏覽器不支援網頁全螢幕');
            }
        } else {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (typeof exit === 'function') {
                Promise.resolve(exit.call(document)).catch(() => {});
            }
        }
    }

    function syncFullscreenButton() {
        const btn = document.getElementById('ef-feed-fullscreen');
        if (!btn) return;
        const isFs = !!getFullscreenElement();
        btn.textContent = isFs ? '🗗' : '⛶';
        btn.title = isFs ? '退出全螢幕 (F)' : '切換全螢幕 (F)';
        btn.classList.toggle('active', isFs);
    }

    function setFocusMode(enabled, notify = true) {
        feedFocusMode = !!enabled;
        if (feedFocusMode) closeAllSideMoreMenus();
        const overlay = document.getElementById('ef-feed-overlay');
        if (overlay) overlay.classList.toggle('focus-mode', feedFocusMode);
        const btn = document.getElementById('ef-feed-focus');
        if (btn) btn.classList.toggle('active', feedFocusMode);
        if (notify) {
            showToast(feedFocusMode ? '👁️ 專注模式已開啟（點右下角恢復介面）' : '已恢復操作介面');
        }
    }

    function selectFeedFavCategory(cat) {
        activeFavCategory = cat;
        updateFavCategoryBarUI();
        if (feedMode === 'favorites') {
            favoritesLastIndex = 0;
            rebuildFeedSlides(0);
        }
    }

    function updateFavCategoryBarUI() {
        const bar = document.getElementById('ef-fav-cat-bar');
        if (!bar) return;

        if (feedMode !== 'favorites') {
            bar.classList.remove('show');
            return;
        }
        bar.classList.add('show');

        if (
            activeFavCategory !== FAV_CAT_ALL &&
            activeFavCategory !== FAV_CAT_UNCATEGORIZED &&
            !favCategories.includes(activeFavCategory)
        ) {
            activeFavCategory = FAV_CAT_ALL;
        }

        bar.innerHTML = '';
        const tabs = [
            { value: FAV_CAT_ALL, label: `全部 (${favorites.length})` },
            { value: FAV_CAT_UNCATEGORIZED, label: `未分類 (${getFavCategoryCount(FAV_CAT_UNCATEGORIZED)})` },
            ...favCategories.map((c) => ({ value: c, label: `${c} (${getFavCategoryCount(c)})` })),
        ];

        tabs.forEach((tab) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `ef-fav-cat-pill${activeFavCategory === tab.value ? ' active' : ''}`;
            btn.textContent = tab.label;
            btn.addEventListener('click', () => selectFeedFavCategory(tab.value));
            bar.appendChild(btn);
        });

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'ef-fav-cat-pill';
        addBtn.textContent = '＋ 管理/新增';
        addBtn.addEventListener('click', openFavManager);
        bar.appendChild(addBtn);
    }

    function skipToNextAlbum() {
        closeAllSideMoreMenus();
        const list = getActiveFeedList();
        const cur = list[activeSlideIndex];
        if (!cur) return;

        if (feedMode === 'explore' && IS_ALBUM_PAGE) {
            showToast('目前位於單一相簿內頁，無下一篇可跳轉');
            return;
        }

        let nextIdx = -1;
        for (let i = activeSlideIndex + 1; i < list.length; i++) {
            if (list[i].albumUrl !== cur.albumUrl) {
                nextIdx = i;
                break;
            }
        }

        if (nextIdx !== -1) {
            pendingSkipAlbumUrl = null;
            const skippedClips = nextIdx - activeSlideIndex - 1;
            scrollToSlide(nextIdx, 'auto');
            activateSlide(nextIdx);
            showToast(skippedClips > 0 ? `⏭️ 已略過本篇剩餘 ${skippedClips} 部，切換至下一篇` : '⏭️ 已切換至下一篇');
            return;
        }

        if (feedMode === 'favorites') {
            showToast('後方沒有其他篇的收藏影片了');
            return;
        }

        pendingSkipAlbumUrl = cur.albumUrl;
        scrollToSlide(slideElements.length, 'auto');

        if (feedMode === 'author') {
            if (authorNextPageUrl && !authorIsLoadingPage) {
                loadAuthorProfilePage(authorNextPageUrl, authorSessionId);
                showToast(`⏳ 正在載入 @${currentBingeAuthor} 下一頁相簿...`);
            } else if (authorActiveScans + authorScanQueue.length > 0) {
                showToast(`🔍 正在掃描 @${currentBingeAuthor} 更多相簿，找到後自動切換...`);
            } else {
                pendingSkipAlbumUrl = null;
                showToast(`已是 @${currentBingeAuthor} 的最後一篇囉`);
            }
            return;
        }

        if (nextPageUrl && !isLoadingNextPage) {
            loadNextPage(true);
            showToast('⏳ 正在載入下一頁尋找下一篇影片...');
        } else if (activeScans + scanQueue.length > 0) {
            showToast('🔍 正在掃描下一篇影片，找到後自動切換...');
        } else {
            pendingSkipAlbumUrl = null;
            showToast('已經是最後一篇囉');
        }
    }

    function updateAlbumPositionBadge(index) {
        const slide = slideElements[index];
        const list = getActiveFeedList();
        const item = list[index];
        if (!slide || !item) return;

        const badge = slide.querySelector('.ef-album-pos');
        if (!badge) return;

        let totalInAlbum = 0;
        let currentPos = 0;
        for (let i = 0; i < list.length; i++) {
            if (list[i].albumUrl === item.albumUrl) {
                totalInAlbum++;
                if (i === index) currentPos = totalInAlbum;
            }
        }

        if (totalInAlbum > 1) {
            badge.textContent = `本篇 ${currentPos}/${totalInAlbum}`;
            badge.style.display = 'inline-block';
        } else {
            badge.style.display = 'none';
        }
    }

    function pauseSlideVideoOnly(index) {
        const slide = slideElements[index];
        const v = slide?.querySelector('video');
        if (v && !v.paused) {
            try { v.pause(); } catch (_) {}
        }
    }

    function getSlideElementAt(idx) {
        if (idx >= 0 && idx < slideElements.length) return slideElements[idx];
        if (idx === slideElements.length) return document.getElementById('ef-feed-tail');
        return null;
    }

    function layoutFeedSlides(centerIdx, dragDy = 0, animate = false) {
        const clampedCenter = Math.max(0, Math.min(centerIdx, slideElements.length));
        const tail = document.getElementById('ef-feed-tail');
        const totalSlots = slideElements.length + 1;

        for (let i = 0; i < totalSlots; i++) {
            const el = i < slideElements.length ? slideElements[i] : tail;
            if (!el) continue;
            const rel = i - clampedCenter;
            if (rel >= -1 && rel <= 1) {
                el.style.display = 'flex';
                el.style.visibility = 'visible';
                el.style.pointerEvents = rel === 0 ? 'auto' : 'none';
                el.style.zIndex = rel === 0 ? '2' : '1';
                el.style.transition = animate ? 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
                const baseY = rel * 100;
                el.style.transform = dragDy !== 0
                    ? `translate3d(0, calc(${baseY}% + ${dragDy}px), 0)`
                    : `translate3d(0, ${baseY}%, 0)`;
            } else {
                el.style.display = 'none';
                el.style.transition = 'none';
                el.style.transform = 'translate3d(0, 200%, 0)';
                el.style.pointerEvents = 'none';
            }
        }
    }

    function finishSlideTransition(targetIdx) {
        clearTimeout(feedScrollSettleTimer);
        feedScrollSettleTimer = null;
        feedProgrammaticScrolling = false;
        if (!feedOpen) return;

        const clamped = Math.max(0, Math.min(targetIdx, slideElements.length));
        activeSlideIndex = clamped;
        layoutFeedSlides(clamped, 0, false);

        if (clamped >= slideElements.length) {
            closeAllSideMoreMenus();
            hideUnmuteHint();
            pauseAllFeedVideos();
            updateFeedCounter();
            if (feedMode === 'explore' && !IS_ALBUM_PAGE && nextPageUrl && !isLoadingNextPage) {
                loadNextPage(false);
            } else if (feedMode === 'author' && authorNextPageUrl && !authorIsLoadingPage) {
                loadAuthorProfilePage(authorNextPageUrl, authorSessionId);
            }
            return;
        }

        pendingSkipAlbumUrl = null;
        activateSlide(clamped);
    }

    function onFeedScrollSettled() {
        finishSlideTransition(activeSlideIndex);
    }

    function createFeedOverlay() {
        if (document.getElementById('ef-feed-overlay') || !document.body) return;

        const overlay = document.createElement('div');
        overlay.id = 'ef-feed-overlay';
        if (config.feedCoverMode) overlay.classList.add('cover-mode');

        overlay.innerHTML = `
            <div id="ef-feed-topbar">
                <div class="ef-topbar-group">
                    <button id="ef-feed-close" class="ef-pill-btn" type="button" title="退出抖音模式 (Esc)">✕</button>
                </div>
                <div class="ef-topbar-group">
                    <div class="ef-mode-tabs">
                        <button id="ef-tab-explore" class="ef-mode-tab active" type="button">探索 (0)</button>
                        <button id="ef-tab-fav" class="ef-mode-tab" type="button">❤️ (0)</button>
                    </div>
                </div>
                <div class="ef-topbar-group">
                    <button id="ef-feed-skip-watched" class="ef-pill-btn${config.feedSkipWatched ? ' active' : ''}" type="button" title="抖音模式：開啟後自動略過已看過的影片">${config.feedSkipWatched ? '🆕 僅未看' : '✓ 含已看'}</button>
                    <button id="ef-feed-min-dur" class="ef-pill-btn${config.minVideoDuration > 0 ? ' active' : ''}" type="button" title="點擊切換最短片長篩選（排除過短片段）">${formatMinDurationLabel(config.minVideoDuration)}</button>
                    <button id="ef-feed-grid-btn" class="ef-pill-btn" type="button" title="九宮格縮圖抽屜 (G)">⊞</button>
                    <button id="ef-feed-focus" class="ef-pill-btn" type="button" title="專注模式：隱藏所有按鈕 (H)">👁️</button>
                    <button id="ef-feed-follow-list" class="ef-pill-btn" type="button" title="追蹤作者列表">⭐</button>
                    <button id="ef-feed-history" class="ef-pill-btn" type="button" title="觀看紀錄">📜</button>
                    <button id="ef-feed-resume-btn" class="ef-pill-btn" type="button" title="續看上次影片">⏯️</button>
                    <button id="ef-feed-manage-fav" class="ef-pill-btn" type="button" title="管理收藏清單">📋</button>
                </div>
            </div>
            <div id="ef-feed-counter" title="點擊切換時間顯示秒數">0 / 0</div>
            <div id="ef-fav-cat-bar"></div>
            <div id="ef-author-bar">
                <span id="ef-author-bar-label">👤 追片中</span>
                <div class="ef-author-bar-actions">
                    <button id="ef-author-follow-btn" class="ef-author-bar-btn" type="button">⭐ 追蹤</button>
                    <a id="ef-author-profile-link" class="ef-author-bar-btn" href="#" target="_blank" rel="noopener">🔗 作者主頁</a>
                    <button id="ef-author-exit-btn" class="ef-author-bar-btn" type="button">↩ 返回探索</button>
                </div>
            </div>
            <button id="ef-unmute-hint" type="button">🔇 瀏覽器暫時靜音 · 點一下恢復聲音</button>
            <button id="ef-feed-fullscreen" class="ef-pill-btn ef-fs-bottom-right" type="button" title="切換全螢幕 (F)">⛶</button>
            <button id="ef-transform-reset-btn" type="button" title="還原旋轉與縮放">🔄 還原畫面</button>
            <button id="ef-focus-exit-btn" type="button" title="退出專注模式 (H)">👁️ 顯示按鈕</button>
            <div id="ef-speed-pill">⏩ ${LONG_PRESS_SPEED}x 倍速播放中</div>
            <div id="ef-feed-scroller">
                <div id="ef-feed-tail" class="ef-slide" data-slide-index="tail">
                    <div id="ef-feed-tail-msg">正在掃描豎屏影片...</div>
                    <button id="ef-feed-tail-btn" type="button" style="display:none;">載入下一頁影片</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        // 點擊任何非「更多」選單區域時自動收合，並在瀏覽器曾短暫阻擋出聲時恢復聲音
        overlay.addEventListener('pointerdown', (e) => {
            if (!e.target?.closest?.('.ef-side-more-wrap')) {
                closeAllSideMoreMenus();
            }
            if (!e.target?.closest?.('.ef-btn-mute')) {
                tryRestoreTempMutedAudio();
            }
        });

        overlay.querySelector('#ef-unmute-hint').addEventListener('click', (e) => {
            e.stopPropagation();
            tryRestoreTempMutedAudio();
            showToast('🔊 已恢復聲音');
        });

        overlay.querySelector('#ef-feed-counter').addEventListener('click', (e) => {
            e.stopPropagation();
            feedClockShowSeconds = !feedClockShowSeconds;
            updateFeedCounter();
        });

        overlay.querySelector('#ef-feed-skip-watched').addEventListener('click', () => {
            config.feedSkipWatched = !config.feedSkipWatched;
            saveConfig();
            syncControlPanelInputs();
            syncBlocklistEffects();
            showToast(config.feedSkipWatched ? '🆕 抖音模式：已略過已看過的影片' : '✓ 抖音模式：顯示全部影片（含已看過）');
        });
        overlay.querySelector('#ef-feed-grid-btn').addEventListener('click', toggleGridDrawer);
        overlay.querySelector('#ef-feed-close').addEventListener('click', closeFeedMode);
        overlay.querySelector('#ef-feed-fullscreen').addEventListener('click', toggleFullscreen);
        overlay.querySelector('#ef-feed-focus').addEventListener('click', () => setFocusMode(!feedFocusMode));
        overlay.querySelector('#ef-transform-reset-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            resetActiveVideoTransform(false);
        });
        overlay.querySelector('#ef-focus-exit-btn').addEventListener('click', () => setFocusMode(false));
        overlay.querySelector('#ef-tab-explore').addEventListener('click', () => switchFeedMode('explore'));
        overlay.querySelector('#ef-tab-fav').addEventListener('click', () => switchFeedMode('favorites'));
        overlay.querySelector('#ef-author-exit-btn').addEventListener('click', () => switchFeedMode('explore'));
        overlay.querySelector('#ef-feed-min-dur').addEventListener('click', () => {
            const idx = DURATION_STEPS.indexOf(Number(config.minVideoDuration) || 0);
            config.minVideoDuration = DURATION_STEPS[(idx + 1) % DURATION_STEPS.length];
            saveConfig();
            syncControlPanelInputs();
            syncBlocklistEffects();
            showToast(config.minVideoDuration > 0 ? `⏱️ 已啟用：自動排除小於 ${config.minVideoDuration} 秒的短片` : '⏱️ 已關閉最短片長限制');
        });
        overlay.querySelector('#ef-feed-follow-list').addEventListener('click', openFollowModal);
        overlay.querySelector('#ef-author-follow-btn').addEventListener('click', () => {
            if (currentBingeAuthor) toggleFollowAuthor(currentBingeAuthor, currentBingeAuthorUrl);
        });
        overlay.querySelector('#ef-feed-history').addEventListener('click', openWatchHistoryModal);
        overlay.querySelector('#ef-feed-resume-btn').addEventListener('click', resumeLastWatchedVideo);
        overlay.querySelector('#ef-feed-manage-fav').addEventListener('click', openFavManager);
        overlay.querySelector('#ef-feed-tail-btn').addEventListener('click', () => {
            if (feedMode === 'explore') {
                loadNextPage(true);
            } else if (feedMode === 'author') {
                if (authorNextPageUrl) {
                    loadAuthorProfilePage(authorNextPageUrl, authorSessionId);
                } else {
                    switchFeedMode('explore');
                }
            } else {
                switchFeedMode('explore');
            }
        });

        document.addEventListener('fullscreenchange', syncFullscreenButton);
        document.addEventListener('webkitfullscreenchange', syncFullscreenButton);

        // 虛擬化三層跟手滑動引擎：完全不依賴原生多頁堆疊 scroll-snap，徹底杜絕多頁時亂跳
        const scroller = overlay.querySelector('#ef-feed-scroller');

        let swipeActive = false;
        let swipeAxis = null; // null | 'x' | 'y'
        let swipeStartX = 0;
        let swipeStartY = 0;
        let swipeCurrentDy = 0;
        let swipeStartTime = 0;

        const isSwipeIgnoredTarget = (target) => {
            if (!target || !target.closest) return false;
            return !!target.closest(
                '.ef-progress, .ef-progress-wrap, .ef-side-actions, .ef-side-more-menu, #ef-feed-topbar, #ef-fav-cat-bar, #ef-author-bar, #ef-grid-drawer, #ef-cat-picker-modal, button, a, input'
            );
        };

        scroller.addEventListener(
            'touchstart',
            (e) => {
                if (!feedOpen) return;
                if (!e.touches || e.touches.length !== 1) {
                    if (swipeActive && swipeAxis === 'y') {
                        layoutFeedSlides(activeSlideIndex, 0, true);
                    }
                    swipeActive = false;
                    swipeAxis = null;
                    feedIsTouching = false;
                    return;
                }
                if (videoTransform.scale > 1.02 || isSwipeIgnoredTarget(e.target)) {
                    swipeActive = false;
                    swipeAxis = null;
                    return;
                }
                if (feedProgrammaticScrolling) {
                    finishSlideTransition(activeSlideIndex);
                }
                feedIsTouching = true;
                swipeActive = true;
                swipeAxis = null;
                swipeStartX = e.touches[0].clientX;
                swipeStartY = e.touches[0].clientY;
                swipeCurrentDy = 0;
                swipeStartTime = Date.now();
                clearTimeout(feedScrollSettleTimer);
                clearTimeout(feedUnloadTimer);
            },
            { passive: true }
        );

        scroller.addEventListener(
            'touchmove',
            (e) => {
                if (!feedOpen || !swipeActive || !e.touches || e.touches.length !== 1) return;
                if (videoTransform.scale > 1.02 || slideElements[activeSlideIndex]?.dataset.efScrubbing === '1') {
                    if (swipeAxis === 'y') layoutFeedSlides(activeSlideIndex, 0, false);
                    swipeActive = false;
                    swipeAxis = 'x';
                    return;
                }

                const dx = e.touches[0].clientX - swipeStartX;
                const dy = e.touches[0].clientY - swipeStartY;

                if (!swipeAxis) {
                    if (Math.hypot(dx, dy) < 10) return;
                    if (Math.abs(dy) >= Math.abs(dx) * 1.1) {
                        swipeAxis = 'y';
                    } else {
                        swipeAxis = 'x';
                        return;
                    }
                }

                if (swipeAxis === 'y') {
                    if (e.cancelable) e.preventDefault();
                    feedLastScrollAt = Date.now();
                    let adjDy = dy;
                    if ((activeSlideIndex <= 0 && dy > 0) || (activeSlideIndex >= slideElements.length && dy < 0)) {
                        adjDy = dy * 0.25;
                    }
                    swipeCurrentDy = adjDy;
                    layoutFeedSlides(activeSlideIndex, adjDy, false);
                }
            },
            { passive: false }
        );

        const handleSwipeEnd = (isCancel = false) => {
            feedIsTouching = false;
            if (!swipeActive) return;
            const wasVertical = swipeAxis === 'y';
            const dy = swipeCurrentDy;
            const dt = Math.max(1, Date.now() - swipeStartTime);
            swipeActive = false;
            swipeAxis = null;
            swipeCurrentDy = 0;

            if (!wasVertical || !feedOpen) return;

            const h = scroller.clientHeight || window.innerHeight || 600;
            const threshold = Math.min(80, h * 0.14);
            const velocity = dy / dt;

            if (!isCancel && (dy < -threshold || (dy < -24 && velocity < -0.35)) && activeSlideIndex < slideElements.length) {
                scrollToSlide(activeSlideIndex + 1, 'smooth', true);
            } else if (!isCancel && (dy > threshold || (dy > 24 && velocity > 0.35)) && activeSlideIndex > 0) {
                scrollToSlide(activeSlideIndex - 1, 'smooth', true);
            } else {
                layoutFeedSlides(activeSlideIndex, 0, true);
            }
        };

        scroller.addEventListener('touchend', () => handleSwipeEnd(false), { passive: true });
        scroller.addEventListener('touchcancel', () => handleSwipeEnd(true), { passive: true });

        // 電腦滑鼠滾輪平滑切換上下部
        let wheelLockUntil = 0;
        scroller.addEventListener(
            'wheel',
            (e) => {
                if (!feedOpen || videoTransform.scale > 1.02) return;
                if (isGridDrawerOpen() || document.getElementById('ef-cat-picker-modal')?.classList.contains('open')) return;
                if (Math.abs(e.deltaY) < 12) return;
                if (e.cancelable) e.preventDefault();
                const now = Date.now();
                if (now < wheelLockUntil) return;
                wheelLockUntil = now + 360;
                if (e.deltaY > 0) {
                    if (activeSlideIndex < slideElements.length) scrollToSlide(activeSlideIndex + 1, 'smooth');
                } else {
                    if (activeSlideIndex > 0) scrollToSlide(activeSlideIndex - 1, 'smooth');
                }
            },
            { passive: false }
        );

        window.addEventListener('resize', () => {
            if (!feedOpen || feedIsTouching) return;
            layoutFeedSlides(activeSlideIndex, 0, false);
        });

        window.addEventListener('keydown', (e) => {
            if (!feedOpen) return;
            if (document.getElementById('ef-cat-picker-modal')?.classList.contains('open')) {
                if (e.key === 'Escape') closeCategoryPicker();
                return;
            }
            if (
                document.getElementById('ef-fav-modal')?.classList.contains('open') ||
                document.getElementById('ef-history-modal')?.classList.contains('open') ||
                document.getElementById('ef-follow-modal')?.classList.contains('open') ||
                document.getElementById('ef-cloud-modal')?.classList.contains('open') ||
                document.getElementById('ef-blacklist-modal')?.classList.contains('open')
            ) {
                if (e.key === 'Escape') {
                    closeFavManager();
                    closeWatchHistoryModal();
                    closeFollowModal();
                    closeCloudSyncModal();
                    closeBlacklistModal();
                }
                return;
            }
            if (isGridDrawerOpen()) {
                if (e.key === 'Escape' || e.key === 'g' || e.key === 'G') {
                    e.preventDefault();
                    closeGridDrawer();
                }
                return;
            }
            if (e.key === 'Escape') {
                if (!getFullscreenElement()) closeFeedMode();
            } else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
                e.preventDefault();
                scrollToSlide(activeSlideIndex + 1);
            } else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
                e.preventDefault();
                scrollToSlide(activeSlideIndex - 1);
            } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
                e.preventDefault();
                seekCurrentSlide(DOUBLE_TAP_SEEK_SEC);
            } else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
                e.preventDefault();
                seekCurrentSlide(-DOUBLE_TAP_SEEK_SEC);
            } else if (e.key === ' ') {
                e.preventDefault();
                togglePlaySlide(activeSlideIndex);
            } else if (e.key === 'm' || e.key === 'M') {
                toggleFeedMute();
            } else if (e.key === 'l' || e.key === 'L') {
                const item = getActiveFeedList()[activeSlideIndex];
                if (item) openCategoryPicker(item);
            } else if (e.key === 'r' || e.key === 'R') {
                cyclePlaybackRate();
            } else if (e.key === 'f' || e.key === 'F') {
                toggleFullscreen();
            } else if (e.key === 'h' || e.key === 'H') {
                setFocusMode(!feedFocusMode);
            } else if (e.key === 'n' || e.key === 'N') {
                skipToNextAlbum();
            } else if (e.key === 'b' || e.key === 'B') {
                const item = getActiveFeedList()[activeSlideIndex];
                if (item) blockAuthor(item.author);
            } else if (e.key === 'g' || e.key === 'G') {
                e.preventDefault();
                toggleGridDrawer();
            } else if (e.key === 'o' || e.key === 'O') {
                e.preventDefault();
                rotateActiveVideo();
            }
        });
    }

    function spawnGestureFx(slide, text, side) {
        const fx = document.createElement('div');
        fx.className = `ef-gesture-fx ${side}`;
        fx.textContent = text;
        slide.appendChild(fx);
        setTimeout(() => fx.remove(), 700);
    }

    function spawnHeartBurst(slide, clientX, clientY) {
        const rect = slide.getBoundingClientRect();
        const heart = document.createElement('div');
        heart.className = 'ef-heart-burst';
        heart.textContent = '❤️';
        heart.style.left = `${clientX - rect.left}px`;
        heart.style.top = `${clientY - rect.top}px`;
        slide.appendChild(heart);
        setTimeout(() => heart.remove(), 800);
    }

    function seekSlideVideo(slide, video, deltaSec) {
        if (!video || !Number.isFinite(video.duration)) return;
        const nextTime = Math.max(0, Math.min(video.duration, video.currentTime + deltaSec));
        video.currentTime = nextTime;
        spawnGestureFx(
            slide,
            deltaSec > 0 ? `⏩ +${deltaSec}秒` : `⏪ ${deltaSec}秒`,
            deltaSec > 0 ? 'right' : 'left'
        );
    }

    function seekCurrentSlide(deltaSec) {
        const slide = slideElements[activeSlideIndex];
        const video = slide?.querySelector('video');
        if (slide && video) seekSlideVideo(slide, video, deltaSec);
    }

    let scrubHudStyleInjected = false;

    function ensureScrubHud() {
        const overlay = document.getElementById('ef-feed-overlay');
        if (!overlay) return null;

        if (!scrubHudStyleInjected) {
            scrubHudStyleInjected = true;
            injectStyle(`
                .ef-slide video {
                    touch-action: none;
                }
                #ef-scrub-hud {
                    position: fixed;
                    top: 50%;
                    left: 50%;
                    transform: translate(-50%, -50%) scale(0.96);
                    z-index: 44;
                    min-width: 196px;
                    padding: 12px 16px;
                    border-radius: 14px;
                    background: rgba(15, 15, 22, 0.88);
                    border: 1px solid rgba(235, 99, 149, 0.55);
                    box-shadow: 0 8px 26px rgba(0, 0, 0, 0.55);
                    backdrop-filter: blur(10px);
                    -webkit-backdrop-filter: blur(10px);
                    text-align: center;
                    pointer-events: none;
                    opacity: 0;
                    transition: opacity 0.12s ease, transform 0.12s ease;
                }
                #ef-scrub-hud.show {
                    opacity: 1;
                    transform: translate(-50%, -50%) scale(1);
                }
                #ef-scrub-delta {
                    font-size: 13px;
                    font-weight: 700;
                    color: #f9a8d4;
                    margin-bottom: 4px;
                }
                #ef-scrub-time {
                    font-size: 16px;
                    font-weight: 700;
                    color: #fff;
                    font-variant-numeric: tabular-nums;
                    margin-bottom: 8px;
                }
                #ef-scrub-bar {
                    width: 100%;
                    height: 4px;
                    border-radius: 999px;
                    background: rgba(255, 255, 255, 0.24);
                    overflow: hidden;
                }
                #ef-scrub-bar-fill {
                    width: 0%;
                    height: 100%;
                    background: linear-gradient(90deg, #eb6395, #ff4d79);
                    border-radius: 999px;
                }
                #ef-scrub-scale {
                    margin-top: 8px;
                    display: inline-block;
                    padding: 2px 9px;
                    border-radius: 999px;
                    font-size: 11px;
                    font-weight: 700;
                    color: #e5e7eb;
                    background: rgba(255, 255, 255, 0.12);
                }
                #ef-scrub-scale.boost {
                    color: #fff;
                    background: rgba(235, 99, 149, 0.85);
                }
                #ef-scrub-scale.fine {
                    color: #cffafe;
                    background: rgba(14, 165, 233, 0.55);
                }
                #ef-scrub-hint {
                    margin-top: 4px;
                    font-size: 10px;
                    color: rgba(255, 255, 255, 0.62);
                }
            `);
        }

        let hud = document.getElementById('ef-scrub-hud');
        if (!hud) {
            hud = document.createElement('div');
            hud.id = 'ef-scrub-hud';
            hud.innerHTML = `
                <div id="ef-scrub-delta">⏩ +0秒</div>
                <div id="ef-scrub-time">0:00 / 0:00</div>
                <div id="ef-scrub-bar"><div id="ef-scrub-bar-fill"></div></div>
                <div id="ef-scrub-scale">標準範圍 1x</div>
                <div id="ef-scrub-hint">⬆️ 上滑加大範圍 · ⬇️ 下滑精準微調</div>
            `;
            overlay.appendChild(hud);
        }
        return hud;
    }

    function updateScrubHud(targetTime, duration, deltaSec, scale = 1, scaleLabel = '標準範圍 1x') {
        const hud = ensureScrubHud();
        if (!hud) return;
        const deltaEl = hud.querySelector('#ef-scrub-delta');
        const timeEl = hud.querySelector('#ef-scrub-time');
        const fillEl = hud.querySelector('#ef-scrub-bar-fill');
        const scaleEl = hud.querySelector('#ef-scrub-scale');

        const rounded = Math.round(deltaSec);
        if (deltaEl) {
            if (rounded > 0) deltaEl.textContent = `⏩ +${rounded}秒`;
            else if (rounded < 0) deltaEl.textContent = `⏪ ${rounded}秒`;
            else deltaEl.textContent = '↔ 0秒';
        }
        if (timeEl) {
            timeEl.textContent = `${formatTime(targetTime)} / ${formatTime(duration)}`;
        }
        if (fillEl && duration > 0) {
            fillEl.style.width = `${Math.max(0, Math.min(100, (targetTime / duration) * 100))}%`;
        }
        if (scaleEl) {
            scaleEl.textContent = scaleLabel;
            scaleEl.classList.toggle('boost', scale > 1);
            scaleEl.classList.toggle('fine', scale < 1);
        }
        hud.classList.add('show');
    }

    function hideScrubHud() {
        document.getElementById('ef-scrub-hud')?.classList.remove('show');
    }

    function attachVideoGestures(slide, video, item, index) {
        ensureScrubHud();
        video.addEventListener('contextmenu', (e) => e.preventDefault());
        slide.addEventListener('contextmenu', (e) => {
            if (e.target === video || e.target === slide) e.preventDefault();
        });

        let pointerDown = false;
        let activePointerId = null;
        let startX = 0;
        let startY = 0;
        let moved = false;
        let dragAxis = null; // null | 'x' | 'y'
        let scrubOriginY = 0;
        let lastClientX = 0;
        let scrubStartTime = 0;
        let scrubTargetTime = 0;
        let isLongPressing = false;
        let longPressTimer = null;
        let lastTapTime = 0;
        let singleTapTimer = null;

        const speedPill = () => document.getElementById('ef-speed-pill');

        const endLongPress = () => {
            clearTimeout(longPressTimer);
            longPressTimer = null;
            if (isLongPressing) {
                isLongPressing = false;
                video.playbackRate = config.playbackRate;
                speedPill()?.classList.remove('show');
                document.getElementById('ef-feed-overlay')?.classList.remove('speed-boosting');
                return true;
            }
            return false;
        };

        const endScrub = (commit) => {
            if (dragAxis !== 'x') return false;
            dragAxis = null;
            delete slide.dataset.efScrubbing;
            hideScrubHud();

            if (activePointerId !== null) {
                try { video.releasePointerCapture(activePointerId); } catch (_) {}
            }

            if (commit && Number.isFinite(video.duration) && video.duration > 0) {
                video.currentTime = scrubTargetTime;
            } else if (Number.isFinite(video.duration) && video.duration > 0) {
                const progress = slide.querySelector('.ef-progress');
                const timeText = slide.querySelector('.ef-time-text');
                if (progress) progress.value = String((video.currentTime / video.duration) * 100);
                if (timeText) timeText.textContent = `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
            }
            return true;
        };

        // 雙指縮放（1x～3.5x）與放大後單指平移
        let isPinching = false;
        let pinchStartDist = 0;
        let pinchStartScale = 1;
        let pinchStartMidX = 0;
        let pinchStartMidY = 0;
        let pinchStartTx = 0;
        let pinchStartTy = 0;
        let isZoomPanning = false;
        let panStartX = 0;
        let panStartY = 0;
        let panOriginTx = 0;
        let panOriginTy = 0;

        video.addEventListener(
            'touchstart',
            (e) => {
                if (index !== activeSlideIndex) return;
                if (e.touches && e.touches.length === 2) {
                    isPinching = true;
                    isZoomPanning = false;
                    pointerDown = false;
                    clearTimeout(longPressTimer);
                    clearTimeout(singleTapTimer);
                    if (dragAxis === 'x') endScrub(false);
                    endLongPress();

                    const [t1, t2] = [e.touches[0], e.touches[1]];
                    pinchStartDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
                    pinchStartScale = videoTransform.scale;
                    pinchStartMidX = (t1.clientX + t2.clientX) / 2;
                    pinchStartMidY = (t1.clientY + t2.clientY) / 2;
                    pinchStartTx = videoTransform.tx;
                    pinchStartTy = videoTransform.ty;
                } else if (e.touches && e.touches.length === 1 && videoTransform.scale > 1.02) {
                    isZoomPanning = true;
                    panStartX = e.touches[0].clientX;
                    panStartY = e.touches[0].clientY;
                    panOriginTx = videoTransform.tx;
                    panOriginTy = videoTransform.ty;
                }
            },
            { passive: true }
        );

        video.addEventListener(
            'touchmove',
            (e) => {
                if (isPinching && e.touches && e.touches.length === 2) {
                    if (e.cancelable) e.preventDefault();
                    const [t1, t2] = [e.touches[0], e.touches[1]];
                    const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
                    const midX = (t1.clientX + t2.clientX) / 2;
                    const midY = (t1.clientY + t2.clientY) / 2;

                    videoTransform.scale = Math.max(1, Math.min(3.5, pinchStartScale * (dist / pinchStartDist)));
                    videoTransform.tx = pinchStartTx + (midX - pinchStartMidX);
                    videoTransform.ty = pinchStartTy + (midY - pinchStartMidY);
                    applyActiveVideoTransform(false);
                    return;
                }
                if (isZoomPanning && videoTransform.scale > 1.02 && e.touches && e.touches.length === 1) {
                    if (e.cancelable) e.preventDefault();
                    videoTransform.tx = panOriginTx + (e.touches[0].clientX - panStartX);
                    videoTransform.ty = panOriginTy + (e.touches[0].clientY - panStartY);
                    applyActiveVideoTransform(false);
                    return;
                }
                if (dragAxis === 'x' && e.cancelable) {
                    e.preventDefault();
                }
            },
            { passive: false }
        );

        const handlePinchEnd = (e) => {
            if (isPinching && (!e.touches || e.touches.length < 2)) {
                isPinching = false;
                if (videoTransform.scale <= 1.06) {
                    videoTransform.scale = 1;
                    videoTransform.tx = 0;
                    videoTransform.ty = 0;
                    applyActiveVideoTransform(true);
                }
            }
            if (isZoomPanning && (!e.touches || e.touches.length === 0)) {
                isZoomPanning = false;
            }
        };
        video.addEventListener('touchend', handlePinchEnd, { passive: true });
        video.addEventListener('touchcancel', handlePinchEnd, { passive: true });

        video.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            pointerDown = true;
            activePointerId = e.pointerId;
            moved = false;
            dragAxis = null;
            isLongPressing = false;
            startX = e.clientX;
            startY = e.clientY;

            clearTimeout(longPressTimer);
            longPressTimer = setTimeout(() => {
                if (!pointerDown || moved || dragAxis) return;
                isLongPressing = true;
                clearTimeout(singleTapTimer);
                const boostRate = config.playbackRate >= LONG_PRESS_SPEED ? 2.5 : LONG_PRESS_SPEED;
                video.playbackRate = boostRate;
                if (video.paused) video.play().catch(() => {});
                closeAllSideMoreMenus();
                document.getElementById('ef-feed-overlay')?.classList.add('speed-boosting');
                const pill = speedPill();
                if (pill) {
                    pill.textContent = `⏩ ${boostRate}x 倍速播放中`;
                    pill.classList.add('show');
                }
            }, 300);
        });

        video.addEventListener('pointermove', (e) => {
            if (!pointerDown || e.pointerId !== activePointerId) return;
            if (isLongPressing || isPinching || videoTransform.scale > 1.02) return;

            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            if (!dragAxis) {
                if (Math.hypot(dx, dy) <= 12) return;
                moved = true;
                clearTimeout(longPressTimer);
                clearTimeout(singleTapTimer);

                if (
                    Math.abs(dx) > 20 &&
                    Math.abs(dx) > Math.abs(dy) * 1.65 &&
                    Number.isFinite(video.duration) &&
                    video.duration > 0
                ) {
                    dragAxis = 'x';
                    scrubOriginY = e.clientY;
                    lastClientX = e.clientX;
                    scrubStartTime = video.currentTime;
                    scrubTargetTime = video.currentTime;
                    slide.dataset.efScrubbing = '1';
                    try { video.setPointerCapture(e.pointerId); } catch (_) {}
                    updateScrubHud(scrubTargetTime, video.duration, 0, 1, '標準範圍 1x');
                } else {
                    dragAxis = 'y';
                    return;
                }
            }

            if (dragAxis === 'x') {
                const duration = video.duration;
                if (!Number.isFinite(duration) || duration <= 0) return;

                const offsetY = scrubOriginY - e.clientY;
                let scale = 1;
                let scaleLabel = '標準範圍 1x';
                if (offsetY >= 150) {
                    scale = 5;
                    scaleLabel = '🚀 極速大範圍 5x';
                } else if (offsetY >= 95) {
                    scale = 3;
                    scaleLabel = '⚡ 大範圍 3x';
                } else if (offsetY >= 40) {
                    scale = 2;
                    scaleLabel = '⏩ 加大範圍 2x';
                } else if (offsetY <= -95) {
                    scale = 0.25;
                    scaleLabel = '🎯 超精準微調 0.25x';
                } else if (offsetY <= -40) {
                    scale = 0.5;
                    scaleLabel = '🔍 精準微調 0.5x';
                }

                const rect = slide.getBoundingClientRect();
                const stepX = e.clientX - lastClientX;
                lastClientX = e.clientX;

                const baseSpanSec = duration <= 90 ? duration : Math.min(duration * 0.6, 150);
                const deltaStep = (stepX / Math.max(rect.width, 200)) * baseSpanSec * scale;

                scrubTargetTime = Math.max(0, Math.min(duration, scrubTargetTime + deltaStep));
                const actualDelta = scrubTargetTime - scrubStartTime;

                updateScrubHud(scrubTargetTime, duration, actualDelta, scale, scaleLabel);

                const progress = slide.querySelector('.ef-progress');
                const timeText = slide.querySelector('.ef-time-text');
                if (progress) progress.value = String((scrubTargetTime / duration) * 100);
                if (timeText) timeText.textContent = `${formatTime(scrubTargetTime)} / ${formatTime(duration)}`;
            }
        });

        const handlePointerEnd = (e, isCancel = false) => {
            if (!pointerDown || e.pointerId !== activePointerId) return;
            pointerDown = false;

            const wasScrubbing = endScrub(!isCancel);
            activePointerId = null;
            if (wasScrubbing) return;

            const wasLongPress = endLongPress();
            if (wasLongPress || isCancel || moved) return;

            const now = Date.now();
            const tapDelta = now - lastTapTime;

            if (tapDelta > 0 && tapDelta < 240) {
                clearTimeout(singleTapTimer);
                lastTapTime = 0;
                const rect = slide.getBoundingClientRect();
                const ratioX = (e.clientX - rect.left) / Math.max(rect.width, 1);

                if (ratioX < 0.33) {
                    seekSlideVideo(slide, video, -DOUBLE_TAP_SEEK_SEC);
                } else if (ratioX > 0.67) {
                    seekSlideVideo(slide, video, DOUBLE_TAP_SEEK_SEC);
                } else {
                    toggleFavorite(item, true);
                    spawnHeartBurst(slide, e.clientX, e.clientY);
                }
            } else {
                lastTapTime = now;
                const tapY = e.clientY;
                clearTimeout(singleTapTimer);
                singleTapTimer = setTimeout(() => {
                    lastTapTime = 0;
                    const rect = slide.getBoundingClientRect();
                    const ratioY = (tapY - rect.top) / Math.max(rect.height, 1);

                    if (ratioY < 0.33) {
                        if (activeSlideIndex > 0) {
                            scrollToSlide(activeSlideIndex - 1, 'smooth');
                        } else if (!IS_ALBUM_PAGE && feedMode === 'explore' && buildPrevPageUrl(INITIAL_NORMALIZED_URL)) {
                            loadPrevPage(true);
                        } else {
                            showToast('已經是第一個影片了');
                        }
                    } else if (ratioY > 0.67) {
                        const list = getActiveFeedList();
                        if (activeSlideIndex < list.length - 1) {
                            scrollToSlide(activeSlideIndex + 1, 'smooth');
                        } else {
                            scrollToSlide(slideElements.length, 'smooth');
                        }
                    } else {
                        togglePlaySlide(index);
                    }
                }, 240);
            }
        };

        video.addEventListener('pointerup', (e) => handlePointerEnd(e, false));
        video.addEventListener('pointercancel', (e) => handlePointerEnd(e, true));
        video.addEventListener('pointerleave', (e) => {
            if (pointerDown && dragAxis !== 'x' && e.pointerType === 'mouse') {
                pointerDown = false;
                activePointerId = null;
                endLongPress();
            }
        });
    }

    function formatFavShortLabel(favItem) {
        if (!favItem) return '收藏';
        if (!favItem.category) return '已收藏';
        return favItem.category.length > 4 ? `${favItem.category.slice(0, 4)}…` : favItem.category;
    }

    function appendSlideToFeed(item, index) {
        const scroller = document.getElementById('ef-feed-scroller');
        const tail = document.getElementById('ef-feed-tail');
        if (!scroller || !tail) return;

        const wasOnTail = feedOpen && slideElements.length > 0 && activeSlideIndex >= slideElements.length;

        const slide = document.createElement('div');
        slide.className = 'ef-slide';
        slide.dataset.slideIndex = String(index);
        slide.dataset.videoSrc = item.src;

        const favItem = getFavoriteItem(item.src);
        const liked = !!favItem;
        const cleanAuthor = String(item.author || '').replace(/^@+/, '').trim();
        const isCurrentBinge = feedMode === 'author' && cleanAuthor.toLowerCase() === currentBingeAuthor.toLowerCase();

        slide.innerHTML = `
            <video
                playsinline
                webkit-playsinline
                preload="none"
                poster="${escapeHtml(item.poster)}"
                data-src="${escapeHtml(item.src)}"
            ></video>
            <div class="ef-pause-indicator">▶</div>
            <div class="ef-side-actions">
                <div class="ef-action-wrap">
                    <button class="ef-action-btn ef-btn-prev-video" type="button" title="上一個影片 (W / ↑)">▲</button>
                    <span class="ef-action-label">上一部</span>
                </div>
                <div class="ef-action-wrap">
                    <button class="ef-action-btn ef-btn-next-video" type="button" title="下一個影片 (S / ↓)">▼</button>
                    <span class="ef-action-label">下一部</span>
                </div>
                <div class="ef-action-wrap">
                    <button class="ef-action-btn ef-btn-fav ${liked ? 'is-fav' : ''}" type="button" title="收藏並選擇類別 (L)">${liked ? '❤️' : '🤍'}</button>
                    <span class="ef-action-label ef-lbl-fav">${escapeHtml(formatFavShortLabel(favItem))}</span>
                </div>
                <div class="ef-action-wrap">
                    <button class="ef-action-btn ef-btn-skip-album" type="button" title="跳過本篇剩餘影片，直接看下一篇 (N)">⏭️</button>
                    <span class="ef-action-label">下一篇</span>
                </div>
                <div class="ef-action-wrap">
                    <button class="ef-action-btn ef-btn-speed" type="button" title="切換倍速 (R)">${formatRateLabel(config.playbackRate)}</button>
                    <span class="ef-action-label">倍速</span>
                </div>
                <div class="ef-action-wrap">
                    <button class="ef-action-btn ef-btn-mute" type="button" title="靜音切換 (M)">${feedMuted ? '🔇' : '🔊'}</button>
                    <span class="ef-action-label ef-lbl-mute">${feedMuted ? '靜音' : '聲音'}</span>
                </div>
                <div class="ef-action-wrap ef-side-more-wrap">
                    <button class="ef-action-btn ef-btn-more" type="button" title="展開更多操作">⋯</button>
                    <span class="ef-action-label">更多</span>
                    <div class="ef-side-more-menu">
                        <div class="ef-action-wrap">
                            <button class="ef-action-btn ef-btn-block-author" type="button" title="封鎖此作者 (B)">🚫</button>
                            <span class="ef-action-label">封鎖作者</span>
                        </div>
                        <div class="ef-action-wrap">
                            <button class="ef-action-btn ef-btn-loop" type="button" title="單片循環 / 播完連播">${config.feedAutoNext ? '⏬' : '🔁'}</button>
                            <span class="ef-action-label ef-lbl-loop">${config.feedAutoNext ? '連播' : '循環'}</span>
                        </div>
                        <div class="ef-action-wrap">
                            <button class="ef-action-btn ef-btn-rotate" type="button" title="旋轉畫面 90° (O)">🔄</button>
                            <span class="ef-action-label">旋轉90°</span>
                        </div>
                        <div class="ef-action-wrap">
                            <button class="ef-action-btn ef-btn-fit" type="button" title="切換畫面比例">${config.feedCoverMode ? '🔲' : '🖼️'}</button>
                            <span class="ef-action-label ef-lbl-fit">${config.feedCoverMode ? '滿版' : '完整'}</span>
                        </div>
                        <div class="ef-action-wrap">
                            <a class="ef-action-btn" href="${escapeHtml(item.albumUrl)}" target="_blank" rel="noopener" title="開啟原相簿">🔗</a>
                            <span class="ef-action-label">原相簿</span>
                        </div>
                    </div>
                </div>
            </div>
            <div class="ef-slide-bottom">
                <div class="ef-slide-meta-row">
                    ${cleanAuthor ? `
                        <button class="ef-slide-author-btn" type="button" title="${isCurrentBinge ? '點擊開啟作者主頁' : '點擊快速追刷這位作者的全部豎屏影片'}">
                            <span>@${escapeHtml(cleanAuthor)}</span>
                            <span class="ef-slide-author-tag">${isCurrentBinge ? '主頁 ↗' : '追片 ▸'}</span>
                        </button>
                        <button class="ef-slide-follow-btn ${isAuthorFollowed(cleanAuthor) ? 'is-followed' : ''}" data-author="${escapeHtml(cleanAuthor)}" type="button" title="追蹤／取消追蹤這位作者">${isAuthorFollowed(cleanAuthor) ? '★ 已追蹤' : '＋ 追蹤'}</button>
                    ` : ''}
                    <span class="ef-album-pos"></span>
                </div>
                <div class="ef-slide-title">${escapeHtml(item.title)}</div>
                <div class="ef-progress-wrap">
                    <input class="ef-progress" type="range" min="0" max="100" step="0.1" value="0">
                    <span class="ef-time-text">0:00 / 0:00</span>
                </div>
            </div>
        `;

        const video = slide.querySelector('video');
        const progress = slide.querySelector('.ef-progress');
        const timeText = slide.querySelector('.ef-time-text');
        let isSeeking = false;

        attachVideoGestures(slide, video, item, index);

        const authorBtn = slide.querySelector('.ef-slide-author-btn');
        if (authorBtn) {
            authorBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (isCurrentBinge) {
                    const url = item.authorUrl || buildAuthorProfileUrl(cleanAuthor);
                    if (url) window.open(url, '_blank', 'noopener');
                } else {
                    openAuthorFeed(cleanAuthor, item.authorUrl, item.src);
                }
            });
        }
        const followBtn = slide.querySelector('.ef-slide-follow-btn');
        if (followBtn) {
            followBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleFollowAuthor(cleanAuthor, item.authorUrl);
            });
        }

        video.addEventListener('ended', () => {
            if (!feedOpen || index !== activeSlideIndex) return;
            const list = getActiveFeedList();
            if (config.feedAutoNext && index + 1 < list.length) {
                scrollToSlide(index + 1, 'smooth');
            } else {
                video.currentTime = 0;
                video.playbackRate = config.playbackRate;
                video.muted = video.dataset.efTempMuted === '1' ? true : feedMuted;
                video.play().catch(() => {});
            }
        });

        video.addEventListener('timeupdate', () => {
            if (isSeeking || slide.dataset.efScrubbing === '1' || !video.duration) return;
            progress.value = String((video.currentTime / video.duration) * 100);
            timeText.textContent = `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
        });

        video.addEventListener('loadedmetadata', () => {
            video.playbackRate = config.playbackRate;
            timeText.textContent = `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
            if (Number.isFinite(video.duration) && video.duration > 0) {
                saveVideoDuration(item.src, video.duration);
                const minSec = Number(config.minVideoDuration) || 0;
                if (
                    feedOpen &&
                    (feedMode === 'explore' || feedMode === 'author') &&
                    minSec > 0 &&
                    video.duration < minSec &&
                    index === activeSlideIndex &&
                    !feedIsTouching
                ) {
                    const list = getActiveFeedList();
                    if (index + 1 < list.length && shortSkipStreak < 15) {
                        shortSkipStreak++;
                        video.pause();
                        showToast(`⏩ 已略過過短片段 (${Math.round(video.duration)}秒 < ${minSec}秒)`);
                        scrollToSlide(index + 1, 'auto');
                        activateSlide(index + 1);
                    }
                } else if (index === activeSlideIndex && video.duration >= minSec) {
                    shortSkipStreak = 0;
                }
            }
        });

        video.addEventListener('play', () => {
            slide.classList.remove('paused');
            if (video.dataset.efTempMuted !== '1') {
                video.muted = feedMuted;
            }
            if (!document.getElementById('ef-speed-pill')?.classList.contains('show')) {
                video.playbackRate = config.playbackRate;
            }
        });
        video.addEventListener('pause', () => slide.classList.add('paused'));

        const stopProp = (e) => e.stopPropagation();
        progress.addEventListener('click', stopProp);
        progress.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            isSeeking = true;
        });
        progress.addEventListener('input', (e) => {
            e.stopPropagation();
            if (video.duration) {
                const target = (Number(progress.value) / 100) * video.duration;
                video.currentTime = target;
                timeText.textContent = `${formatTime(target)} / ${formatTime(video.duration)}`;
            }
        });
        progress.addEventListener('change', (e) => {
            e.stopPropagation();
            isSeeking = false;
        });
        progress.addEventListener('pointerup', (e) => {
            e.stopPropagation();
            isSeeking = false;
        });

        const moreBtn = slide.querySelector('.ef-btn-more');
        const moreMenu = slide.querySelector('.ef-side-more-menu');
        moreBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = !moreMenu.classList.contains('open');
            closeAllSideMoreMenus(willOpen ? moreMenu : null);
            moreMenu.classList.toggle('open', willOpen);
            moreBtn.classList.toggle('open', willOpen);
        });
        moreMenu.addEventListener('click', (e) => e.stopPropagation());

        slide.querySelector('.ef-btn-prev-video').addEventListener('click', (e) => {
            e.stopPropagation();
            closeAllSideMoreMenus();
            if (activeSlideIndex > 0) {
                scrollToSlide(activeSlideIndex - 1, 'smooth');
            } else {
                showToast('已經是第一個影片了');
            }
        });
        slide.querySelector('.ef-btn-next-video').addEventListener('click', (e) => {
            e.stopPropagation();
            closeAllSideMoreMenus();
            const list = getActiveFeedList();
            if (activeSlideIndex < list.length - 1) {
                scrollToSlide(activeSlideIndex + 1, 'smooth');
            } else {
                scrollToSlide(slideElements.length, 'smooth');
            }
        });
        slide.querySelector('.ef-btn-fav').addEventListener('click', (e) => {
            e.stopPropagation();
            closeAllSideMoreMenus();
            openCategoryPicker(item);
        });
        slide.querySelector('.ef-btn-skip-album').addEventListener('click', (e) => {
            e.stopPropagation();
            skipToNextAlbum();
        });
        slide.querySelector('.ef-btn-block-author').addEventListener('click', (e) => {
            e.stopPropagation();
            closeAllSideMoreMenus();
            blockAuthor(cleanAuthor);
        });
        slide.querySelector('.ef-btn-speed').addEventListener('click', (e) => {
            e.stopPropagation();
            cyclePlaybackRate();
        });
        slide.querySelector('.ef-btn-mute').addEventListener('click', (e) => {
            e.stopPropagation();
            toggleFeedMute();
        });
        slide.querySelector('.ef-btn-loop').addEventListener('click', (e) => {
            e.stopPropagation();
            toggleFeedAutoNext();
        });
        slide.querySelector('.ef-btn-rotate').addEventListener('click', (e) => {
            e.stopPropagation();
            rotateActiveVideo();
        });
        slide.querySelector('.ef-btn-fit').addEventListener('click', (e) => {
            e.stopPropagation();
            toggleFeedFitMode();
        });

        scroller.insertBefore(slide, tail);
        slideElements[index] = slide;

        const activeList = getActiveFeedList();
        if (feedOpen && activeList.length === 1) {
            scrollToSlide(0, 'auto');
            activateSlide(0);
        } else if (wasOnTail && !feedIsTouching) {
            scrollToSlide(index, 'auto');
            activateSlide(index);
        } else if (feedOpen && !feedIsTouching) {
            layoutFeedSlides(activeSlideIndex, 0, false);
        } else {
            slide.style.display = 'none';
        }

        updateFeedCounter();
        updateFeedTailText();
    }

    function rebuildFeedSlides(targetIndex = 0) {
        const scroller = document.getElementById('ef-feed-scroller');
        if (!scroller) return;

        clearTimeout(feedScrollSettleTimer);
        feedProgrammaticScrolling = false;
        pendingSkipAlbumUrl = null;
        closeAllSideMoreMenus();
        hideUnmuteHint();
        pauseAllFeedVideos();

        slideElements.forEach((el) => {
            if (el) el.remove();
        });
        slideElements = [];

        const list = getActiveFeedList();
        list.forEach((item, idx) => appendSlideToFeed(item, idx));

        updateModeTabLabels();
        updateAuthorBarUI();
        updateFavCategoryBarUI();
        updateFeedCounter();
        updateFeedTailText();

        if (list.length > 0) {
            const clamped = Math.max(0, Math.min(targetIndex, list.length - 1));
            activeSlideIndex = clamped;
            scrollToSlide(clamped, 'auto');
            if (feedOpen) {
                activateSlide(clamped);
                requestAnimationFrame(() => {
                    if (feedOpen && !feedIsTouching) {
                        scrollToSlide(clamped, 'auto');
                    }
                });
            }
        } else {
            activeSlideIndex = 0;
            layoutFeedSlides(0, 0, false);
        }
    }

    function switchFeedMode(mode, jumpToIndex = null, favCat = null) {
        if (feedMode === 'explore') exploreLastIndex = activeSlideIndex;
        if (feedMode === 'favorites') favoritesLastIndex = activeSlideIndex;
        if (feedMode === 'author' && mode !== 'author') {
            resetAuthorBingeState();
        }
        if (mode === 'favorites' && favCat !== null) {
            activeFavCategory = favCat;
        }

        feedMode = mode;
        document.getElementById('ef-tab-explore')?.classList.toggle('active', mode === 'explore');
        document.getElementById('ef-tab-fav')?.classList.toggle('active', mode === 'favorites');
        updateAuthorBarUI();
        updateFavCategoryBarUI();

        const targetIdx = jumpToIndex !== null
            ? jumpToIndex
            : (mode === 'favorites' ? favoritesLastIndex : exploreLastIndex);

        rebuildFeedSlides(targetIdx);
    }

    function updateModeTabLabels() {
        const expTab = document.getElementById('ef-tab-explore');
        const favTab = document.getElementById('ef-tab-fav');
        if (expTab) expTab.textContent = `探索 (${feedVideos.length})`;
        if (favTab) favTab.textContent = `❤️ (${favorites.length})`;
    }

    function activateSlide(index) {
        if (videoTransform.slideIndex !== index && (videoTransform.rotate !== 0 || videoTransform.scale > 1.01)) {
            resetActiveVideoTransform(true);
        }
        activeSlideIndex = index;
        const myToken = ++playAttemptToken;
        closeAllSideMoreMenus();
        hideUnmuteHint();

        if (feedMode === 'explore') exploreLastIndex = index;
        else if (feedMode === 'favorites') favoritesLastIndex = index;

        updateFeedCounter();
        updateAlbumPositionBadge(index);
        if (feedMode === 'explore' && feedVideos[index]) {
            recordWatchHistory(feedVideos[index], index);
        }

        clearTimeout(feedUnloadTimer);
        slideElements.forEach((slide, i) => {
            if (!slide) return;
            const video = slide.querySelector('video');
            if (!video) return;

            const dist = Math.abs(i - index);
            if (dist <= 2) {
                if (!video.getAttribute('src') && video.dataset.src) {
                    video.setAttribute('src', video.dataset.src);
                    video.preload = i === index ? 'auto' : 'metadata';
                }
            }

            if (i !== index && !video.paused) {
                video.pause();
            }
        });

        // 延後至完全靜止再釋放遠端影片記憶體，避免滑動途中呼叫 video.load() 干擾 scroll-snap
        feedUnloadTimer = setTimeout(() => {
            if (!feedOpen || feedIsTouching || Date.now() - feedLastScrollAt < 350) return;
            slideElements.forEach((slide, i) => {
                if (!slide || Math.abs(i - activeSlideIndex) <= 4) return;
                const video = slide.querySelector('video');
                if (video && video.getAttribute('src')) {
                    video.pause();
                    delete video.dataset.efTempMuted;
                    video.removeAttribute('src');
                    video.load();
                }
            });
        }, 450);

        const currentSlide = slideElements[index];
        if (currentSlide) {
            const video = currentSlide.querySelector('video');
            if (video) {
                delete video.dataset.efTempMuted;
                video.muted = feedMuted;
                video.playbackRate = config.playbackRate;
                const playPromise = video.play();
                if (playPromise && typeof playPromise.catch === 'function') {
                    playPromise.catch((err) => {
                        // 忽略過期滑動或切換造成的 AbortError，絕不再自動把全域 feedMuted 改為靜音
                        if (myToken !== playAttemptToken || !feedOpen || index !== activeSlideIndex) return;
                        if (err && err.name === 'AbortError') return;

                        if (err && err.name === 'NotAllowedError' && !feedMuted) {
                            video.dataset.efTempMuted = '1';
                            video.muted = true;
                            showUnmuteHint();
                            video.play().catch(() => {});
                        }
                    });
                }
            }
        }

        if (feedMode === 'explore' && !IS_ALBUM_PAGE) {
            // 1) 上一頁背景預載：位於目前列表前 3 部且存在上一頁時，先在背景抓取並插入前方
            if (index <= 2 && !isLoadingPrevPage && Date.now() >= prevPageCooldownUntil) {
                const firstCard = document.querySelector('.album[data-ef-real-page], div[id^="album-"][data-ef-real-page]');
                const prevUrl = buildPrevPageUrl(firstCard?.dataset?.efPageUrl || INITIAL_NORMALIZED_URL);
                if (prevUrl && !loadedPageUrls.has(prevUrl)) {
                    loadPrevPage(false);
                }
            }

            // 2) 下一頁智慧預載：
            //    (a) 目前這頁剩下 2 部影片以內 (remaining <= 2)
            //    (b) 或者最後一篇有超過 2 部影片，且滑到了最後一篇的第 1 部
            if (nextPageUrl && !isLoadingNextPage) {
                const total = feedVideos.length;
                const remaining = total - 1 - index;
                let shouldPreloadNext = remaining <= 2;

                if (!shouldPreloadNext && total > 0) {
                    const lastAlbumUrl = feedVideos[total - 1]?.albumUrl;
                    if (lastAlbumUrl) {
                        const lastAlbumFirstIdx = feedVideos.findIndex((v) => v && v.albumUrl === lastAlbumUrl);
                        const lastAlbumCount = total - lastAlbumFirstIdx;
                        if (lastAlbumCount > 2 && index >= lastAlbumFirstIdx) {
                            shouldPreloadNext = true;
                        }
                    }
                }

                if (shouldPreloadNext) {
                    loadNextPage(false);
                }
            }
        } else if (feedMode === 'author' && index >= authorVideos.length - 3 && authorNextPageUrl && !authorIsLoadingPage) {
            loadAuthorProfilePage(authorNextPageUrl, authorSessionId);
        }
    }

    function pauseAllFeedVideos() {
        slideElements.forEach((slide) => {
            const v = slide?.querySelector('video');
            if (v && !v.paused) v.pause();
        });
    }

    function togglePlaySlide(index) {
        const slide = slideElements[index];
        const video = slide?.querySelector('video');
        if (!video) return;
        if (video.paused) {
            delete video.dataset.efTempMuted;
            hideUnmuteHint();
            video.muted = feedMuted;
            video.playbackRate = config.playbackRate;
            video.play().catch(() => {});
        } else {
            video.pause();
        }
    }

    function scrollToSlide(targetIndex, behavior = 'smooth', fromDrag = false) {
        const scroller = document.getElementById('ef-feed-scroller');
        if (!scroller) return;
        const clamped = Math.max(0, Math.min(targetIndex, slideElements.length));
        clearTimeout(feedScrollSettleTimer);
        feedLastScrollAt = Date.now();

        const diff = clamped - activeSlideIndex;
        if (behavior === 'auto' || behavior === 'instant' || diff === 0 || Math.abs(diff) > 1) {
            feedProgrammaticScrolling = false;
            activeSlideIndex = clamped;
            layoutFeedSlides(clamped, 0, false);
            return;
        }

        // 相鄰滑動（上／下 1 部）：執行 60fps 平滑滑動過渡
        const leavingIdx = activeSlideIndex;
        const leavingEl = getSlideElementAt(leavingIdx);
        const enteringEl = getSlideElementAt(clamped);

        if (!fromDrag) {
            layoutFeedSlides(leavingIdx, 0, false);
            void scroller.offsetHeight;
        }

        pauseSlideVideoOnly(leavingIdx);
        feedProgrammaticScrolling = true;
        activeSlideIndex = clamped;

        const ease = 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)';
        if (leavingEl) {
            leavingEl.style.display = 'flex';
            leavingEl.style.pointerEvents = 'none';
            leavingEl.style.zIndex = '1';
            leavingEl.style.transition = ease;
            leavingEl.style.transform = `translate3d(0, ${diff > 0 ? -100 : 100}%, 0)`;
        }
        if (enteringEl) {
            enteringEl.style.display = 'flex';
            enteringEl.style.pointerEvents = 'auto';
            enteringEl.style.zIndex = '2';
            enteringEl.style.transition = ease;
            enteringEl.style.transform = 'translate3d(0, 0%, 0)';
        }

        feedScrollSettleTimer = setTimeout(() => {
            finishSlideTransition(clamped);
        }, 290);
    }

    function cyclePlaybackRate() {
        const idx = SPEED_STEPS.indexOf(config.playbackRate);
        config.playbackRate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
        saveConfig();

        const currentVideo = slideElements[activeSlideIndex]?.querySelector('video');
        if (currentVideo) currentVideo.playbackRate = config.playbackRate;

        syncFeedActionButtons();
        showToast(`播放速度：${formatRateLabel(config.playbackRate)}`);
    }

    function toggleFeedMute() {
        const currentVideo = slideElements[activeSlideIndex]?.querySelector('video');
        if (!feedMuted && currentVideo?.dataset.efTempMuted === '1') {
            // 若目前是瀏覽器暫時靜音狀態，按聲音鍵直接恢復有聲而非轉成全域靜音
            delete currentVideo.dataset.efTempMuted;
            currentVideo.muted = false;
            hideUnmuteHint();
            syncFeedActionButtons();
            showToast('🔊 已恢復聲音');
            return;
        }

        feedMuted = !feedMuted;
        hideUnmuteHint();
        if (currentVideo) {
            delete currentVideo.dataset.efTempMuted;
            currentVideo.muted = feedMuted;
        }
        syncFeedActionButtons();
        showToast(feedMuted ? '🔇 已切換靜音' : '🔊 已開啟聲音');
    }

    function toggleFeedAutoNext() {
        config.feedAutoNext = !config.feedAutoNext;
        saveConfig();
        syncFeedActionButtons();
        showToast(config.feedAutoNext ? '已切換：播完自動滑下一部' : '已切換：單片循環播放');
    }

    function toggleFeedFitMode() {
        config.feedCoverMode = !config.feedCoverMode;
        saveConfig();
        const overlay = document.getElementById('ef-feed-overlay');
        if (overlay) overlay.classList.toggle('cover-mode', config.feedCoverMode);
        syncFeedActionButtons();
    }

    function syncFavButtons() {
        document.querySelectorAll('.ef-slide[data-video-src]').forEach((slide) => {
            const favItem = getFavoriteItem(slide.dataset.videoSrc);
            const liked = !!favItem;
            const btn = slide.querySelector('.ef-btn-fav');
            const lbl = slide.querySelector('.ef-lbl-fav');
            if (btn) {
                btn.textContent = liked ? '❤️' : '🤍';
                btn.classList.toggle('is-fav', liked);
            }
            if (lbl) lbl.textContent = formatFavShortLabel(favItem);
        });
    }

    function syncFeedActionButtons() {
        document.querySelectorAll('.ef-btn-speed').forEach((b) => (b.textContent = formatRateLabel(config.playbackRate)));
        document.querySelectorAll('.ef-btn-mute').forEach((b) => (b.textContent = feedMuted ? '🔇' : '🔊'));
        document.querySelectorAll('.ef-lbl-mute').forEach((l) => (l.textContent = feedMuted ? '靜音' : '聲音'));
        document.querySelectorAll('.ef-btn-loop').forEach((b) => (b.textContent = config.feedAutoNext ? '⏬' : '🔁'));
        document.querySelectorAll('.ef-lbl-loop').forEach((l) => (l.textContent = config.feedAutoNext ? '連播' : '循環'));
        document.querySelectorAll('.ef-btn-fit').forEach((b) => (b.textContent = config.feedCoverMode ? '🔲' : '🖼️'));
        document.querySelectorAll('.ef-lbl-fit').forEach((l) => (l.textContent = config.feedCoverMode ? '滿版' : '完整'));
    }

    function getCurrentClockString() {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');
        return feedClockShowSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
    }

    function updateFeedCounter() {
        const el = document.getElementById('ef-feed-counter');
        if (!el) return;
        const total = getActiveFeedList().length;
        const cur = total > 0 ? Math.min(activeSlideIndex + 1, total) : 0;
        const clockStr = getCurrentClockString();
        if (feedMode === 'author') {
            const scanning = authorActiveScans + authorScanQueue.length;
            el.textContent = scanning > 0
                ? `${cur} / ${total} · 掃描中(${scanning}) · ${clockStr}`
                : `${cur} / ${total} · ${clockStr}`;
            return;
        }
        const scanning = activeScans + scanQueue.length;
        el.textContent = (feedMode === 'explore' && scanning > 0)
            ? `${cur} / ${total} · 掃描中(${scanning}) · ${clockStr}`
            : `${cur} / ${total} · ${clockStr}`;
        scheduleRefreshGridDrawer();
    }

    function updateFeedTailText() {
        const msg = document.getElementById('ef-feed-tail-msg');
        const btn = document.getElementById('ef-feed-tail-btn');
        if (!msg || !btn) return;

        if (feedMode === 'favorites') {
            const curList = getActiveFeedList();
            const catLabel = getFavCategoryDisplayName(activeFavCategory);
            if (curList.length === 0) {
                msg.textContent = activeFavCategory === FAV_CAT_ALL
                    ? '目前還沒有收藏任何影片（在探索模式點右側 ❤️ 選擇類別，或雙擊中央快速收藏）'
                    : `類別「${catLabel}」目前還沒有收藏影片`;
            } else {
                msg.textContent = `已看完「${catLabel}」的所有收藏（共 ${curList.length} 部）`;
            }
            btn.textContent = '回到探索模式';
            btn.style.display = 'inline-block';
            return;
        }

        if (feedMode === 'author') {
            const scanning = authorActiveScans + authorScanQueue.length;
            if (authorIsLoadingPage) {
                msg.textContent = `⏳ 正在載入 @${currentBingeAuthor} 的相簿清單...`;
                btn.style.display = 'none';
            } else if (scanning > 0) {
                msg.textContent = `🔍 正在掃描 @${currentBingeAuthor} 的豎屏影片（剩餘 ${scanning} 篇）...`;
                btn.style.display = 'none';
            } else if (authorNextPageUrl) {
                msg.textContent = `已看完 @${currentBingeAuthor} 本頁的豎屏影片`;
                btn.textContent = '載入該作者下一頁';
                btn.style.display = 'inline-block';
            } else {
                msg.textContent = authorVideos.length > 0
                    ? `已看完 @${currentBingeAuthor} 全部豎屏影片（共 ${authorVideos.length} 部）`
                    : `沒有在 @${currentBingeAuthor} 主頁找到其他豎屏影片`;
                btn.textContent = '返回探索模式';
                btn.style.display = 'inline-block';
            }
            return;
        }

        const scanning = activeScans + scanQueue.length;
        if (isLoadingNextPage) {
            msg.textContent = `⏳ 正在載入第 ${currentPageCount + 1} 頁並搜尋豎屏影片...`;
            btn.style.display = 'none';
        } else if (scanning > 0) {
            msg.textContent = `🔍 正在背景掃描豎屏影片（剩餘 ${scanning} 個相簿）...`;
            btn.style.display = 'none';
        } else if (!IS_ALBUM_PAGE && nextPageUrl) {
            msg.textContent = '目前頁面豎屏影片已看完了';
            btn.textContent = '載入下一頁影片';
            btn.style.display = 'inline-block';
        } else {
            msg.textContent = feedVideos.length > 0 ? '已經到底囉，沒有更多豎屏影片了' : '此頁面沒有偵測到豎屏影片';
            btn.style.display = 'none';
        }
    }

    function openFeedMode(mode = 'explore', startIndex = null, favCat = null) {
        stopCardPreview();
        if (pickerActive) stopElementPicker();
        createFeedOverlay();
        const overlay = document.getElementById('ef-feed-overlay');
        if (!overlay) return;

        document.querySelectorAll('video').forEach((v) => {
            if (!overlay.contains(v) && !v.paused) v.pause();
        });

        feedOpen = true;
        feedIsTouching = false;
        feedProgrammaticScrolling = false;
        startFeedClock();
        overlay.classList.add('open');
        document.documentElement.classList.add('ef-feed-open');
        document.body.classList.add('ef-feed-open');
        syncFullscreenButton();

        switchFeedMode(mode, startIndex, favCat);

        if (mode === 'explore' && feedVideos.length === 0 && !IS_ALBUM_PAGE && nextPageUrl && activeScans === 0 && scanQueue.length === 0) {
            loadNextPage(false);
        }
    }

    function closeFeedMode() {
        clearTimeout(feedScrollSettleTimer);
        clearTimeout(feedUnloadTimer);
        playAttemptToken++;
        feedIsTouching = false;
        feedProgrammaticScrolling = false;
        stopFeedClock();
        closeGridDrawer();
        closeCategoryPicker();
        closeAllSideMoreMenus();
        hideUnmuteHint();
        resetActiveVideoTransform(true);
        feedOpen = false;
        pendingSkipAlbumUrl = null;
        pauseAllFeedVideos();

        if (feedMode === 'author') {
            resetAuthorBingeState();
            feedMode = 'explore';
        }

        if (getFullscreenElement()) {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (typeof exit === 'function') Promise.resolve(exit.call(document)).catch(() => {});
        }
        if (feedFocusMode) setFocusMode(false, false);

        const overlay = document.getElementById('ef-feed-overlay');
        if (overlay) overlay.classList.remove('open', 'speed-boosting');
        document.documentElement.classList.remove('ef-feed-open');
        document.body.classList.remove('ef-feed-open');
        restoreScroll();
    }

    // ==================== 14.5 抖音模式九宮格縮圖抽屜 ====================
    let gridDrawerStyleInjected = false;
    let gridDrawerRefreshTimer = null;

    function ensureGridDrawer() {
        const overlay = document.getElementById('ef-feed-overlay');
        if (!overlay) return null;

        if (!gridDrawerStyleInjected) {
            gridDrawerStyleInjected = true;
            injectStyle(`
                #ef-grid-drawer {
                    position: absolute;
                    inset: 0;
                    z-index: 45;
                    background: rgba(0, 0, 0, 0.58);
                    backdrop-filter: blur(4px);
                    -webkit-backdrop-filter: blur(4px);
                    display: none;
                    flex-direction: column;
                    justify-content: flex-end;
                    align-items: center;
                }
                #ef-grid-drawer.open {
                    display: flex;
                }
                #ef-grid-sheet {
                    width: 100%;
                    max-width: 640px;
                    height: 76%;
                    max-height: 82vh;
                    background: rgba(18, 18, 24, 0.96);
                    border-top: 1px solid rgba(255, 255, 255, 0.16);
                    border-left: 1px solid rgba(255, 255, 255, 0.08);
                    border-right: 1px solid rgba(255, 255, 255, 0.08);
                    border-radius: 18px 18px 0 0;
                    display: flex;
                    flex-direction: column;
                    overflow: hidden;
                    box-shadow: 0 -12px 36px rgba(0, 0, 0, 0.65);
                    animation: efDrawerUp 0.18s ease-out;
                }
                @keyframes efDrawerUp {
                    from { transform: translateY(28px); opacity: 0.7; }
                    to { transform: translateY(0); opacity: 1; }
                }
                #ef-grid-head {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 12px 14px;
                    background: rgba(255, 255, 255, 0.04);
                    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
                }
                #ef-grid-title {
                    font-size: 14px;
                    font-weight: 700;
                    color: #f9fafb;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .ef-grid-head-actions {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    flex-shrink: 0;
                }
                #ef-grid-body {
                    flex: 1;
                    overflow-y: auto;
                    -webkit-overflow-scrolling: touch;
                    overscroll-behavior: contain;
                    padding: 10px 10px calc(18px + env(safe-area-inset-bottom, 0px));
                }
                #ef-grid-list {
                    display: grid;
                    grid-template-columns: repeat(3, minmax(0, 1fr));
                    gap: 7px;
                }
                .ef-grid-item {
                    position: relative;
                    aspect-ratio: 9 / 14;
                    border-radius: 9px;
                    overflow: hidden;
                    background: #111116;
                    border: 1.5px solid rgba(255, 255, 255, 0.1);
                    cursor: pointer;
                    padding: 0;
                    text-align: left;
                }
                .ef-grid-item.is-active {
                    border: 2px solid #eb6395;
                    box-shadow: 0 0 0 2px rgba(235, 99, 149, 0.35);
                }
                .ef-grid-item img {
                    width: 100%;
                    height: 100%;
                    object-fit: cover;
                    display: block;
                    background: #0b0b0f;
                }
                .ef-grid-placeholder {
                    width: 100%;
                    height: 100%;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 24px;
                    color: rgba(255, 255, 255, 0.35);
                }
                .ef-grid-num {
                    position: absolute;
                    top: 5px;
                    left: 5px;
                    padding: 1px 6px;
                    border-radius: 999px;
                    font-size: 10px;
                    font-weight: 700;
                    color: #fff;
                    background: rgba(0, 0, 0, 0.65);
                    backdrop-filter: blur(4px);
                }
                .ef-grid-item.is-active .ef-grid-num {
                    background: #eb6395;
                }
                .ef-grid-fav {
                    position: absolute;
                    top: 5px;
                    right: 5px;
                    font-size: 12px;
                    filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.9));
                }
                .ef-grid-playing {
                    position: absolute;
                    top: 50%;
                    left: 50%;
                    transform: translate(-50%, -50%);
                    padding: 3px 8px;
                    border-radius: 999px;
                    font-size: 10px;
                    font-weight: 700;
                    color: #fff;
                    background: rgba(235, 99, 149, 0.9);
                    white-space: nowrap;
                    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
                }
                .ef-grid-caption {
                    position: absolute;
                    left: 0;
                    right: 0;
                    bottom: 0;
                    padding: 18px 6px 5px;
                    background: linear-gradient(to top, rgba(0, 0, 0, 0.88), transparent);
                    font-size: 10px;
                    color: rgba(255, 255, 255, 0.92);
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                #ef-grid-footer {
                    margin-top: 12px;
                    text-align: center;
                }
            `);
        }

        let drawer = document.getElementById('ef-grid-drawer');
        if (!drawer) {
            drawer = document.createElement('div');
            drawer.id = 'ef-grid-drawer';
            drawer.innerHTML = `
                <div id="ef-grid-sheet">
                    <div id="ef-grid-head">
                        <span id="ef-grid-title">⊞ 影片總覽</span>
                        <div class="ef-grid-head-actions">
                            <button id="ef-grid-locate" class="ef-small-btn" type="button">📍 目前位置</button>
                            <button id="ef-grid-close" class="ef-small-btn" type="button">✕</button>
                        </div>
                    </div>
                    <div id="ef-grid-body">
                        <div id="ef-grid-list"></div>
                        <div id="ef-grid-footer"></div>
                    </div>
                </div>
            `;
            overlay.appendChild(drawer);

            drawer.addEventListener('click', (e) => {
                if (e.target === drawer) closeGridDrawer();
            });
            drawer.querySelector('#ef-grid-close').addEventListener('click', closeGridDrawer);
            drawer.querySelector('#ef-grid-locate').addEventListener('click', () => {
                scrollActiveGridItemIntoView('smooth');
            });
        }
        return drawer;
    }

    function isGridDrawerOpen() {
        return !!document.getElementById('ef-grid-drawer')?.classList.contains('open');
    }

    function scrollActiveGridItemIntoView(behavior = 'auto') {
        const activeCell = document.querySelector('#ef-grid-list .ef-grid-item.is-active');
        if (activeCell) {
            activeCell.scrollIntoView({ behavior, block: 'center' });
        }
    }

    function renderGridDrawer() {
        const drawer = ensureGridDrawer();
        if (!drawer) return;

        const titleEl = drawer.querySelector('#ef-grid-title');
        const listEl = drawer.querySelector('#ef-grid-list');
        const footerEl = drawer.querySelector('#ef-grid-footer');
        const list = getActiveFeedList();

        const modeName = feedMode === 'favorites'
            ? '❤️ 收藏總覽'
            : feedMode === 'author'
                ? `👤 @${currentBingeAuthor} 總覽`
                : '⊞ 探索總覽';

        const scanning = feedMode === 'author'
            ? (authorActiveScans + authorScanQueue.length)
            : (feedMode === 'explore' ? (activeScans + scanQueue.length) : 0);

        if (titleEl) {
            titleEl.textContent = scanning > 0
                ? `${modeName} (${list.length} 部 · 掃描中 ${scanning})`
                : `${modeName} (${list.length} 部)`;
        }

        listEl.innerHTML = '';
        if (list.length === 0) {
            listEl.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:#9ca3af;padding:40px 12px;font-size:13px;">目前尚無可顯示的豎屏影片</div>`;
        } else {
            const frag = document.createDocumentFragment();
            list.forEach((item, idx) => {
                const cell = document.createElement('button');
                cell.type = 'button';
                cell.className = `ef-grid-item${idx === activeSlideIndex ? ' is-active' : ''}`;
                const caption = item.author ? `@${item.author} · ${item.title}` : (item.title || 'Erome 影片');
                const liked = isFavorited(item.src);

                cell.innerHTML = `
                    ${item.poster
                        ? `<img src="${escapeHtml(item.poster)}" alt="" loading="lazy">`
                        : `<div class="ef-grid-placeholder">🎬</div>`}
                    <span class="ef-grid-num">#${idx + 1}</span>
                    ${liked ? `<span class="ef-grid-fav">❤️</span>` : ''}
                    ${idx === activeSlideIndex ? `<span class="ef-grid-playing">▶ 播放中</span>` : ''}
                    <div class="ef-grid-caption">${escapeHtml(caption)}</div>
                `;

                cell.addEventListener('click', () => {
                    closeGridDrawer();
                    scrollToSlide(idx, 'auto');
                    activateSlide(idx);
                });
                frag.appendChild(cell);
            });
            listEl.appendChild(frag);
        }

        // 底部載入更多按鈕（探索／作者追片模式）
        footerEl.innerHTML = '';
        if (feedMode === 'explore' && !IS_ALBUM_PAGE && nextPageUrl) {
            const moreBtn = document.createElement('button');
            moreBtn.type = 'button';
            moreBtn.className = 'ef-small-btn primary';
            moreBtn.disabled = isLoadingNextPage;
            moreBtn.textContent = isLoadingNextPage ? '⏳ 載入下一頁中...' : `➕ 載入第 ${currentPageCount + 1} 頁更多影片`;
            moreBtn.addEventListener('click', () => loadNextPage(true));
            footerEl.appendChild(moreBtn);
        } else if (feedMode === 'author' && authorNextPageUrl) {
            const moreBtn = document.createElement('button');
            moreBtn.type = 'button';
            moreBtn.className = 'ef-small-btn primary';
            moreBtn.disabled = authorIsLoadingPage;
            moreBtn.textContent = authorIsLoadingPage ? '⏳ 載入中...' : '➕ 載入該作者下一頁';
            moreBtn.addEventListener('click', () => loadAuthorProfilePage(authorNextPageUrl, authorSessionId));
            footerEl.appendChild(moreBtn);
        }
    }

    function openGridDrawer() {
        if (!feedOpen) return;
        const drawer = ensureGridDrawer();
        if (!drawer) return;
        renderGridDrawer();
        drawer.classList.add('open');
        document.getElementById('ef-feed-grid-btn')?.classList.add('active');
        requestAnimationFrame(() => scrollActiveGridItemIntoView('auto'));
    }

    function closeGridDrawer() {
        document.getElementById('ef-grid-drawer')?.classList.remove('open');
        document.getElementById('ef-feed-grid-btn')?.classList.remove('active');
    }

    function toggleGridDrawer() {
        if (isGridDrawerOpen()) closeGridDrawer();
        else openGridDrawer();
    }

    function scheduleRefreshGridDrawer() {
        if (!isGridDrawerOpen()) return;
        clearTimeout(gridDrawerRefreshTimer);
        gridDrawerRefreshTimer = setTimeout(() => {
            if (isGridDrawerOpen()) renderGridDrawer();
        }, 250);
    }


    // ==================== 14.6 抖音模式即時現實時間（整合於第二排計數器） ====================
    let feedClockTimer = null;
    let feedClockShowSeconds = false;

    function startFeedClock() {
        stopFeedClock();
        updateFeedCounter();
        feedClockTimer = setInterval(() => {
            if (!feedOpen) {
                stopFeedClock();
                return;
            }
            if (!document.hidden) {
                updateFeedCounter();
            }
        }, 1000);
    }

    function stopFeedClock() {
        if (feedClockTimer) {
            clearInterval(feedClockTimer);
            feedClockTimer = null;
        }
    }

    // ==================== 15. 全設定一鍵完整備份／還原 + 雲端同步 (GitHub / Google) + 收藏管理 ====================
    function buildFullBackupPayload() {
        return {
            app: 'erome-vertical-script',
            type: 'full-backup',
            version: '5.2.12',
            updatedAt: Date.now(),
            exportedAt: new Date().toISOString(),
            config: { ...config },
            favCategories: [...favCategories],
            favorites: favorites.map((f) => ({ ...f })),
            blockedAuthors: [...blockedAuthors],
            blockedKeywords: [...blockedKeywords],
            customHiddenSelectors: [...customHiddenSelectors],
            watchHistory: watchHistory.map((h) => ({ ...h })),
            resumeBookmarks: loadResumeBookmarks(),
            watchedAlbums: [...watchedAlbums],
            watchedVideos: [...watchedVideos],
            followedAuthors: followedAuthors.map((a) => ({ ...a })),
        };
    }

    function downloadJsonFile(payload, filename) {
        const jsonStr = JSON.stringify(payload, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.dataset.efAllowClick = '1';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            a.remove();
            URL.revokeObjectURL(url);
        }, 1000);
    }

    function exportFullBackupJson() {
        const payload = buildFullBackupPayload();
        const dateTag = new Date().toISOString().slice(0, 10);
        downloadJsonFile(payload, `erome-full-backup-${dateTag}.json`);
        showToast(
            `💾 完整備份已下載（收藏 ${favorites.length} / 類別 ${favCategories.length} / 黑名單 ${blockedAuthors.length + blockedKeywords.length}）`
        );
    }

    function exportFavoritesJson() {
        if (favorites.length === 0 && favCategories.length === 0) {
            showToast('收藏清單目前是空的，無資料可匯出');
            return;
        }
        const payload = {
            app: 'erome-vertical-script',
            type: 'favorites-only',
            version: '5.2.12',
            updatedAt: Date.now(),
            exportedAt: new Date().toISOString(),
            count: favorites.length,
            favCategories: [...favCategories],
            favorites: favorites.map((f) => ({ ...f })),
        };
        const dateTag = new Date().toISOString().slice(0, 10);
        downloadJsonFile(payload, `erome-favorites-${dateTag}.json`);
        showToast(`💾 已匯出 ${favorites.length} 筆收藏與 ${favCategories.length} 個類別（JSON）`);
    }

    function syncControlPanelInputs() {
        const coverSel = document.getElementById('ef-sel-cover-shape');
        if (coverSel) coverSel.value = config.coverShape || 'portrait';
        const sizeSlider = document.getElementById('ef-rng-cover-size');
        const sizeLabel = document.getElementById('ef-size-label');
        const sizeReset = document.getElementById('ef-size-reset');
        const m = getCoverLayoutMetrics(config.coverSize);
        if (sizeSlider) sizeSlider.value = String(m.active ? m.size : 50);
        if (sizeLabel) sizeLabel.textContent = m.active ? `${m.size}% · ${m.cols}欄` : '原樣';
        if (sizeReset) sizeReset.style.display = m.active ? 'inline-block' : 'none';

        const mqSpeedSlider = document.getElementById('ef-rng-marquee-speed');
        const mqSpeedLabel = document.getElementById('ef-marquee-speed-label');
        const mqSpeedReset = document.getElementById('ef-marquee-speed-reset');
        const mqSpeedVal = Math.max(0.4, Math.min(2.5, Number(config.marqueeSpeed) || 1.0));
        if (mqSpeedSlider) mqSpeedSlider.value = mqSpeedVal.toFixed(1);
        if (mqSpeedLabel) mqSpeedLabel.textContent = `${mqSpeedVal.toFixed(1)}x`;
        if (mqSpeedReset) mqSpeedReset.style.display = Math.abs(mqSpeedVal - 1.0) > 0.01 ? 'inline-block' : 'none';

        syncRootFeatureClasses();

        const setChk = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.checked = !!val;
        };
        setChk('ef-chk-adblock', config.blockAds);
        setChk('ef-chk-suggested', config.hideSuggestedUsers);
        setChk('ef-chk-clean-card', config.cleanCardUi);
        setChk('ef-chk-vertical', config.onlyVertical);
        setChk('ef-chk-photos', config.hidePhotos);
        setChk('ef-chk-infinite', config.autoNextPage);
        setChk('ef-chk-auto-resume', config.autoResumeOnLoad);
        setChk('ef-chk-resume-prompt', config.resumePromptEnabled);
        setChk('ef-chk-deep', config.deepScan);
        setChk('ef-chk-hide-watched', config.hideWatched);
        setChk('ef-chk-feed-skip-watched', config.feedSkipWatched);
        const skipPill = document.getElementById('ef-feed-skip-watched');
        if (skipPill) {
            skipPill.classList.toggle('active', !!config.feedSkipWatched);
            skipPill.textContent = config.feedSkipWatched ? '🆕 僅未看' : '✓ 含已看';
        }
        const durSel = document.getElementById('ef-sel-min-duration');
        if (durSel) durSel.value = String(Number(config.minVideoDuration) || 0);
        const durPill = document.getElementById('ef-feed-min-dur');
        if (durPill) {
            durPill.classList.toggle('active', (Number(config.minVideoDuration) || 0) > 0);
            durPill.textContent = formatMinDurationLabel(config.minVideoDuration);
        }

        const panel = document.getElementById('ef-panel');
        const toggleIcon = document.getElementById('ef-toggle-icon');
        if (panel) panel.classList.toggle('collapsed', !!config.panelCollapsed);
        if (toggleIcon) toggleIcon.textContent = config.panelCollapsed ? '＋' : '－';

        const themeStyleSel = document.getElementById('ef-sel-theme-style');
        if (themeStyleSel) themeStyleSel.value = config.themeStyle || 'dark';
        const customColorInput = document.getElementById('ef-color-custom');
        if (customColorInput && /^#[0-9a-f]{6}$/i.test(config.themeColor)) {
            customColorInput.value = config.themeColor;
        }
        document.querySelectorAll('.ef-color-dot[data-color]').forEach((dot) => {
            dot.classList.toggle('active', dot.dataset.color.toLowerCase() === String(config.themeColor || '').toLowerCase());
        });

        const overlay = document.getElementById('ef-feed-overlay');
        if (overlay) overlay.classList.toggle('cover-mode', !!config.feedCoverMode);
    }

    function importJsonBackupOrFavorites(rawInput, options = {}) {
        const { replace = false, silent = false } = options;
        let parsed = rawInput;
        if (typeof rawInput === 'string') {
            try {
                parsed = JSON.parse(rawInput);
            } catch (_) {
                if (!silent) showToast('❌ JSON 格式錯誤，請確認檔案內容');
                return { ok: false };
            }
        }

        const isArrayOnly = Array.isArray(parsed);
        const isObj = parsed && typeof parsed === 'object' && !isArrayOnly;
        if (!isArrayOnly && !isObj) {
            if (!silent) showToast('❌ 無法辨識的備份檔格式');
            return { ok: false };
        }

        let favAdded = 0;
        let catAdded = 0;
        let blAdded = 0;
        let ruleAdded = 0;
        let configRestored = false;

        const prevRestoring = isRestoringFromCloud;
        if (options.fromCloud) isRestoringFromCloud = true;

        try {
            // 若為「覆蓋還原」，先清空對應本地清單再重建
            if (replace) {
                if (isObj && Array.isArray(parsed.favCategories)) {
                    favCategories = [];
                }
                if (isArrayOnly || (isObj && Array.isArray(parsed.favorites))) {
                    favorites = [];
                    favSrcSet.clear();
                }
                if (isObj && Array.isArray(parsed.blockedAuthors)) {
                    blockedAuthors = [];
                    blockedAuthorLowerSet = new Set();
                }
                if (isObj && Array.isArray(parsed.blockedKeywords)) {
                    blockedKeywords = [];
                    blockedKeywordLowerList = [];
                }
                if (isObj && Array.isArray(parsed.customHiddenSelectors)) {
                    customHiddenSelectors = [];
                }
            }

            // 1) 還原偏好設定
            if (isObj && parsed.config && typeof parsed.config === 'object') {
                const boolKeys = [
                    'blockAds',
                    'hideSuggestedUsers',
                    'onlyVertical',
                    'hidePhotos',
                    'autoNextPage',
                    'autoResumeOnLoad',
                    'resumePromptEnabled',
                    'deepScan',
                    'panelCollapsed',
                    'feedAutoNext',
                    'feedCoverMode',
                    'cleanCardUi',
                    'hideWatched',
                    'feedSkipWatched',
                    'aiOnlyMatched',
                ];

                boolKeys.forEach((k) => {
                    if (typeof parsed.config[k] === 'boolean') {
                        config[k] = parsed.config[k];
                        configRestored = true;
                    }
                });
                const rate = Number(parsed.config.playbackRate);
                if (Number.isFinite(rate) && rate >= 0.25 && rate <= 4.0) {
                    config.playbackRate = rate;
                    configRestored = true;
                }
                const mqSpeed = Number(parsed.config.marqueeSpeed);
                if (Number.isFinite(mqSpeed) && mqSpeed >= 0.4 && mqSpeed <= 2.5) {
                    config.marqueeSpeed = Math.round(mqSpeed * 10) / 10;
                    configRestored = true;
                }
                if (['portrait', 'tall', 'landscape', 'original'].includes(parsed.config.coverShape)) {
                    config.coverShape = parsed.config.coverShape;
                    configRestored = true;
                }
                const cSize = Number(parsed.config.coverSize);
                if (cSize === 0 || (Number.isFinite(cSize) && cSize >= 18 && cSize <= 50)) {
                    config.coverSize = Math.round(cSize);
                    configRestored = true;
                }
                const minDur = Number(parsed.config.minVideoDuration);
                if (Number.isFinite(minDur) && minDur >= 0 && minDur <= 300) {
                    config.minVideoDuration = Math.round(minDur);
                    configRestored = true;
                }
                if (typeof parsed.config.aiKeywords === 'string') {
                    config.aiKeywords = parsed.config.aiKeywords;
                    configRestored = true;
                }
                const aiTh = Number(parsed.config.aiThreshold);
                if (Number.isFinite(aiTh) && aiTh >= 40 && aiTh <= 90) {
                    config.aiThreshold = Math.round(aiTh);
                    configRestored = true;
                }
                if (['dark', 'glass', 'oled', 'midnight'].includes(parsed.config.themeStyle)) {
                    config.themeStyle = parsed.config.themeStyle;
                    configRestored = true;
                }
                if (typeof parsed.config.themeColor === 'string' && /^#[0-9a-f]{6}$/i.test(parsed.config.themeColor)) {
                    config.themeColor = parsed.config.themeColor;
                    configRestored = true;
                }
                if (configRestored) saveConfig();
            }

            // 1.5) 合併或重建收藏類別
            if (isObj && Array.isArray(parsed.favCategories)) {
                for (const rawCat of parsed.favCategories) {
                    const cleanCat = String(rawCat || '').trim().slice(0, 24);
                    if (cleanCat && !favCategories.includes(cleanCat)) {
                        favCategories.push(cleanCat);
                        catAdded++;
                    }
                }
            }

            // 2) 合併或重建收藏清單
            const favList = isArrayOnly ? parsed : (Array.isArray(parsed.favorites) ? parsed.favorites : null);
            if (favList) {
                const newlyAdded = [];
                for (const raw of favList) {
                    if (!raw || typeof raw.src !== 'string' || !/^https?:\/\//i.test(raw.src.trim())) continue;
                    const cleanSrc = raw.src.trim();
                    const cleanCat = typeof raw.category === 'string' ? raw.category.trim().slice(0, 24) : '';
                    if (cleanCat && !favCategories.includes(cleanCat)) {
                        favCategories.push(cleanCat);
                        catAdded++;
                    }
                    if (favSrcSet.has(cleanSrc)) {
                        // 合併模式時若本地無類別而遠端有類別，自動補上類別
                        if (!replace && cleanCat) {
                            const localItem = getFavoriteItem(cleanSrc);
                            if (localItem && !localItem.category) localItem.category = cleanCat;
                        }
                        continue;
                    }
                    favSrcSet.add(cleanSrc);
                    const cleanAuthor = typeof raw.author === 'string' ? raw.author.replace(/^@+/, '').trim() : '';
                    newlyAdded.push({
                        src: cleanSrc,
                        poster: typeof raw.poster === 'string' ? raw.poster : '',
                        title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Erome 影片',
                        author: cleanAuthor,
                        authorUrl: typeof raw.authorUrl === 'string' && /^https?:\/\//i.test(raw.authorUrl)
                            ? raw.authorUrl
                            : buildAuthorProfileUrl(cleanAuthor),
                        albumUrl: typeof raw.albumUrl === 'string' && /^https?:\/\//i.test(raw.albumUrl)
                            ? raw.albumUrl
                            : 'https://www.erome.com/',
                        category: cleanCat,
                        savedAt: Number(raw.savedAt) || Date.now(),
                    });
                    favAdded++;
                }
                if (replace) {
                    favorites = newlyAdded;
                    saveFavorites();
                } else if (newlyAdded.length > 0) {
                    favorites = [...newlyAdded, ...favorites];
                    saveFavorites();
                } else if (favList.length > 0) {
                    saveFavorites();
                }
            }
            if (catAdded > 0 || replace) saveFavCategories();

            // 3) 合併或重建封鎖作者與標題關鍵字
            if (isObj && Array.isArray(parsed.blockedAuthors)) {
                for (const raw of parsed.blockedAuthors) {
                    const clean = String(raw || '').replace(/^@+/, '').trim();
                    if (clean && !blockedAuthorLowerSet.has(clean.toLowerCase())) {
                        blockedAuthors.push(clean);
                        blockedAuthorLowerSet.add(clean.toLowerCase());
                        blAdded++;
                    }
                }
            }
            if (isObj && Array.isArray(parsed.blockedKeywords)) {
                for (const raw of parsed.blockedKeywords) {
                    const clean = String(raw || '').trim();
                    if (clean && !blockedKeywordLowerList.includes(clean.toLowerCase())) {
                        blockedKeywords.push(clean);
                        blockedKeywordLowerList.push(clean.toLowerCase());
                        blAdded++;
                    }
                }
            }
            if (blAdded > 0 || replace) saveBlocklists();

            // 4) 合併或重建自訂點選隱藏規則
            if (isObj && Array.isArray(parsed.customHiddenSelectors)) {
                for (const raw of parsed.customHiddenSelectors) {
                    const sel = String(raw || '').trim();
                    if (!sel || customHiddenSelectors.includes(sel)) continue;
                    try {
                        document.createDocumentFragment().querySelector(sel);
                        customHiddenSelectors.push(sel);
                        ruleAdded++;
                    } catch (_) {}
                }
                if (ruleAdded > 0 || replace) saveCustomHiddenSelectors();
            }

            // 4.5) 合併或重建觀看紀錄
            if (isObj && Array.isArray(parsed.watchHistory)) {
                if (replace) {
                    watchHistory = parsed.watchHistory.filter((h) => h && h.routeKey).slice(0, 80);
                    saveWatchHistory();
                } else {
                    const existingKeys = new Set(watchHistory.map((h) => h.routeKey));
                    let histAdded = 0;
                    for (const h of parsed.watchHistory) {
                        if (h && h.routeKey && !existingKeys.has(h.routeKey)) {
                            watchHistory.push(h);
                            existingKeys.add(h.routeKey);
                            histAdded++;
                        }
                    }
                    if (histAdded > 0) {
                        watchHistory.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
                        watchHistory = watchHistory.slice(0, 80);
                        saveWatchHistory();
                    }
                }
            }

            // 4.6) 合併或重建斷點續刷頁碼
            if (isObj && parsed.resumeBookmarks && typeof parsed.resumeBookmarks === 'object' && !Array.isArray(parsed.resumeBookmarks)) {
                const nextMap = replace ? {} : loadResumeBookmarks();
                for (const [k, v] of Object.entries(parsed.resumeBookmarks)) {
                    if (!k || !v || typeof v !== 'object') continue;
                    const existing = nextMap[k];
                    if (!existing || (Number(v.updatedAt) || 0) > (Number(existing.updatedAt) || 0)) {
                        nextMap[k] = v;
                    }
                }
                const sorted = Object.entries(nextMap).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
                GM_setValue(RESUME_STORAGE_KEY, Object.fromEntries(sorted.slice(0, 40)));
            }

            // 4.7) 合併或重建「已看過」紀錄
            if (isObj && (Array.isArray(parsed.watchedAlbums) || Array.isArray(parsed.watchedVideos))) {
                if (replace) {
                    watchedAlbums = Array.isArray(parsed.watchedAlbums)
                        ? Array.from(new Set(parsed.watchedAlbums.map((s) => String(s || '').trim()).filter(Boolean))).slice(0, 1500)
                        : [];
                    watchedVideos = Array.isArray(parsed.watchedVideos)
                        ? Array.from(new Set(parsed.watchedVideos.map((s) => String(s || '').trim()).filter(Boolean))).slice(0, 2000)
                        : [];
                } else {
                    if (Array.isArray(parsed.watchedAlbums)) {
                        for (const a of parsed.watchedAlbums) {
                            const s = String(a || '').trim();
                            if (s && !watchedAlbumSet.has(s)) watchedAlbums.push(s);
                        }
                        watchedAlbums = watchedAlbums.slice(0, 1500);
                    }
                    if (Array.isArray(parsed.watchedVideos)) {
                        for (const v of parsed.watchedVideos) {
                            const s = String(v || '').trim();
                            if (s && !watchedVideoSet.has(s)) watchedVideos.push(s);
                        }
                        watchedVideos = watchedVideos.slice(0, 2000);
                    }
                }
                watchedAlbumSet = new Set(watchedAlbums);
                watchedVideoSet = new Set(watchedVideos);
                saveWatchedData();
                document.querySelectorAll('[data-ef-processed]').forEach(applyCardWatchedState);
            }

            // 4.8) 合併或重建追蹤作者列表
            if (isObj && Array.isArray(parsed.followedAuthors)) {
                if (replace) {
                    followedAuthors = parsed.followedAuthors
                        .filter((a) => a && typeof a.name === 'string' && a.name.trim())
                        .map((a) => ({
                            name: a.name.replace(/^@+/, '').trim(),
                            url: a.url || buildAuthorProfileUrl(a.name),
                            addedAt: Number(a.addedAt) || Date.now(),
                            lastAlbumId: String(a.lastAlbumId || ''),
                            lastCheckedAt: Number(a.lastCheckedAt) || 0,
                            hasNew: !!a.hasNew,
                        }))
                        .slice(0, 300);
                    saveFollowedAuthors();
                } else {
                    let flAdded = 0;
                    for (const a of parsed.followedAuthors) {
                        const clean = String(a?.name || '').replace(/^@+/, '').trim();
                        if (clean && !followedAuthorLowerSet.has(clean.toLowerCase())) {
                            followedAuthors.push({
                                name: clean,
                                url: a.url || buildAuthorProfileUrl(clean),
                                addedAt: Number(a.addedAt) || Date.now(),
                                lastAlbumId: String(a.lastAlbumId || ''),
                                lastCheckedAt: Number(a.lastCheckedAt) || 0,
                                hasNew: !!a.hasNew,
                            });
                            followedAuthorLowerSet.add(clean.toLowerCase());
                            flAdded++;
                        }
                    }
                    if (flAdded > 0) saveFollowedAuthors();
                }
                syncFollowButtons();
            }
        } finally {
            isRestoringFromCloud = prevRestoring;
        }

        // 5) 即時套用到所有 UI 與過濾邏輯
        syncControlPanelInputs();
        applyCustomHiddenStyles();
        processSuggestedUsers();
        cleanAds();
        syncBlocklistEffects();
        applyAllFilters();
        syncFavButtons();
        syncFeedActionButtons();
        updateModeTabLabels();
        updateFavCategoryBarUI();
        updateStats();
        if (document.getElementById('ef-fav-modal')?.classList.contains('open')) renderFavManagerList();
        if (document.getElementById('ef-blacklist-modal')?.classList.contains('open')) renderBlacklistModal();
        if (document.getElementById('ef-hidden-rules-modal')?.classList.contains('open')) renderHiddenRulesList();
        if (feedOpen && feedMode === 'favorites' && (replace || favAdded > 0 || catAdded > 0)) rebuildFeedSlides(0);

        const summaryParts = [];
        if (configRestored) summaryParts.push('設定已套用');
        if (replace) {
            summaryParts.push(`已覆蓋為 ${favorites.length} 筆收藏、${favCategories.length} 個類別`);
        } else {
            if (catAdded > 0) summaryParts.push(`類別 +${catAdded}`);
            if (favAdded > 0) summaryParts.push(`收藏 +${favAdded}`);
            if (blAdded > 0) summaryParts.push(`黑名單 +${blAdded}`);
            if (ruleAdded > 0) summaryParts.push(`隱藏規則 +${ruleAdded}`);
        }

        if (!silent) {
            if (summaryParts.length > 0) {
                showToast(`✅ 還原完成：${summaryParts.join('、')}`);
            } else {
                showToast('ℹ️ 檔案內容皆已存在，無新增項目');
            }
        }
        return { ok: true, favAdded, catAdded, blAdded, ruleAdded, configRestored };
    }

    function triggerJsonImportPicker() {
        let input = document.getElementById('ef-global-import-input');
        if (!input) {
            input = document.createElement('input');
            input.id = 'ef-global-import-input';
            input.type = 'file';
            input.accept = '.json,application/json';
            input.style.display = 'none';
            input.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => importJsonBackupOrFavorites(String(reader.result || ''));
                reader.onerror = () => showToast('❌ 讀取檔案失敗');
                reader.readAsText(file, 'utf-8');
            });
            document.body.appendChild(input);
        }
        input.value = '';
        input.click();
    }

    // ==================== 15.5 雲端同步引擎（Cloudflare Worker 後端一鍵 OAuth：GitHub / Google） ====================
    let activeOAuthCleanup = null;
    let googleRefreshPromise = null;

    function isGoogleAccessTokenValid() {
        return !!(
            String(cloudConfig.googleAccessToken || '').trim() &&
            Number(cloudConfig.googleTokenExpiresAt || 0) > Date.now() + 45000
        );
    }

    function hasGoogleAuthSession() {
        return isGoogleAccessTokenValid() || !!String(cloudConfig.googleRefreshToken || '').trim();
    }

    function hasCloudCredentials(provider = cloudConfig.activeProvider) {
        if (provider === 'github') {
            return !!String(cloudConfig.githubToken || '').trim();
        }
        if (provider === 'google') {
            return hasGoogleAuthSession();
        }
        return false;
    }

    function gmRequestRaw({ method = 'GET', url, headers = {}, data = null, timeout = 20000 }) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                reject(new Error('此腳本管理器未授予 GM_xmlhttpRequest 權限'));
                return;
            }
            GM_xmlhttpRequest({
                method,
                url,
                headers,
                data,
                timeout,
                onload: (res) => {
                    const text = res.responseText || '';
                    let json = null;
                    try {
                        json = text ? JSON.parse(text) : null;
                    } catch (_) {}
                    resolve({ status: res.status, json, text });
                },
                onerror: () => reject(new Error('網路連線失敗（請確認 Tampermonkey 已允許跨網域連線）')),
                ontimeout: () => reject(new Error('連線逾時，請稍後再試')),
            });
        });
    }

    async function gmRequestJson(opts) {
        const res = await gmRequestRaw(opts);
        if (res.status >= 200 && res.status < 300) {
            return res;
        }
        const msg =
            (res.json && (res.json.error?.message || res.json.message || res.json.error_description || res.json.error)) ||
            `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        err.body = res.json;
        throw err;
    }

    function getGitHubHeaders(token) {
        return {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
        };
    }

    function cancelActiveOAuthLogin(notifyMsg = '') {
        if (activeOAuthCleanup) {
            activeOAuthCleanup();
            activeOAuthCleanup = null;
        }
        if (notifyMsg) {
            updateCloudStatusUI(notifyMsg);
        }
    }

    // ---------- 統一後端一鍵 OAuth 登入（GitHub 與 Google 皆點擊跳出帳戶授權） ----------
    function startBackendOAuthLogin(provider) {
        const backendUrl = getCloudBackendBaseUrl();
        const isGoogle = provider === 'google';
        const pLabel = isGoogle ? 'Google' : 'GitHub';

        if (!/^https:\/\//i.test(backendUrl)) {
            const msg = '請先在腳本開頭填入 CLOUD_AUTH_BACKEND_URL（Cloudflare Worker 網址）';
            updateCloudStatusUI(`⚠️ ${msg}`);
            showToast(`⚠️ ${msg}`);
            return Promise.resolve(false);
        }

        cancelActiveOAuthLogin();

        const state = `ef_${provider}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        const loginUrl = `${backendUrl}/login/${provider}?state=${encodeURIComponent(state)}`;

        // 清除上一次回呼暫存
        try {
            GM_setValue(CLOUD_OAUTH_CALLBACK_KEY, { ts: 0, state: '' });
        } catch (_) {}

        const btnId = isGoogle ? 'ef-cl-gg-oauth-btn' : 'ef-cl-gh-oauth-btn';
        const cardId = isGoogle ? 'ef-gg-auth-card' : 'ef-gh-auth-card';
        const hintId = isGoogle ? 'ef-gg-auth-hint' : 'ef-gh-auth-hint';
        const openLinkId = isGoogle ? 'ef-gg-auth-open' : 'ef-gh-auth-open';
        const defaultBtnText = isGoogle ? '🔵 使用 Google 帳號登入並授權' : '🐙 使用 GitHub 帳號登入並授權';

        const loginBtn = document.getElementById(btnId);
        if (loginBtn) {
            loginBtn.disabled = true;
            loginBtn.textContent = `⏳ 等待 ${pLabel} 帳戶授權...`;
        }

        const oauthWin = openOAuthWindow(loginUrl, `ef_${provider}_oauth`);

        const card = document.getElementById(cardId);
        const hintEl = document.getElementById(hintId);
        const openLink = document.getElementById(openLinkId);
        if (openLink) openLink.href = loginUrl;
        if (hintEl) {
            hintEl.textContent = oauthWin.opened
                ? `已開啟 ${pLabel} 授權視窗，請選擇帳戶並按同意；若沒看到視窗可直接點下方按鈕：`
                : `瀏覽器攔截了自動彈窗，請直接點下方按鈕開啟 ${pLabel} 授權視窗：`;
        }
        if (card) card.classList.add('show');

        if (oauthWin.opened) {
            updateCloudStatusUI(`⏳ 請在跳出的視窗登入 ${pLabel} 並同意授權...`);
        } else {
            updateCloudStatusUI(`⚠️ 自動彈窗被攔截，請點下方「🔗 開啟 ${pLabel} 授權視窗」手動繼續`);
            showToast(`⚠️ 請點擊下方「開啟 ${pLabel} 授權視窗」繼續登入`);
        }

        return new Promise((resolve) => {
            let finished = false;
            let gmListenerId = null;
            let pollTimer = null;
            let timeoutTimer = null;

            const cleanup = () => {
                window.removeEventListener('message', onWindowMessage);
                if (gmListenerId !== null && typeof GM_removeValueChangeListener === 'function') {
                    try { GM_removeValueChangeListener(gmListenerId); } catch (_) {}
                }
                clearInterval(pollTimer);
                clearTimeout(timeoutTimer);
                document.getElementById(cardId)?.classList.remove('show');
                if (loginBtn) {
                    loginBtn.disabled = false;
                    loginBtn.textContent = defaultBtnText;
                }
                if (activeOAuthCleanup === cleanup) activeOAuthCleanup = null;
            };
            activeOAuthCleanup = cleanup;

            const finishWithPayload = (payload) => {
                if (finished || !payload || payload.type !== 'ef_cloud_oauth_callback') return;
                if (payload.state !== state || payload.provider !== provider) return;
                finished = true;
                cleanup();
                closeOAuthWindow(oauthWin);

                if (payload.ok && payload.accessToken) {
                    if (isGoogle) {
                        const prevEmail = cloudConfig.googleEmail;
                        cloudConfig.googleAccessToken = String(payload.accessToken);
                        cloudConfig.googleTokenExpiresAt = Number(payload.expiresAt) || (Date.now() + 3500 * 1000);
                        if (payload.refreshToken) {
                            cloudConfig.googleRefreshToken = String(payload.refreshToken);
                        }
                        if (payload.email) {
                            cloudConfig.googleEmail = String(payload.email);
                            if (prevEmail && prevEmail !== cloudConfig.googleEmail) {
                                cloudConfig.googleFileId = '';
                            }
                        }
                        cloudConfig.lastSyncNote = `已授權登入 Google${cloudConfig.googleEmail ? ` (${cloudConfig.googleEmail})` : ''}`;
                        saveCloudConfig();
                        syncCloudModalInputs();
                        showToast(`✅ Google 授權成功${cloudConfig.googleEmail ? `（${cloudConfig.googleEmail}）` : ''}！`);
                    } else {
                        const prevUser = cloudConfig.githubUser;
                        cloudConfig.githubToken = String(payload.accessToken);
                        cloudConfig.githubUser = String(payload.login || '');
                        if (prevUser && cloudConfig.githubUser && prevUser !== cloudConfig.githubUser) {
                            cloudConfig.githubGistId = '';
                        }
                        cloudConfig.lastSyncNote = `已授權登入 GitHub${cloudConfig.githubUser ? ` (@${cloudConfig.githubUser})` : ''}`;
                        saveCloudConfig();
                        syncCloudModalInputs();
                        showToast(`✅ GitHub 授權成功${cloudConfig.githubUser ? `（@${cloudConfig.githubUser}）` : ''}！`);
                    }
                    resolve(true);
                } else {
                    const reason = [payload.error, payload.errorDesc].filter(Boolean).join('：') || '未完成授權';
                    updateCloudStatusUI(`❌ ${pLabel} 授權失敗：${reason}`);
                    showToast(`❌ ${pLabel} 授權失敗：${reason}`);
                    syncCloudModalInputs();
                    resolve(false);
                }
            };

            const onWindowMessage = (e) => {
                const data = e && e.data;
                if (data && data.type === 'ef_cloud_oauth_callback') {
                    finishWithPayload(data);
                }
            };
            window.addEventListener('message', onWindowMessage);

            if (typeof GM_addValueChangeListener === 'function') {
                try {
                    gmListenerId = GM_addValueChangeListener(CLOUD_OAUTH_CALLBACK_KEY, (_name, _oldVal, newVal) => {
                        if (newVal && newVal.type === 'ef_cloud_oauth_callback') {
                            finishWithPayload(newVal);
                        }
                    });
                } catch (_) {}
            }

            // 輪詢備援（相容手機腳本管理器）
            pollTimer = setInterval(() => {
                if (finished) return;
                try {
                    const saved = GM_getValue(CLOUD_OAUTH_CALLBACK_KEY, null);
                    if (saved && saved.type === 'ef_cloud_oauth_callback' && saved.state === state) {
                        finishWithPayload(saved);
                    }
                } catch (_) {}
            }, 500);

            // 最長等待 3 分鐘
            timeoutTimer = setTimeout(() => {
                if (finished) return;
                finished = true;
                cleanup();
                updateCloudStatusUI(`❌ ${pLabel} 授權逾時，請重新點擊登入`);
                showToast(`❌ ${pLabel} 授權逾時`);
                resolve(false);
            }, 180000);
        });
    }

    // ---------- Google 背景靜默續期（透過 Cloudflare Worker 以 refresh_token 換新 Token） ----------
    async function refreshGoogleAccessToken() {
        if (googleRefreshPromise) return googleRefreshPromise;

        const backendUrl = getCloudBackendBaseUrl();
        const refreshToken = String(cloudConfig.googleRefreshToken || '').trim();
        if (!/^https:\/\//i.test(backendUrl) || !refreshToken) {
            return false;
        }

        googleRefreshPromise = (async () => {
            try {
                const res = await gmRequestRaw({
                    method: 'POST',
                    url: `${backendUrl}/refresh/google`,
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                    },
                    data: JSON.stringify({ refreshToken }),
                });

                const data = res.json || {};
                if (res.status >= 200 && res.status < 300 && data.ok && data.accessToken) {
                    cloudConfig.googleAccessToken = String(data.accessToken);
                    cloudConfig.googleTokenExpiresAt = Number(data.expiresAt) || (Date.now() + 3500 * 1000);
                    if (data.refreshToken) {
                        cloudConfig.googleRefreshToken = String(data.refreshToken);
                    }
                    saveCloudConfig();
                    syncCloudModalInputs();
                    return true;
                }

                if (data.revoked || res.status === 401) {
                    cloudConfig.googleAccessToken = '';
                    cloudConfig.googleRefreshToken = '';
                    cloudConfig.googleTokenExpiresAt = 0;
                    cloudConfig.lastSyncNote = 'Google 長期授權已失效，請重新點擊登入';
                    saveCloudConfig();
                    syncCloudModalInputs();
                }
                return false;
            } catch (_) {
                return false;
            } finally {
                googleRefreshPromise = null;
            }
        })();

        return googleRefreshPromise;
    }

    function logoutGitHub() {
        cancelActiveOAuthLogin();
        cloudConfig.githubToken = '';
        cloudConfig.githubUser = '';
        cloudConfig.githubGistId = '';
        saveCloudConfig();
        syncCloudModalInputs();
        showToast('已登出 GitHub 帳號');
    }

    function logoutGoogle() {
        cancelActiveOAuthLogin();
        cloudConfig.googleAccessToken = '';
        cloudConfig.googleRefreshToken = '';
        cloudConfig.googleTokenExpiresAt = 0;
        cloudConfig.googleEmail = '';
        cloudConfig.googleFileId = '';
        saveCloudConfig();
        syncCloudModalInputs();
        showToast('已登出 Google 帳號');
    }

    // ---------- GitHub Gist 與 Google Drive (appDataFolder) API 讀寫 ----------
    async function githubFindOrValidateGistId(token) {
        let gistId = String(cloudConfig.githubGistId || '').trim();
        if (gistId) return gistId;

        const res = await gmRequestJson({
            method: 'GET',
            url: 'https://api.github.com/gists?per_page=100',
            headers: getGitHubHeaders(token),
        });
        const list = Array.isArray(res.json) ? res.json : [];
        const matched = list.find((g) => g && g.files && g.files[CLOUD_BACKUP_FILENAME]);
        if (matched && matched.id) {
            cloudConfig.githubGistId = matched.id;
            saveCloudConfig();
            return matched.id;
        }
        return '';
    }

    async function googleFindBackupFile(token) {
        if (cloudConfig.googleFileId) {
            try {
                const check = await gmRequestJson({
                    method: 'GET',
                    url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cloudConfig.googleFileId)}?fields=id,name,modifiedTime,trashed`,
                    headers: { Authorization: `Bearer ${token}` },
                });
                if (check.json && check.json.id && !check.json.trashed) {
                    return check.json;
                }
            } catch (err) {
                if (err.status === 401) throw err;
                cloudConfig.googleFileId = '';
                saveCloudConfig();
            }
        }

        const q = `name='${CLOUD_BACKUP_FILENAME}' and 'appDataFolder' in parents and trashed=false`;
        const searchUrl =
            `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}` +
            `&fields=files(id,name,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=5&spaces=appDataFolder`;
        const res = await gmRequestJson({
            method: 'GET',
            url: searchUrl,
            headers: { Authorization: `Bearer ${token}` },
        });
        const files = Array.isArray(res.json?.files) ? res.json.files : [];
        if (files.length > 0 && files[0].id) {
            cloudConfig.googleFileId = files[0].id;
            saveCloudConfig();
            return files[0];
        }
        return null;
    }

    async function getValidGoogleAccessToken() {
        if (isGoogleAccessTokenValid()) {
            return String(cloudConfig.googleAccessToken).trim();
        }
        if (cloudConfig.googleRefreshToken) {
            const refreshed = await refreshGoogleAccessToken();
            if (refreshed && isGoogleAccessTokenValid()) {
                return String(cloudConfig.googleAccessToken).trim();
            }
        }
        throw new Error('Google 授權已失效，請重新點擊登入');
    }

    async function cloudFetchRemote(provider, _retried = false) {
        if (provider === 'github') {
            const token = String(cloudConfig.githubToken || '').trim();
            if (!token) throw new Error('請先登入 GitHub 帳號');

            const gistId = await githubFindOrValidateGistId(token);
            if (!gistId) return { exists: false, data: null, updatedAt: 0 };

            const res = await gmRequestJson({
                method: 'GET',
                url: `https://api.github.com/gists/${encodeURIComponent(gistId)}`,
                headers: getGitHubHeaders(token),
            });
            const fileObj = res.json?.files?.[CLOUD_BACKUP_FILENAME];
            if (!fileObj) return { exists: false, data: null, updatedAt: 0 };

            let content = fileObj.content || '';
            if (fileObj.truncated && fileObj.raw_url) {
                const rawRes = await gmRequestJson({
                    method: 'GET',
                    url: fileObj.raw_url,
                    headers: { Authorization: `Bearer ${token}` },
                });
                content = rawRes.text || content;
            }

            const data = content ? JSON.parse(content) : null;
            const updatedAt = Number(data?.updatedAt) || (res.json?.updated_at ? Date.parse(res.json.updated_at) : 0) || 0;
            return { exists: !!data, data, updatedAt };
        }

        if (provider === 'google') {
            const token = await getValidGoogleAccessToken();
            try {
                const fileMeta = await googleFindBackupFile(token);
                if (!fileMeta || !fileMeta.id) return { exists: false, data: null, updatedAt: 0 };

                const res = await gmRequestJson({
                    method: 'GET',
                    url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileMeta.id)}?alt=media`,
                    headers: { Authorization: `Bearer ${token}` },
                });
                const data = res.json || (res.text ? JSON.parse(res.text) : null);
                const updatedAt =
                    Number(data?.updatedAt) ||
                    (fileMeta.modifiedTime ? Date.parse(fileMeta.modifiedTime) : 0) ||
                    0;
                return { exists: !!data, data, updatedAt };
            } catch (err) {
                if (err.status === 401 && !_retried && cloudConfig.googleRefreshToken) {
                    cloudConfig.googleAccessToken = '';
                    cloudConfig.googleTokenExpiresAt = 0;
                    const refreshed = await refreshGoogleAccessToken();
                    if (refreshed) return cloudFetchRemote('google', true);
                }
                if (err.status === 401) {
                    cloudConfig.googleAccessToken = '';
                    cloudConfig.googleTokenExpiresAt = 0;
                    saveCloudConfig();
                    syncCloudModalInputs();
                    throw new Error('Google 授權已過期，請重新點擊登入');
                }
                throw err;
            }
        }

        throw new Error('不支援的雲端服務');
    }

    async function cloudPushRemote(provider, payload, _retried = false) {
        if (provider === 'github') {
            const token = String(cloudConfig.githubToken || '').trim();
            if (!token) throw new Error('請先登入 GitHub 帳號');

            const gistId = await githubFindOrValidateGistId(token);
            const body = JSON.stringify({
                description: 'Erome 全能增強 雲端備份檔（請勿公開）',
                public: false,
                files: {
                    [CLOUD_BACKUP_FILENAME]: {
                        content: JSON.stringify(payload, null, 2),
                    },
                },
            });

            if (gistId) {
                await gmRequestJson({
                    method: 'PATCH',
                    url: `https://api.github.com/gists/${encodeURIComponent(gistId)}`,
                    headers: getGitHubHeaders(token),
                    data: body,
                });
            } else {
                const created = await gmRequestJson({
                    method: 'POST',
                    url: 'https://api.github.com/gists',
                    headers: getGitHubHeaders(token),
                    data: body,
                });
                if (created.json?.id) {
                    cloudConfig.githubGistId = created.json.id;
                    saveCloudConfig();
                }
            }
            return true;
        }

        if (provider === 'google') {
            const token = await getValidGoogleAccessToken();
            const jsonStr = JSON.stringify(payload, null, 2);

            try {
                const fileMeta = await googleFindBackupFile(token);
                if (fileMeta && fileMeta.id) {
                    await gmRequestJson({
                        method: 'PATCH',
                        url: `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileMeta.id)}?uploadType=media&fields=id,modifiedTime`,
                        headers: {
                            Authorization: `Bearer ${token}`,
                            'Content-Type': 'application/json; charset=UTF-8',
                        },
                        data: jsonStr,
                    });
                } else {
                    const boundary = `ef_boundary_${Date.now()}`;
                    const metadata = JSON.stringify({
                        name: CLOUD_BACKUP_FILENAME,
                        parents: ['appDataFolder'],
                        mimeType: 'application/json',
                    });
                    const multipartBody =
                        `--${boundary}\r\n` +
                        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
                        `${metadata}\r\n` +
                        `--${boundary}\r\n` +
                        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
                        `${jsonStr}\r\n` +
                        `--${boundary}--`;

                    const created = await gmRequestJson({
                        method: 'POST',
                        url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
                        headers: {
                            Authorization: `Bearer ${token}`,
                            'Content-Type': `multipart/related; boundary=${boundary}`,
                        },
                        data: multipartBody,
                    });
                    if (created.json?.id) {
                        cloudConfig.googleFileId = created.json.id;
                        saveCloudConfig();
                    }
                }
                return true;
            } catch (err) {
                if (err.status === 401 && !_retried && cloudConfig.googleRefreshToken) {
                    cloudConfig.googleAccessToken = '';
                    cloudConfig.googleTokenExpiresAt = 0;
                    const refreshed = await refreshGoogleAccessToken();
                    if (refreshed) return cloudPushRemote('google', payload, true);
                }
                if (err.status === 401) {
                    cloudConfig.googleAccessToken = '';
                    cloudConfig.googleTokenExpiresAt = 0;
                    saveCloudConfig();
                    syncCloudModalInputs();
                    throw new Error('Google 授權已過期，請重新點擊登入');
                }
                throw err;
            }
        }

        throw new Error('不支援的雲端服務');
    }

    let cloudBusy = false;

    function formatSyncTime(ts) {
        if (!ts) return '尚未同步';
        try {
            return new Date(ts).toLocaleString();
        } catch (_) {
            return String(ts);
        }
    }

    function updateCloudStatusUI(customLine = '') {
        const el = document.getElementById('ef-cloud-status');
        if (!el) return;
        const providerName = cloudConfig.lastSyncProvider === 'google'
            ? 'Google Drive'
            : (cloudConfig.lastSyncProvider === 'github' ? 'GitHub Gist' : '無');
        const lines = [
            `上次同步：${formatSyncTime(cloudConfig.lastSyncAt)}${cloudConfig.lastSyncAt ? ` (${providerName})` : ''}`,
            `目前本機：收藏 ${favorites.length} 筆｜類別 ${favCategories.length} 個｜黑名單 ${blockedAuthors.length + blockedKeywords.length} 筆`,
        ];
        if (customLine) {
            lines.push(`狀態：${customLine}`);
        } else if (cloudConfig.lastSyncNote) {
            lines.push(`紀錄：${cloudConfig.lastSyncNote}`);
        }
        el.textContent = lines.join('\n');
    }

    async function ensureProviderReadyForAction(provider, isAuto = false) {
        if (provider === 'github') {
            if (cloudConfig.githubToken) return true;
            if (!isAuto) showToast('請先點擊「使用 GitHub 帳號登入並授權」');
            return false;
        }
        if (provider === 'google') {
            if (isGoogleAccessTokenValid()) return true;
            if (cloudConfig.googleRefreshToken) {
                const ok = await refreshGoogleAccessToken();
                if (ok) return true;
            }
            if (isAuto) {
                cloudConfig.lastSyncNote = 'Google 授權已失效，請開啟雲端視窗重新登入';
                saveCloudConfig();
                updateCloudStatusUI(cloudConfig.lastSyncNote);
                return false;
            }
            return await startBackendOAuthLogin('google');
        }
        return false;
    }

    async function cloudUpload(provider = cloudConfig.activeProvider, { isAuto = false, force = false } = {}) {
        if (cloudBusy) return false;
        const ready = await ensureProviderReadyForAction(provider, isAuto);
        if (!ready) return false;

        cloudBusy = true;
        const pLabel = provider === 'google' ? 'Google Drive' : 'GitHub Gist';
        updateCloudStatusUI(`⏳ 正在檢查並上傳至 ${pLabel}...`);

        try {
            if (cloudConfig.overwriteProtection && !force) {
                const remote = await cloudFetchRemote(provider);
                if (remote.exists && remote.data) {
                    const remoteFavs = Array.isArray(remote.data.favorites) ? remote.data.favorites.length : 0;
                    const remoteNewer = remote.updatedAt > (cloudConfig.lastSyncAt || 0) + 2000;
                    const majorShrink = remoteFavs > 0 && (favorites.length === 0 || favorites.length < Math.floor(remoteFavs * 0.7));

                    if (remoteNewer || majorShrink) {
                        const reason = majorShrink
                            ? `雲端有 ${remoteFavs} 筆收藏，但本機僅 ${favorites.length} 筆`
                            : `雲端有較新備份（${formatSyncTime(remote.updatedAt)}）`;

                        if (isAuto) {
                            cloudConfig.lastSyncNote = `⚠️ 防覆蓋已暫停自動上傳：${reason}`;
                            saveCloudConfig();
                            updateCloudStatusUI(cloudConfig.lastSyncNote);
                            showToast(`⚠️ ${pLabel} 防覆蓋保護：${reason}，請先至雲端同步還原`);
                            return false;
                        }

                        const ok = window.confirm(
                            `⚠️ 跨裝置防覆蓋提醒（${pLabel}）\n${reason}。\n\n建議先按「合併還原」再上傳。\n確定要直接用本機資料覆蓋雲端嗎？`
                        );
                        if (!ok) {
                            updateCloudStatusUI('已取消上傳');
                            return false;
                        }
                    }
                }
            }

            const payload = buildFullBackupPayload();
            await cloudPushRemote(provider, payload);

            cloudConfig.lastSyncAt = payload.updatedAt;
            cloudConfig.localUpdatedAt = payload.updatedAt;
            cloudConfig.lastSyncProvider = provider;
            cloudConfig.lastSyncNote = `${isAuto ? '自動' : '手動'}上傳成功（收藏 ${favorites.length} 筆）`;
            saveCloudConfig();
            updateCloudStatusUI(cloudConfig.lastSyncNote);
            if (!isAuto) {
                showToast(`☁️ 已備份至 ${pLabel}（收藏 ${favorites.length} 筆）`);
            }
            return true;
        } catch (err) {
            const msg = `上傳失敗：${err?.message || err}`;
            cloudConfig.lastSyncNote = msg;
            saveCloudConfig();
            updateCloudStatusUI(`❌ ${msg}`);
            if (!isAuto) showToast(`❌ ${pLabel} ${msg}`);
            return false;
        } finally {
            cloudBusy = false;
        }
    }

    async function cloudDownload(provider = cloudConfig.activeProvider, { replace = false } = {}) {
        if (cloudBusy) return false;
        const ready = await ensureProviderReadyForAction(provider, false);
        if (!ready) return false;

        const pLabel = provider === 'google' ? 'Google Drive' : 'GitHub Gist';
        if (replace) {
            const ok = window.confirm(
                `確定要使用 ${pLabel} 的雲端資料「完全覆蓋」本機收藏、類別、黑名單與設定嗎？\n（本機尚未上傳的新項目將被覆蓋）`
            );
            if (!ok) return false;
        }

        cloudBusy = true;
        updateCloudStatusUI(`⏳ 正在從 ${pLabel} 下載備份...`);

        try {
            const remote = await cloudFetchRemote(provider);
            if (!remote.exists || !remote.data) {
                const msg = `${pLabel} 上尚未找到備份檔`;
                updateCloudStatusUI(`ℹ️ ${msg}`);
                showToast(`ℹ️ ${msg}`);
                return false;
            }

            const res = importJsonBackupOrFavorites(remote.data, { replace, fromCloud: true, silent: true });
            if (!res.ok) {
                throw new Error('雲端資料格式無法解析');
            }

            const syncTs = Math.max(remote.updatedAt || 0, Date.now());
            cloudConfig.lastSyncAt = syncTs;
            cloudConfig.localUpdatedAt = syncTs;
            cloudConfig.lastSyncProvider = provider;
            cloudConfig.lastSyncNote = replace
                ? `覆蓋還原成功（共 ${favorites.length} 筆收藏）`
                : `合併還原成功（收藏 +${res.favAdded}、類別 +${res.catAdded}）`;
            saveCloudConfig();
            updateCloudStatusUI(cloudConfig.lastSyncNote);
            showToast(`☁️ ${pLabel} ${cloudConfig.lastSyncNote}`);
            return true;
        } catch (err) {
            const msg = `還原失敗：${err?.message || err}`;
            cloudConfig.lastSyncNote = msg;
            saveCloudConfig();
            updateCloudStatusUI(`❌ ${msg}`);
            showToast(`❌ ${pLabel} ${msg}`);
            return false;
        } finally {
            cloudBusy = false;
        }
    }

    function syncCloudModalInputs() {
        const modal = document.getElementById('ef-cloud-modal');
        if (!modal) return;

        const autoChk = modal.querySelector('#ef-cl-auto-sync');
        const protectChk = modal.querySelector('#ef-cl-protect');
        if (autoChk) autoChk.checked = !!cloudConfig.autoSync;
        if (protectChk) protectChk.checked = !!cloudConfig.overwriteProtection;

        modal.querySelectorAll('.ef-cloud-tab').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.provider === cloudConfig.activeProvider);
        });
        modal.querySelectorAll('.ef-cloud-pane').forEach((pane) => {
            pane.classList.toggle('active', pane.dataset.provider === cloudConfig.activeProvider);
        });

        // GitHub 登入狀態
        const ghLoggedIn = !!String(cloudConfig.githubToken || '').trim();
        const ghAuthArea = modal.querySelector('#ef-gh-logged-in-area');
        const ghLoginBtn = modal.querySelector('#ef-cl-gh-oauth-btn');
        const ghAcctLabel = modal.querySelector('#ef-gh-account-label');
        if (ghAuthArea) ghAuthArea.style.display = ghLoggedIn ? 'flex' : 'none';
        if (ghLoginBtn) ghLoginBtn.style.display = ghLoggedIn ? 'none' : 'flex';
        if (ghAcctLabel) {
            ghAcctLabel.textContent = cloudConfig.githubUser
                ? `🐙 已授權帳號：@${cloudConfig.githubUser}（長期有效）`
                : '🐙 已授權 GitHub 帳號（長期有效）';
        }

        // Google 登入狀態
        const ggSessionActive = hasGoogleAuthSession();
        const ggHasRefresh = !!String(cloudConfig.googleRefreshToken || '').trim();
        const ggAuthArea = modal.querySelector('#ef-gg-logged-in-area');
        const ggLoginBtn = modal.querySelector('#ef-cl-gg-oauth-btn');
        const ggAcctRow = modal.querySelector('#ef-gg-account-row');
        const ggAcctLabel = modal.querySelector('#ef-gg-account-label');

        if (ggAuthArea) ggAuthArea.style.display = ggSessionActive ? 'flex' : 'none';
        if (ggLoginBtn) ggLoginBtn.style.display = ggSessionActive ? 'none' : 'flex';
        if (ggAcctRow) ggAcctRow.classList.toggle('expired', !ggSessionActive);
        if (ggAcctLabel && ggSessionActive) {
            const labelMail = cloudConfig.googleEmail || 'Google 帳戶';
            ggAcctLabel.textContent = ggHasRefresh
                ? `🔵 已授權：${labelMail}（長期有效・自動續期）`
                : `🔵 已授權：${labelMail}`;
        }

        updateCloudStatusUI();
    }

    function createCloudSyncModal() {
        if (document.getElementById('ef-cloud-modal') || !document.body) return;

        const modal = document.createElement('div');
        modal.id = 'ef-cloud-modal';
        modal.className = 'ef-modal-backdrop';
        modal.innerHTML = `
            <div class="ef-modal-card">
                <div class="ef-modal-head">
                    <span>☁️ 雲端同步備份（GitHub / Google）</span>
                    <button id="ef-cl-close" class="ef-small-btn" type="button">✕ 關閉</button>
                </div>
                <div class="ef-cloud-tabs">
                    <button class="ef-cloud-tab" data-provider="github" type="button">🐙 GitHub 帳號</button>
                    <button class="ef-cloud-tab" data-provider="google" type="button">🔵 Google 帳號</button>
                </div>
                <div class="ef-modal-body">
                    <div id="ef-cloud-status" class="ef-cloud-status-box"></div>

                    <div class="ef-cloud-box">
                        <label class="ef-row">
                            <span>開啟背景自動備份（變更後 8 秒同步目前分頁雲端）</span>
                            <input type="checkbox" id="ef-cl-auto-sync">
                        </label>
                        <label class="ef-row">
                            <span>跨裝置防覆蓋保護（防止舊資料或空清單蓋掉雲端）</span>
                            <input type="checkbox" id="ef-cl-protect">
                        </label>
                    </div>

                    <!-- GitHub OAuth 分頁 -->
                    <div class="ef-cloud-pane" data-provider="github">
                        <div class="ef-cloud-box">
                            <button id="ef-cl-gh-oauth-btn" class="ef-oauth-login-btn ef-oauth-btn-github" type="button">
                                🐙 使用 GitHub 帳號登入並授權
                            </button>

                            <div id="ef-gh-auth-card" class="ef-device-code-card">
                                <div id="ef-gh-auth-hint" style="font-size:12px;color:#ffd1e1;line-height:1.45;"></div>
                                <div class="ef-cloud-actions" style="justify-content:center;">
                                    <a id="ef-gh-auth-open" class="ef-small-btn primary" href="#" target="_blank" style="text-decoration:none;">🔗 開啟 GitHub 授權視窗</a>
                                    <button id="ef-gh-auth-cancel" class="ef-small-btn danger" type="button">取消</button>
                                </div>
                            </div>

                            <div id="ef-gh-logged-in-area" style="display:none;flex-direction:column;gap:9px;">
                                <div class="ef-oauth-account-row">
                                    <span id="ef-gh-account-label">🐙 已授權 GitHub 帳號</span>
                                    <div style="display:flex;gap:6px;">
                                        <button id="ef-cl-gh-switch" class="ef-small-btn" type="button">🔄 切換帳號</button>
                                        <button id="ef-cl-gh-logout" class="ef-small-btn danger" type="button">🚪 登出</button>
                                    </div>
                                </div>
                                <div class="ef-cloud-actions">
                                    <button id="ef-cl-gh-up" class="ef-small-btn primary" type="button">⬆️ 立即上傳</button>
                                    <button id="ef-cl-gh-down-merge" class="ef-small-btn success" type="button">⬇️ 合併還原</button>
                                    <button id="ef-cl-gh-down-replace" class="ef-small-btn danger" type="button">🔄 覆蓋還原</button>
                                </div>
                            </div>

                            <div class="ef-cloud-hint">備份檔（${CLOUD_BACKUP_FILENAME}）以「私密 Gist」儲存在你自己的 GitHub 帳號，登入一次即長期有效，支援背景自動備份。</div>
                        </div>
                    </div>

                    <!-- Google OAuth 分頁 -->
                    <div class="ef-cloud-pane" data-provider="google">
                        <div class="ef-cloud-box">
                            <button id="ef-cl-gg-oauth-btn" class="ef-oauth-login-btn ef-oauth-btn-google" type="button">
                                🔵 使用 Google 帳號登入並授權
                            </button>

                            <div id="ef-gg-auth-card" class="ef-device-code-card">
                                <div id="ef-gg-auth-hint" style="font-size:12px;color:#ffd1e1;line-height:1.45;"></div>
                                <div class="ef-cloud-actions" style="justify-content:center;">
                                    <a id="ef-gg-auth-open" class="ef-small-btn primary" href="#" target="_blank" style="text-decoration:none;">🔗 開啟 Google 授權視窗</a>
                                    <button id="ef-gg-auth-cancel" class="ef-small-btn danger" type="button">取消</button>
                                </div>
                            </div>

                            <div id="ef-gg-logged-in-area" style="display:none;flex-direction:column;gap:9px;">
                                <div id="ef-gg-account-row" class="ef-oauth-account-row">
                                    <span id="ef-gg-account-label">🔵 已授權 Google 帳戶</span>
                                    <div style="display:flex;gap:6px;">
                                        <button id="ef-cl-gg-switch" class="ef-small-btn" type="button">🔄 切換帳號</button>
                                        <button id="ef-cl-gg-logout" class="ef-small-btn danger" type="button">🚪 登出</button>
                                    </div>
                                </div>
                                <div class="ef-cloud-actions">
                                    <button id="ef-cl-gg-up" class="ef-small-btn primary" type="button">⬆️ 立即上傳</button>
                                    <button id="ef-cl-gg-down-merge" class="ef-small-btn success" type="button">⬇️ 合併還原</button>
                                    <button id="ef-cl-gg-down-replace" class="ef-small-btn danger" type="button">🔄 覆蓋還原</button>
                                </div>
                            </div>

                            <div class="ef-cloud-hint">備份檔（${CLOUD_BACKUP_FILENAME}）儲存在 Google 雲端硬碟「隱藏專屬空間」，不會出現在硬碟首頁或近期存取中，避免誤刪；登入後支援背景自動續期與自動備份。</div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeCloudSyncModal();
        });
        modal.querySelector('#ef-cl-close').addEventListener('click', closeCloudSyncModal);

        modal.querySelectorAll('.ef-cloud-tab').forEach((btn) => {
            btn.addEventListener('click', () => {
                cancelActiveOAuthLogin();
                cloudConfig.activeProvider = btn.dataset.provider === 'google' ? 'google' : 'github';
                saveCloudConfig();
                syncCloudModalInputs();
            });
        });

        modal.querySelector('#ef-cl-auto-sync').addEventListener('change', (e) => {
            cloudConfig.autoSync = !!e.target.checked;
            saveCloudConfig();
            showToast(cloudConfig.autoSync ? '☁️ 已開啟背景自動備份' : '已關閉背景自動備份');
        });
        modal.querySelector('#ef-cl-protect').addEventListener('change', (e) => {
            cloudConfig.overwriteProtection = !!e.target.checked;
            saveCloudConfig();
            showToast(cloudConfig.overwriteProtection ? '🛡️ 已開啟跨裝置防覆蓋保護' : '已關閉跨裝置防覆蓋保護');
        });

        // GitHub 事件
        modal.querySelector('#ef-cl-gh-oauth-btn').addEventListener('click', () => startBackendOAuthLogin('github'));
        modal.querySelector('#ef-cl-gh-switch').addEventListener('click', () => startBackendOAuthLogin('github'));
        modal.querySelector('#ef-gh-auth-cancel').addEventListener('click', () => cancelActiveOAuthLogin('已取消 GitHub 授權'));
        modal.querySelector('#ef-cl-gh-logout').addEventListener('click', logoutGitHub);
        modal.querySelector('#ef-cl-gh-up').addEventListener('click', () => cloudUpload('github', { isAuto: false, force: false }));
        modal.querySelector('#ef-cl-gh-down-merge').addEventListener('click', () => cloudDownload('github', { replace: false }));
        modal.querySelector('#ef-cl-gh-down-replace').addEventListener('click', () => cloudDownload('github', { replace: true }));

        // Google 事件
        modal.querySelector('#ef-cl-gg-oauth-btn').addEventListener('click', () => startBackendOAuthLogin('google'));
        modal.querySelector('#ef-cl-gg-switch').addEventListener('click', () => startBackendOAuthLogin('google'));
        modal.querySelector('#ef-gg-auth-cancel').addEventListener('click', () => cancelActiveOAuthLogin('已取消 Google 授權'));
        modal.querySelector('#ef-cl-gg-logout').addEventListener('click', logoutGoogle);
        modal.querySelector('#ef-cl-gg-up').addEventListener('click', () => cloudUpload('google', { isAuto: false, force: false }));
        modal.querySelector('#ef-cl-gg-down-merge').addEventListener('click', () => cloudDownload('google', { replace: false }));
        modal.querySelector('#ef-cl-gg-down-replace').addEventListener('click', () => cloudDownload('google', { replace: true }));
    }

    function openCloudSyncModal() {
        createCloudSyncModal();
        const modal = document.getElementById('ef-cloud-modal');
        const host = getFullscreenElement() || document.body;
        if (modal && host && modal.parentElement !== host) {
            host.appendChild(modal);
        }
        syncCloudModalInputs();
        modal?.classList.add('open');
    }

    function closeCloudSyncModal() {
        cancelActiveOAuthLogin();
        document.getElementById('ef-cloud-modal')?.classList.remove('open');
    }

    async function autoCheckCloudUpdatesOnLoad() {
        if (cloudBusy || isRestoringFromCloud || !cloudConfig.autoSync) return;
        const provider = cloudConfig.activeProvider;
        if (!hasCloudCredentials(provider)) return;

        // 2 分鐘冷卻，避免每次換頁頻繁請求雲端 API
        try {
            const lastCheck = Number(sessionStorage.getItem('ef_cloud_auto_pull_ts') || 0);
            if (Date.now() - lastCheck < 120000) return;
            sessionStorage.setItem('ef_cloud_auto_pull_ts', String(Date.now()));
        } catch (_) {}

        cloudBusy = true;
        try {
            const remote = await cloudFetchRemote(provider);
            if (!remote.exists || !remote.data) return;
            if (remote.updatedAt > (cloudConfig.lastSyncAt || 0) + 3000) {
                const res = importJsonBackupOrFavorites(remote.data, { replace: false, fromCloud: true, silent: true });
                if (res.ok) {
                    cloudConfig.lastSyncAt = Math.max(remote.updatedAt, Date.now());
                    cloudConfig.lastSyncProvider = provider;
                    cloudConfig.lastSyncNote = `進頁自動同步完成（收藏 +${res.favAdded}）`;
                    saveCloudConfig();
                    updateCloudStatusUI(cloudConfig.lastSyncNote);
                    showToast(`☁️ 已自動從雲端同步最新資料`);
                }
            }
        } catch (_) {
            // 背景靜默檢查失敗時不打擾使用者
        } finally {
            cloudBusy = false;
        }
    }

    // ==================== 15.6 收藏管理視窗（含搜尋與批次分類） ====================
    let modalFavSearch = '';
    let favBatchMode = false;
    const favBatchSelected = new Set();

    function batchMoveFavoritesCategory(srcs, targetCat) {
        if (!srcs || srcs.length === 0) return;
        const cleanCat = String(targetCat || '').trim();
        if (cleanCat && !favCategories.includes(cleanCat)) {
            favCategories.push(cleanCat);
            saveFavCategories();
        }
        const srcSet = new Set(srcs);
        let moved = 0;
        favorites.forEach((f) => {
            if (srcSet.has(f.src)) {
                f.category = cleanCat;
                moved++;
            }
        });
        if (moved > 0) {
            saveFavorites();
            setLastUsedFavCategory(cleanCat);
            favBatchSelected.clear();
            syncFavButtons();
            updateFavCategoryBarUI();
            renderFavManagerList();
            if (feedOpen && feedMode === 'favorites') rebuildFeedSlides(0);
            showToast(`📁 已將 ${moved} 部影片移至「${getFavCategoryDisplayName(cleanCat)}」`);
        }
    }

    function batchDeleteFavorites(srcs) {
        if (!srcs || srcs.length === 0) return;
        if (!window.confirm(`確定要移除所選的 ${srcs.length} 部收藏影片嗎？`)) return;
        const removeSet = new Set(srcs);
        favorites = favorites.filter((f) => !removeSet.has(f.src));
        removeSet.forEach((s) => favSrcSet.delete(s));
        favBatchSelected.clear();
        saveFavorites();
        syncFavButtons();
        updateStats();
        updateModeTabLabels();
        updateFavCategoryBarUI();
        renderFavManagerList();
        if (feedOpen && feedMode === 'favorites') rebuildFeedSlides(0);
        showToast(`🗑️ 已移除 ${removeSet.size} 部收藏影片`);
    }

    function createFavManagerModal() {
        if (document.getElementById('ef-fav-modal') || !document.body) return;

        const modal = document.createElement('div');
        modal.id = 'ef-fav-modal';
        modal.className = 'ef-modal-backdrop';
        modal.innerHTML = `
            <div class="ef-modal-card">
                <div class="ef-modal-head">
                    <span id="ef-fav-modal-title">❤️ 我的收藏清單</span>
                    <button id="ef-fav-close-btn" class="ef-small-btn" type="button">✕ 關閉</button>
                </div>
                <div class="ef-modal-tools">
                    <button id="ef-fav-play-all" class="ef-small-btn primary" type="button">🎬 抖音播放</button>
                    <button id="ef-fav-batch-toggle" class="ef-small-btn" type="button">☑️ 批次分類</button>
                    <button id="ef-fav-open-cloud" class="ef-small-btn" type="button">☁️ 雲端同步</button>
                    <button id="ef-fav-export-json" class="ef-small-btn" type="button">💾 匯出</button>
                    <button id="ef-fav-import-json" class="ef-small-btn" type="button">📥 匯入</button>
                    <button id="ef-fav-copy-links" class="ef-small-btn" type="button">📋 複製連結</button>
                    <button id="ef-fav-clear-all" class="ef-small-btn danger" type="button">🗑️ 清空</button>
                </div>
                <div class="ef-modal-cat-section">
                    <div class="ef-fav-search-row">
                        <input id="ef-fav-search-input" class="ef-text-input" type="text" placeholder="🔍 搜尋收藏標題、作者或類別...">
                        <button id="ef-fav-search-clear" class="ef-small-btn" type="button" style="display:none;">✕</button>
                    </div>
                    <div class="ef-input-row">
                        <input id="ef-fav-new-cat-input" class="ef-text-input" type="text" maxlength="24" placeholder="建立新收藏類別（例如：最愛、日系）...">
                        <button id="ef-fav-new-cat-btn" class="ef-small-btn primary" type="button">＋ 新增類別</button>
                    </div>
                    <div id="ef-fav-cat-tabs" class="ef-modal-cat-tabs"></div>
                    <div id="ef-fav-cat-manage-row" style="display:none;gap:6px;align-items:center;">
                        <button id="ef-fav-cat-rename" class="ef-small-btn" type="button">✏️ 重新命名類別</button>
                        <button id="ef-fav-cat-delete" class="ef-small-btn danger" type="button">🗑️ 刪除類別</button>
                    </div>
                </div>
                <div id="ef-fav-batch-bar" class="ef-fav-batch-bar">
                    <span id="ef-fav-batch-count">已選 0 筆</span>
                    <button id="ef-fav-batch-select-all" class="ef-small-btn" type="button">全選目前列表</button>
                    <select id="ef-fav-batch-target" class="ef-select" title="選擇目標類別"></select>
                    <button id="ef-fav-batch-move" class="ef-small-btn primary" type="button">📁 移至類別</button>
                    <button id="ef-fav-batch-del" class="ef-small-btn danger" type="button">🗑️ 刪除所選</button>
                </div>
                <div id="ef-fav-list" class="ef-modal-body"></div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeFavManager();
        });
        modal.querySelector('#ef-fav-close-btn').addEventListener('click', closeFavManager);
        modal.querySelector('#ef-fav-play-all').addEventListener('click', () => {
            const targetCat = modalFavCategory;
            closeFavManager();
            openFeedMode('favorites', 0, targetCat);
        });
        modal.querySelector('#ef-fav-open-cloud').addEventListener('click', () => {
            closeFavManager();
            openCloudSyncModal();
        });
        modal.querySelector('#ef-fav-export-json').addEventListener('click', exportFavoritesJson);
        modal.querySelector('#ef-fav-import-json').addEventListener('click', triggerJsonImportPicker);

        // 搜尋輸入框
        const searchInput = modal.querySelector('#ef-fav-search-input');
        const searchClear = modal.querySelector('#ef-fav-search-clear');
        searchInput.addEventListener('input', () => {
            modalFavSearch = searchInput.value;
            searchClear.style.display = modalFavSearch ? 'inline-block' : 'none';
            renderFavManagerList();
        });
        searchClear.addEventListener('click', () => {
            modalFavSearch = '';
            searchInput.value = '';
            searchClear.style.display = 'none';
            renderFavManagerList();
        });

        // 批次分類模式開關
        modal.querySelector('#ef-fav-batch-toggle').addEventListener('click', () => {
            favBatchMode = !favBatchMode;
            if (!favBatchMode) favBatchSelected.clear();
            renderFavManagerList();
        });

        modal.querySelector('#ef-fav-batch-select-all').addEventListener('click', () => {
            const filtered = getFilteredFavorites(modalFavCategory, modalFavSearch);
            const allSelected = filtered.length > 0 && filtered.every((f) => favBatchSelected.has(f.src));
            if (allSelected) {
                filtered.forEach((f) => favBatchSelected.delete(f.src));
            } else {
                filtered.forEach((f) => favBatchSelected.add(f.src));
            }
            renderFavManagerList();
        });

        modal.querySelector('#ef-fav-batch-move').addEventListener('click', () => {
            if (favBatchSelected.size === 0) {
                showToast('請先勾選要分類的影片');
                return;
            }
            const targetCat = modal.querySelector('#ef-fav-batch-target')?.value || '';
            batchMoveFavoritesCategory(Array.from(favBatchSelected), targetCat);
        });

        modal.querySelector('#ef-fav-batch-del').addEventListener('click', () => {
            if (favBatchSelected.size === 0) {
                showToast('請先勾選要刪除的影片');
                return;
            }
            batchDeleteFavorites(Array.from(favBatchSelected));
        });

        const newCatInput = modal.querySelector('#ef-fav-new-cat-input');
        const addCategoryHandler = () => {
            const created = createFavCategory(newCatInput.value);
            if (!created) return;
            newCatInput.value = '';
            modalFavCategory = created;
            renderFavManagerList();
            showToast(`📁 已建立類別「${created}」`);
        };
        modal.querySelector('#ef-fav-new-cat-btn').addEventListener('click', addCategoryHandler);
        newCatInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') addCategoryHandler();
        });

        modal.querySelector('#ef-fav-cat-rename').addEventListener('click', () => {
            if (modalFavCategory === FAV_CAT_ALL || modalFavCategory === FAV_CAT_UNCATEGORIZED) return;
            const nextName = window.prompt(`將類別「${modalFavCategory}」重新命名為：`, modalFavCategory);
            if (nextName !== null) {
                renameFavCategory(modalFavCategory, nextName);
            }
        });

        modal.querySelector('#ef-fav-cat-delete').addEventListener('click', () => {
            if (modalFavCategory === FAV_CAT_ALL || modalFavCategory === FAV_CAT_UNCATEGORIZED) return;
            if (!window.confirm(`確定要刪除類別「${modalFavCategory}」嗎？（該類別下的影片會保留並移至「未分類」）`)) return;
            deleteFavCategory(modalFavCategory);
        });

        modal.querySelector('#ef-fav-copy-links').addEventListener('click', () => {
            const list = getFilteredFavorites(modalFavCategory, modalFavSearch);
            if (list.length === 0) {
                showToast('目前列表沒有收藏影片');
                return;
            }
            const uniqueAlbums = Array.from(new Set(list.map((f) => f.albumUrl).filter(Boolean)));
            const text = uniqueAlbums.join('\n');
            const msg = `已複製 ${uniqueAlbums.length} 筆相簿連結`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(
                    () => showToast(msg),
                    () => fallbackCopyText(text, msg)
                );
            } else {
                fallbackCopyText(text, msg);
            }
        });

        modal.querySelector('#ef-fav-clear-all').addEventListener('click', () => {
            const list = getFilteredFavorites(modalFavCategory, modalFavSearch);
            if (list.length === 0) return;
            const catName = getFavCategoryDisplayName(modalFavCategory);
            const msg = (modalFavCategory === FAV_CAT_ALL && !modalFavSearch.trim())
                ? `確定要清空全部 ${favorites.length} 部收藏影片嗎？`
                : `確定要清空目前篩選結果中的 ${list.length} 部收藏影片嗎？`;
            if (!window.confirm(msg)) return;

            if (modalFavCategory === FAV_CAT_ALL && !modalFavSearch.trim()) {
                favorites = [];
                favSrcSet.clear();
            } else {
                const removeSrcs = new Set(list.map((f) => f.src));
                favorites = favorites.filter((f) => !removeSrcs.has(f.src));
                removeSrcs.forEach((s) => favSrcSet.delete(s));
            }
            favBatchSelected.clear();
            saveFavorites();
            syncFavButtons();
            updateStats();
            updateModeTabLabels();
            updateFavCategoryBarUI();
            renderFavManagerList();
            if (feedOpen && feedMode === 'favorites') rebuildFeedSlides(0);
            showToast(modalFavCategory === FAV_CAT_ALL && !modalFavSearch.trim() ? '已清空所有收藏' : `已清空「${catName}」篩選結果`);
        });
    }

    function fallbackCopyText(text, successMsg) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        (getFullscreenElement() || document.body).appendChild(ta);
        ta.select();
        try {
            document.execCommand('copy');
            showToast(successMsg);
        } catch (_) {
            showToast('複製失敗，請手動複製');
        }
        ta.remove();
    }

    function renderFavManagerList() {
        const listEl = document.getElementById('ef-fav-list');
        const titleEl = document.getElementById('ef-fav-modal-title');
        const tabsEl = document.getElementById('ef-fav-cat-tabs');
        const manageRow = document.getElementById('ef-fav-cat-manage-row');
        const playBtn = document.getElementById('ef-fav-play-all');
        const batchToggleBtn = document.getElementById('ef-fav-batch-toggle');
        const batchBar = document.getElementById('ef-fav-batch-bar');
        const batchCountEl = document.getElementById('ef-fav-batch-count');
        const batchSelectAllBtn = document.getElementById('ef-fav-batch-select-all');
        const batchTargetSel = document.getElementById('ef-fav-batch-target');
        if (!listEl) return;

        if (
            modalFavCategory !== FAV_CAT_ALL &&
            modalFavCategory !== FAV_CAT_UNCATEGORIZED &&
            !favCategories.includes(modalFavCategory)
        ) {
            modalFavCategory = FAV_CAT_ALL;
        }

        // 清除已不存在的勾選項
        for (const s of Array.from(favBatchSelected)) {
            if (!favSrcSet.has(s)) favBatchSelected.delete(s);
        }

        const filtered = getFilteredFavorites(modalFavCategory, modalFavSearch);
        const catName = getFavCategoryDisplayName(modalFavCategory);

        if (titleEl) {
            titleEl.textContent = modalFavSearch.trim()
                ? `❤️ 收藏清單 (${filtered.length} / ${favorites.length})`
                : `❤️ 我的收藏清單 (${favorites.length})`;
        }
        if (playBtn) {
            playBtn.textContent = modalFavCategory === FAV_CAT_ALL
                ? '🎬 抖音播放'
                : `🎬 播放「${catName}」`;
        }
        if (batchToggleBtn) {
            batchToggleBtn.classList.toggle('primary', favBatchMode);
            batchToggleBtn.textContent = favBatchMode ? '✓ 完成批次' : '☑️ 批次分類';
        }
        if (batchBar) {
            batchBar.classList.toggle('open', favBatchMode);
        }
        if (batchCountEl) {
            batchCountEl.textContent = `已選 ${favBatchSelected.size} 筆`;
        }
        if (batchSelectAllBtn) {
            const allSelected = filtered.length > 0 && filtered.every((f) => favBatchSelected.has(f.src));
            batchSelectAllBtn.textContent = allSelected ? '取消全選' : `全選 (${filtered.length})`;
        }
        if (batchTargetSel) {
            const prevTarget = batchTargetSel.value;
            batchTargetSel.innerHTML = [
                `<option value="">📌 未分類</option>`,
                ...favCategories.map((c) => `<option value="${escapeHtml(c)}">📁 ${escapeHtml(c)}</option>`),
            ].join('');
            if (prevTarget && favCategories.includes(prevTarget)) {
                batchTargetSel.value = prevTarget;
            }
        }

        if (tabsEl) {
            tabsEl.innerHTML = '';
            const tabs = [
                { value: FAV_CAT_ALL, label: `全部 (${favorites.length})` },
                { value: FAV_CAT_UNCATEGORIZED, label: `未分類 (${getFavCategoryCount(FAV_CAT_UNCATEGORIZED)})` },
                ...favCategories.map((c) => ({ value: c, label: `📁 ${c} (${getFavCategoryCount(c)})` })),
            ];
            tabs.forEach((tab) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = `ef-cat-tab-btn${modalFavCategory === tab.value ? ' active' : ''}`;
                btn.textContent = tab.label;
                btn.addEventListener('click', () => {
                    modalFavCategory = tab.value;
                    renderFavManagerList();
                });
                tabsEl.appendChild(btn);
            });
        }

        if (manageRow) {
            const isCustom = modalFavCategory !== FAV_CAT_ALL && modalFavCategory !== FAV_CAT_UNCATEGORIZED;
            manageRow.style.display = isCustom ? 'flex' : 'none';
        }

        if (filtered.length === 0) {
            listEl.innerHTML = modalFavSearch.trim()
                ? `<div style="text-align:center;color:#9ca3af;padding:36px 12px;">找不到符合「${escapeHtml(modalFavSearch.trim())}」的收藏影片。</div>`
                : (modalFavCategory === FAV_CAT_ALL
                    ? `<div style="text-align:center;color:#9ca3af;padding:36px 12px;">還沒有收藏影片喔！<br>在抖音模式點右側 ❤️ 選擇類別，或點上方「雲端同步／匯入」還原備份。</div>`
                    : `<div style="text-align:center;color:#9ca3af;padding:36px 12px;">「${escapeHtml(catName)}」目前還沒有收藏影片。</div>`);
            return;
        }

        const catFullList = getFilteredFavorites(modalFavCategory);

        listEl.innerHTML = '';
        filtered.forEach((item) => {
            const selected = favBatchMode && favBatchSelected.has(item.src);
            const row = document.createElement('div');
            row.className = `ef-fav-item${selected ? ' is-selected' : ''}`;
            const dateStr = item.savedAt ? new Date(item.savedAt).toLocaleDateString() : '';
            const catOptionsHtml = [
                `<option value="" ${!item.category ? 'selected' : ''}>📌 未分類</option>`,
                ...favCategories.map(
                    (c) => `<option value="${escapeHtml(c)}" ${item.category === c ? 'selected' : ''}>📁 ${escapeHtml(c)}</option>`
                ),
            ].join('');

            row.innerHTML = `
                ${favBatchMode ? `<input class="ef-fav-chk" type="checkbox" ${selected ? 'checked' : ''}>` : ''}
                <img class="ef-fav-thumb" src="${escapeHtml(item.poster)}" alt="" loading="lazy">
                <div class="ef-fav-info">
                    <div class="ef-fav-title">${escapeHtml(item.title)}</div>
                    <div class="ef-fav-meta">${item.author ? `@${escapeHtml(item.author)} · ` : ''}${escapeHtml(dateStr)}</div>
                    <select class="ef-fav-cat-select" title="變更收藏類別">${catOptionsHtml}</select>
                </div>
                <div class="ef-fav-item-actions">
                    <a class="ef-small-btn" href="${escapeHtml(item.albumUrl)}" target="_blank" rel="noopener" style="text-decoration:none;">🔗</a>
                    <button class="ef-small-btn danger ef-fav-del" type="button">✕</button>
                </div>
            `;

            const toggleRowSelection = () => {
                if (favBatchSelected.has(item.src)) favBatchSelected.delete(item.src);
                else favBatchSelected.add(item.src);
                renderFavManagerList();
            };

            const jumpPlay = () => {
                if (favBatchMode) {
                    toggleRowSelection();
                    return;
                }
                const targetCat = modalFavCategory;
                const realIdx = Math.max(0, catFullList.findIndex((f) => f.src === item.src));
                closeFavManager();
                openFeedMode('favorites', realIdx, targetCat);
            };

            const chk = row.querySelector('.ef-fav-chk');
            if (chk) {
                chk.addEventListener('click', (e) => e.stopPropagation());
                chk.addEventListener('change', toggleRowSelection);
            }
            row.querySelector('.ef-fav-thumb').addEventListener('click', jumpPlay);
            row.querySelector('.ef-fav-title').addEventListener('click', jumpPlay);
            row.querySelector('.ef-fav-meta').addEventListener('click', jumpPlay);

            const catSelect = row.querySelector('.ef-fav-cat-select');
            catSelect.addEventListener('click', (e) => e.stopPropagation());
            catSelect.addEventListener('change', (e) => {
                e.stopPropagation();
                saveFavoriteWithCategory(item, e.target.value);
            });

            row.querySelector('.ef-fav-del').addEventListener('click', (e) => {
                e.stopPropagation();
                toggleFavorite(item);
            });
            listEl.appendChild(row);
        });
    }

    function openFavManager() {
        createFavManagerModal();
        const modal = document.getElementById('ef-fav-modal');
        const host = getFullscreenElement() || document.body;
        if (modal && host && modal.parentElement !== host) {
            host.appendChild(modal);
        }
        if (feedOpen && feedMode === 'favorites') {
            modalFavCategory = activeFavCategory;
        }
        renderFavManagerList();
        modal?.classList.add('open');
    }

    function closeFavManager() {
        favBatchMode = false;
        favBatchSelected.clear();
        document.getElementById('ef-fav-modal')?.classList.remove('open');
    }

    // ==================== 16. 顯示控制與浮動面板 ====================
    function applyElementVisibility(el) {
        const type = el.dataset.efType;
        let shouldHide = el.dataset.efBlocked === '1';

        if (!shouldHide && config.hideWatched && el.dataset.efWatched === '1') {
            shouldHide = true;
        }
        if (!shouldHide && config.aiOnlyMatched && aiMatchedAlbumKeys.size > 0 && el.dataset.efAiMatched !== '1') {
            shouldHide = true;
        }
        if (!shouldHide && config.onlyVertical) {
            if (type === 'horizontal' || type === 'pending') shouldHide = true;
            if (type === 'photo' && config.hidePhotos) shouldHide = true;
        }
        el.classList.toggle('ef-hidden', shouldHide);

        if (!config.onlyVertical) {
            const badge = el.querySelector('.ef-badge.ef-scanning');
            if (badge) badge.remove();
        }
    }

    function applyAllFilters() {
        document.querySelectorAll('[data-ef-processed]').forEach(applyElementVisibility);
        updateStats();
        updatePageDividers();
    }

    function updateStats(extraNote = '') {
        const statsEl = document.getElementById('ef-stats');
        const feedBtn = document.getElementById('ef-open-feed-btn');
        const favBtn = document.getElementById('ef-open-fav-btn');
        const histBtn = document.getElementById('ef-open-hist-btn');
        const followBtn = document.getElementById('ef-open-follow-btn');
        const blBtn = document.getElementById('ef-open-bl-btn');
        const hrBtn = document.getElementById('ef-open-hr-btn');

        const blTotal = blockedAuthors.length + blockedKeywords.length;
        if (feedBtn) feedBtn.textContent = `🎬 抖音滑動模式 (${feedVideos.length})`;
        if (favBtn) favBtn.textContent = `❤️ 收藏 (${favorites.length})`;
        if (histBtn) histBtn.textContent = `📜 觀看紀錄 (${watchHistory.length})`;
        if (followBtn) followBtn.textContent = `⭐ 追蹤 (${followedAuthors.length})`;
        if (blBtn) blBtn.textContent = `🚫 黑名單 (${blTotal})`;
        if (hrBtn) hrBtn.textContent = `管理 (${customHiddenSelectors.length})`;
        updateFeedCounter();

        if (!statsEl) return;
        const all = document.querySelectorAll('[data-ef-processed]');
        let hidden = 0;
        all.forEach((el) => {
            if (el.classList.contains('ef-hidden')) hidden++;
        });

        const scanningCount = activeScans + scanQueue.length;
        let text = `豎屏影片: ${feedVideos.length} 部 ｜ 已隱藏: ${hidden}`;
        if (!IS_ALBUM_PAGE) {
            text += `\n已載入頁數: 第 ${currentPageCount} 頁`;
            if (scanningCount > 0) text += ` ｜ 掃描中: ${scanningCount}`;
        }
        if (config.blockAds) {
            text += `\n已攔截廣告: ${adsBlockedCount}`;
        }
        if (extraNote) text += `\n狀態: ${extraNote}`;
        statsEl.textContent = text;
    }

    function createControlPanel() {
        if (document.getElementById('ef-panel') || !document.body) return;

        const panel = document.createElement('div');
        panel.id = 'ef-panel';
        if (config.panelCollapsed) panel.classList.add('collapsed');

        const blTotal = blockedAuthors.length + blockedKeywords.length;
        const activeTab = ['quick', 'filter', 'theme', 'manage'].includes(config.panelTab) ? config.panelTab : 'quick';
        panel.innerHTML = `
            <div id="ef-header" title="點擊展開或收合">
                <span>📱 豎屏工具 v${SCRIPT_VERSION}</span>
                <span id="ef-toggle-icon">${config.panelCollapsed ? '＋' : '－'}</span>
            </div>
            <div id="ef-body">
                <button id="ef-open-feed-btn" class="ef-panel-btn" type="button">🎬 抖音滑動模式 (0)</button>

                <div class="ef-panel-tabs">
                    <button class="ef-panel-tab ${activeTab === 'quick' ? 'active' : ''}" data-tab="quick" type="button">⚡ 常用</button>
                    <button class="ef-panel-tab ${activeTab === 'filter' ? 'active' : ''}" data-tab="filter" type="button">🔍 過濾</button>
                    <button class="ef-panel-tab ${activeTab === 'theme' ? 'active' : ''}" data-tab="theme" type="button">🎨 外觀</button>
                    <button class="ef-panel-tab ${activeTab === 'manage' ? 'active' : ''}" data-tab="manage" type="button">⚙️ 管理</button>
                </div>

                <!-- 分頁 1：常用功能 -->
                <div class="ef-panel-pane ${activeTab === 'quick' ? 'active' : ''}" data-pane="quick">
                    <div class="ef-btn-grid">
                        <button id="ef-open-fav-btn" class="ef-panel-btn ef-panel-subbtn" type="button">❤️ 收藏 (${favorites.length})</button>
                        <button id="ef-open-hist-btn" class="ef-panel-btn ef-panel-subbtn" type="button">📜 觀看紀錄 (${watchHistory.length})</button>
                    </div>
                    <div class="ef-btn-grid">
                        <button id="ef-open-follow-btn" class="ef-panel-btn ef-panel-subbtn" type="button">⭐ 追蹤 (${followedAuthors.length})</button>
                        <button id="ef-open-bl-btn" class="ef-panel-btn ef-panel-subbtn" type="button">🚫 黑名單 (${blTotal})</button>
                    </div>
                    ${!IS_ALBUM_PAGE ? `<button id="ef-open-ai-btn" class="ef-panel-btn ef-panel-subbtn" type="button">🤖 AI 畫面關鍵字偵測</button>` : ''}
                </div>

                <!-- 分頁 2：過濾與掃描 -->
                <div class="ef-panel-pane ${activeTab === 'filter' ? 'active' : ''}" data-pane="filter">
                    <label class="ef-row">
                        <span>去除網站廣告</span>
                        <input type="checkbox" id="ef-chk-adblock" ${config.blockAds ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>隱藏 Suggested users</span>
                        <input type="checkbox" id="ef-chk-suggested" ${config.hideSuggestedUsers ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>只看豎屏影片</span>
                        <input type="checkbox" id="ef-chk-vertical" ${config.onlyVertical ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>隱藏純圖片</span>
                        <input type="checkbox" id="ef-chk-photos" ${config.hidePhotos ? 'checked' : ''}>
                    </label>
                    ${!IS_ALBUM_PAGE ? `
                    <label class="ef-row">
                        <span>列表隱藏已看過</span>
                        <input type="checkbox" id="ef-chk-hide-watched" ${config.hideWatched ? 'checked' : ''}>
                    </label>` : ''}
                    <label class="ef-row">
                        <span>抖音略過已看過</span>
                        <input type="checkbox" id="ef-chk-feed-skip-watched" ${config.feedSkipWatched ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>最短片長篩選</span>
                        <select id="ef-sel-min-duration" class="ef-select">
                            <option value="0" ${config.minVideoDuration === 0 ? 'selected' : ''}>不限</option>
                            <option value="5" ${config.minVideoDuration === 5 ? 'selected' : ''}>≥ 5 秒</option>
                            <option value="10" ${config.minVideoDuration === 10 ? 'selected' : ''}>≥ 10 秒</option>
                            <option value="15" ${config.minVideoDuration === 15 ? 'selected' : ''}>≥ 15 秒</option>
                            <option value="20" ${config.minVideoDuration === 20 ? 'selected' : ''}>≥ 20 秒</option>
                            <option value="30" ${config.minVideoDuration === 30 ? 'selected' : ''}>≥ 30 秒</option>
                            <option value="60" ${config.minVideoDuration === 60 ? 'selected' : ''}>≥ 60 秒</option>
                        </select>
                    </label>
                    ${!IS_ALBUM_PAGE ? `
                    <label class="ef-row">
                        <span>滑至網站底接下頁</span>
                        <input type="checkbox" id="ef-chk-infinite" ${config.autoNextPage ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>重載自動續播上次影片</span>
                        <input type="checkbox" id="ef-chk-auto-resume" ${config.autoResumeOnLoad ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>顯示上方續播提示</span>
                        <input type="checkbox" id="ef-chk-resume-prompt" ${config.resumePromptEnabled ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>列表深度掃描</span>
                        <input type="checkbox" id="ef-chk-deep" ${config.deepScan ? 'checked' : ''}>
                    </label>` : ''}
                </div>

                <!-- 分頁 3：外觀與主題 -->
                <div class="ef-panel-pane ${activeTab === 'theme' ? 'active' : ''}" data-pane="theme">
                    <label class="ef-row">
                        <span>主題樣式</span>
                        <select id="ef-sel-theme-style" class="ef-select">
                            <option value="dark" ${config.themeStyle === 'dark' ? 'selected' : ''}>深邃暗黑</option>
                            <option value="glass" ${config.themeStyle === 'glass' ? 'selected' : ''}>毛玻璃透明</option>
                            <option value="oled" ${config.themeStyle === 'oled' ? 'selected' : ''}>極簡純黑</option>
                            <option value="midnight" ${config.themeStyle === 'midnight' ? 'selected' : ''}>午夜藍紫</option>
                        </select>
                    </label>
                    <div class="ef-size-control">
                        <div class="ef-size-head">
                            <span>主題強調色</span>
                        </div>
                        <div class="ef-color-swatches">
                            ${THEME_PRESET_COLORS.map((c) => `<button class="ef-color-dot ${String(config.themeColor).toLowerCase() === c.hex ? 'active' : ''}" data-color="${c.hex}" title="${c.name}" type="button" style="background:${c.hex};"></button>`).join('')}
                            <input id="ef-color-custom" type="color" value="${/^#[0-9a-f]{6}$/i.test(config.themeColor) ? config.themeColor : '#eb6395'}" title="自訂主題顏色">
                        </div>
                    </div>
                    ${!IS_ALBUM_PAGE ? `
                    <label class="ef-row">
                        <span>精簡封面與標題</span>
                        <input type="checkbox" id="ef-chk-clean-card" ${config.cleanCardUi ? 'checked' : ''}>
                    </label>
                    <label class="ef-row">
                        <span>封面比例</span>
                        <select id="ef-sel-cover-shape" class="ef-select">
                            <option value="portrait" ${config.coverShape === 'portrait' ? 'selected' : ''}>直式長方 (2:3)</option>
                            <option value="tall" ${config.coverShape === 'tall' ? 'selected' : ''}>滿屏直式 (9:16)</option>
                            <option value="landscape" ${config.coverShape === 'landscape' ? 'selected' : ''}>橫式長方 (16:9)</option>
                            <option value="original" ${config.coverShape === 'original' ? 'selected' : ''}>網站原樣</option>
                        </select>
                    </label>
                    <div class="ef-size-control">
                        <div class="ef-size-head">
                            <span>封面大小</span>
                            <div class="ef-size-head-right">
                                <span id="ef-size-label"></span>
                                <button id="ef-size-reset" class="ef-reset-mini" type="button">原樣</button>
                            </div>
                        </div>
                        <div class="ef-size-slider-row">
                            <span>小</span>
                            <input id="ef-rng-cover-size" type="range" min="18" max="50" step="1" value="${config.coverSize >= 18 && config.coverSize <= 50 ? config.coverSize : 50}">
                            <span>大</span>
                        </div>
                    </div>
                    <div class="ef-size-control">
                        <div class="ef-size-head">
                            <span>跑馬燈速度</span>
                            <div class="ef-size-head-right">
                                <span id="ef-marquee-speed-label">${(Math.max(0.4, Math.min(2.5, Number(config.marqueeSpeed) || 1.0))).toFixed(1)}x</span>
                                <button id="ef-marquee-speed-reset" class="ef-reset-mini" type="button" style="${Math.abs((Number(config.marqueeSpeed) || 1.0) - 1.0) > 0.01 ? '' : 'display:none;'}">預設</button>
                            </div>
                        </div>
                        <div class="ef-size-slider-row">
                            <span>慢</span>
                            <input id="ef-rng-marquee-speed" type="range" min="0.4" max="2.5" step="0.1" value="${(Math.max(0.4, Math.min(2.5, Number(config.marqueeSpeed) || 1.0))).toFixed(1)}">
                            <span>快</span>
                        </div>
                    </div>` : ''}
                </div>

                <!-- 分頁 4：進階與備份管理 -->
                <div class="ef-panel-pane ${activeTab === 'manage' ? 'active' : ''}" data-pane="manage">
                    <div class="ef-btn-split">
                        <button id="ef-start-picker-btn" class="ef-panel-btn ef-panel-subbtn" type="button">🎯 點選隱藏元件</button>
                        <button id="ef-open-hr-btn" class="ef-panel-btn ef-panel-subbtn" type="button">管理 (${customHiddenSelectors.length})</button>
                    </div>
                    <div class="ef-btn-grid">
                        <button id="ef-full-backup-btn" class="ef-panel-btn ef-panel-subbtn" type="button" title="打包備份所有開關、收藏、黑名單與隱藏規則">💾 完整備份</button>
                        <button id="ef-full-restore-btn" class="ef-panel-btn ef-panel-subbtn" type="button" title="匯入備份檔還原設定與資料（亦相容舊版收藏 JSON）">📥 還原備份</button>
                    </div>
                    <button id="ef-open-cloud-btn" class="ef-panel-btn ef-panel-subbtn" type="button" title="GitHub Gist / Google Drive 雲端同步與自動備份">☁️ 雲端同步 (GitHub / Google)</button>
                </div>

                <div id="ef-stats">初始化中...</div>
            </div>
        `;

        document.body.appendChild(panel);

        panel.querySelector('#ef-header').addEventListener('click', () => {
            config.panelCollapsed = !config.panelCollapsed;
            panel.classList.toggle('collapsed', config.panelCollapsed);
            panel.querySelector('#ef-toggle-icon').textContent = config.panelCollapsed ? '＋' : '－';
            saveConfig();
        });

        panel.querySelectorAll('.ef-panel-tab').forEach((tabBtn) => {
            tabBtn.addEventListener('click', () => {
                const target = tabBtn.dataset.tab || 'quick';
                config.panelTab = target;
                saveConfig();
                panel.querySelectorAll('.ef-panel-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
                panel.querySelectorAll('.ef-panel-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === target));
            });
        });

        panel.querySelector('#ef-sel-theme-style')?.addEventListener('change', (e) => {
            config.themeStyle = e.target.value;
            saveConfig();
            syncRootFeatureClasses();
            showToast('🎨 已切換主題樣式');
        });

        panel.querySelectorAll('.ef-color-dot[data-color]').forEach((dot) => {
            dot.addEventListener('click', () => {
                config.themeColor = dot.dataset.color;
                saveConfig();
                syncControlPanelInputs();
                showToast(`🎨 已切換主題色：${dot.title}`);
            });
        });

        panel.querySelector('#ef-color-custom')?.addEventListener('input', (e) => {
            config.themeColor = e.target.value;
            saveConfig();
            syncControlPanelInputs();
        });

        panel.querySelector('#ef-open-feed-btn').addEventListener('click', () => openFeedMode('explore'));

        panel.querySelector('#ef-open-fav-btn').addEventListener('click', openFavManager);
        panel.querySelector('#ef-open-hist-btn').addEventListener('click', openWatchHistoryModal);
        panel.querySelector('#ef-open-follow-btn').addEventListener('click', openFollowModal);
        panel.querySelector('#ef-open-ai-btn')?.addEventListener('click', openAiModal);
        panel.querySelector('#ef-open-bl-btn').addEventListener('click', openBlacklistModal);
        panel.querySelector('#ef-start-picker-btn').addEventListener('click', startElementPicker);
        panel.querySelector('#ef-open-hr-btn').addEventListener('click', openHiddenRulesModal);
        panel.querySelector('#ef-full-backup-btn').addEventListener('click', exportFullBackupJson);
        panel.querySelector('#ef-full-restore-btn').addEventListener('click', triggerJsonImportPicker);
        panel.querySelector('#ef-open-cloud-btn').addEventListener('click', openCloudSyncModal);

        panel.querySelector('#ef-chk-adblock').addEventListener('change', (e) => {
            config.blockAds = e.target.checked;
            saveConfig();
            cleanAds();
            updateStats();
            showToast(config.blockAds ? '🛡️ 已開啟去除網站廣告' : '已關閉去廣告');
        });

        panel.querySelector('#ef-chk-suggested').addEventListener('change', (e) => {
            config.hideSuggestedUsers = e.target.checked;
            saveConfig();
            processSuggestedUsers();
            showToast(config.hideSuggestedUsers ? '已隱藏 Suggested users' : '已顯示 Suggested users');
        });

        const cleanCardChk = panel.querySelector('#ef-chk-clean-card');
        if (cleanCardChk) {
            cleanCardChk.addEventListener('change', (e) => {
                config.cleanCardUi = e.target.checked;
                saveConfig();
                syncRootFeatureClasses();
                if (!config.cleanCardUi) requestAnimationFrame(refreshAllCardMarquees);
            });
        }

        panel.querySelector('#ef-chk-vertical').addEventListener('change', (e) => {
            config.onlyVertical = e.target.checked;
            saveConfig();
            applyAllFilters();
        });

        panel.querySelector('#ef-chk-photos').addEventListener('change', (e) => {
            config.hidePhotos = e.target.checked;
            saveConfig();
            applyAllFilters();
        });

        const coverSel = panel.querySelector('#ef-sel-cover-shape');
        if (coverSel) {
            coverSel.addEventListener('change', (e) => {
                config.coverShape = e.target.value;
                saveConfig();
                syncRootFeatureClasses();
            });
        }

        const sizeSlider = panel.querySelector('#ef-rng-cover-size');
        const sizeResetBtn = panel.querySelector('#ef-size-reset');
        const updateSizeLabel = () => {
            const lbl = document.getElementById('ef-size-label');
            if (!lbl) return;
            const m = getCoverLayoutMetrics(config.coverSize);
            lbl.textContent = m.active ? `${m.size}% · ${m.cols}欄` : '原樣';
            if (sizeResetBtn) sizeResetBtn.style.display = m.active ? 'inline-block' : 'none';
        };
        updateSizeLabel();

        if (sizeSlider) {
            sizeSlider.addEventListener('input', (e) => {
                config.coverSize = Number(e.target.value);
                saveConfig();
                syncRootFeatureClasses();
                updateSizeLabel();
                requestAnimationFrame(refreshAllCardMarquees);
            });
        }
        if (sizeResetBtn) {
            sizeResetBtn.addEventListener('click', () => {
                config.coverSize = 0;
                saveConfig();
                syncRootFeatureClasses();
                if (sizeSlider) sizeSlider.value = '50';
                updateSizeLabel();
                requestAnimationFrame(refreshAllCardMarquees);
            });
        }

        const mqSpeedSlider = panel.querySelector('#ef-rng-marquee-speed');
        const mqSpeedResetBtn = panel.querySelector('#ef-marquee-speed-reset');
        const updateMarqueeSpeedLabel = () => {
            const lbl = document.getElementById('ef-marquee-speed-label');
            const val = Math.max(0.4, Math.min(2.5, Number(config.marqueeSpeed) || 1.0));
            if (lbl) lbl.textContent = `${val.toFixed(1)}x`;
            if (mqSpeedResetBtn) mqSpeedResetBtn.style.display = Math.abs(val - 1.0) > 0.01 ? 'inline-block' : 'none';
        };
        updateMarqueeSpeedLabel();

        if (mqSpeedSlider) {
            mqSpeedSlider.addEventListener('input', (e) => {
                config.marqueeSpeed = Math.round(Number(e.target.value) * 10) / 10;
                saveConfig();
                updateMarqueeSpeedLabel();
                if (activePreviewCard) startTitleMarquee(activePreviewCard);
            });
        }
        if (mqSpeedResetBtn) {
            mqSpeedResetBtn.addEventListener('click', () => {
                config.marqueeSpeed = 1.0;
                saveConfig();
                if (mqSpeedSlider) mqSpeedSlider.value = '1.0';
                updateMarqueeSpeedLabel();
                if (activePreviewCard) startTitleMarquee(activePreviewCard);
            });
        }

        const infChk = panel.querySelector('#ef-chk-infinite');
        if (infChk) {
            infChk.addEventListener('change', (e) => {
                config.autoNextPage = e.target.checked;
                saveConfig();
            });
        }
        const autoResChk = panel.querySelector('#ef-chk-auto-resume');
        if (autoResChk) {
            autoResChk.addEventListener('change', (e) => {
                config.autoResumeOnLoad = e.target.checked;
                saveConfig();
                showToast(config.autoResumeOnLoad ? '已開啟：重載自動續播上次影片' : '已關閉：重載自動續播');
            });
        }
        const resumePromptChk = panel.querySelector('#ef-chk-resume-prompt');
        if (resumePromptChk) {
            resumePromptChk.addEventListener('change', (e) => {
                config.resumePromptEnabled = e.target.checked;
                saveConfig();
                if (!e.target.checked) {
                    document.getElementById('ef-resume-bar')?.remove();
                } else {
                    initResumeBreakpoint();
                }
                showToast(config.resumePromptEnabled ? '已開啟：上方續播提示列' : '已關閉：上方續播提示列');
            });
        }

        const deepChk = panel.querySelector('#ef-chk-deep');
        if (deepChk) {
            deepChk.addEventListener('change', (e) => {
                config.deepScan = e.target.checked;
                saveConfig();
                if (config.deepScan) {
                    document.querySelectorAll('.album[data-ef-type="horizontal"], div[id^="album-"][data-ef-type="horizontal"]').forEach((c) => {
                        delete c.dataset.efProcessed;
                    });
                    processListingPage();
                    runScanQueue();
                }
            });
        }

        const hideWatchedChk = panel.querySelector('#ef-chk-hide-watched');
        if (hideWatchedChk) {
            hideWatchedChk.addEventListener('change', (e) => {
                config.hideWatched = e.target.checked;
                saveConfig();
                applyAllFilters();
                showToast(config.hideWatched ? '✓ 列表已隱藏看過的相簿' : '已恢復顯示看過的相簿');
            });
        }

        const feedSkipWatchedChk = panel.querySelector('#ef-chk-feed-skip-watched');
        if (feedSkipWatchedChk) {
            feedSkipWatchedChk.addEventListener('change', (e) => {
                config.feedSkipWatched = e.target.checked;
                saveConfig();
                syncControlPanelInputs();
                syncBlocklistEffects();
                showToast(config.feedSkipWatched ? '🆕 抖音模式：已略過已看過的影片' : '✓ 抖音模式：顯示全部影片');
            });
        }

        const minDurSel = panel.querySelector('#ef-sel-min-duration');
        if (minDurSel) {
            minDurSel.addEventListener('change', (e) => {
                config.minVideoDuration = Number(e.target.value) || 0;
                saveConfig();
                syncControlPanelInputs();
                syncBlocklistEffects();
                showToast(config.minVideoDuration > 0 ? `⏱️ 已設定排除小於 ${config.minVideoDuration} 秒的短片` : '⏱️ 已取消最短片長限制');
            });
        }

        updateStats();
    }

    function checkAndShowUpdateNotice() {
        if (!document.body) return;
        const lastSeen = String(GM_getValue(LAST_SEEN_VERSION_KEY, '') || '');
        if (lastSeen === SCRIPT_VERSION) return;
        GM_setValue(LAST_SEEN_VERSION_KEY, SCRIPT_VERSION);

        if (document.getElementById('ef-changelog-toast')) return;
        const card = document.createElement('div');
        card.id = 'ef-changelog-toast';
        card.innerHTML = `
            <div class="ef-cl-head">
                <span>🎉 已更新至 v${escapeHtml(SCRIPT_VERSION)}</span>
                <button id="ef-cl-toast-close" class="ef-small-btn" type="button" style="padding:2px 8px;">知道了</button>
            </div>
            <ul>${CHANGELOG_SUMMARY.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
        `;
        document.body.appendChild(card);

        const dismiss = () => card.remove();
        card.querySelector('#ef-cl-toast-close').addEventListener('click', dismiss);
        setTimeout(dismiss, 14000);
    }

    // ==================== 17. 啟動入口 ====================
    function init() {
        applyCustomHiddenStyles();
        bypassAgeGate();
        processSuggestedUsers();
        cleanAds();
        createControlPanel();
        createFeedOverlay();
        createFavManagerModal();
        createBlacklistModal();
        createHiddenRulesModal();
        createCloudSyncModal();

        const runProcessor = () => {
            processSuggestedUsers();
            cleanAds();
            if (IS_ALBUM_PAGE) {
                processAlbumPage();
            } else {
                processListingPage();
                tryConsumePendingResumeAction();
            }
            updateStats();
        };

        runProcessor();
        setupInfiniteScroll();
        initResumeBreakpoint();
        initCardPreview();
        if (IS_ALBUM_PAGE) {
            markAsWatched(window.location.href, '');
        }
        checkAndShowUpdateNotice();
        setTimeout(autoCheckCloudUpdatesOnLoad, 2400);

        [600, 1600, 3200].forEach((ms) => setTimeout(() => {
            processSuggestedUsers();
            cleanAds();
            updateStats();
        }, ms));

        let debounceTimer = null;
        const contentObserver = new MutationObserver(() => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(runProcessor, 250);
        });
        contentObserver.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();