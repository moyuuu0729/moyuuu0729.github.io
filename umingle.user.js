// ==UserScript==
// @name         Umingle 鏡頭助手：保留真實鏡頭 / 跳過人臉偵測 / 防封鎖保護
// @namespace    https://umingle.com/
// @version      1.4.2
// @description  針對 umingle.com/video/ 打造：動態解析度對齊全通道過人臉偵測（含 MediaStreamTrackProcessor / WebGL / Canvas / VideoFrame）、配對自動過檢切回真鏡、精簡四分頁面板、一鍵快捷跳過與前後鏡頭切換。
// @match        *://umingle.com/*
// @match        *://*.umingle.com/*
// @grant        none
// @run-at       document-start
// @updateURL    https://moyuuu0729.github.io/umingle.user.js
// @downloadURL  https://moyuuu0729.github.io/umingle.user.js
// ==/UserScript==

(function () {
    'use strict';

    const IS_TOP = window.top === window.self;
    const MSG_TAG = 'umg_sync_v1';
    const CFG_KEY = 'umg_face_bypass_cfg_v1';
    const IMG_STORAGE_KEY = 'umg_face_bypass_img_v1';

    const DEFAULT_CFG = {
        enabled: true,
        mode: 'real', // 'real' | 'blur' | 'image' | 'video'
        facingMode: 'user', // 'user' | 'environment'
        preferredDeviceId: '',
        activeTab: 'skip', // 'skip' | 'filter' | 'cam' | 'shield'
        targetGender: 'all', // 'all' | 'female' | 'male'
        aiGenderDetect: true,
        autoSkipGender: false,
        geoLookupEnabled: true,
        targetLanguages: [],
        targetCountries: [],
        targetCities: [],
        autoSkipGeoLang: false,
        skipIfRelayUnknown: false,
        showPartnerBadge: true,
        showQuickSkipBtn: true,
        singleEscSkip: true,
        skipTapCount: 2,
        autoNextOnDisconnect: false,
        customSkipTarget: null,
        spoofFaceCheck: true,
        autoFaceDuringMatch: false, // 配對等待時送人像過檢，連上對方後自動切回真實鏡頭
        antiFingerprint: true,
        fpSeed: 0,
        antiFreezeMotion: true,
        blurPx: 18,
        hideWarningModal: true,
        mirrorOutput: false,
        panelCollapsed: false
    };

    const FACE_WARN_RE = /(?:keep your face|face not detected|show your face|face in view|camera covered|no face|point.*camera.*face|detect.*face|臉部|人臉|人脸|露出臉|對準鏡頭|对准镜头|偵測不到|检测不到)/i;
    const BAN_ALERT_RE = /(?:you have been banned|account is banned|permanently banned|shadowban|violating our rules|已被封鎖|已被封禁|遭到封鎖|封禁中|違反規定)/i;

    const EXCLUDE_BTN_RE = /(?:report|flag|mute|unmute|mic|audio|camera|video|gender|country|filter|setting|menu|login|sign|send|submit|share|premium|upgrade|plus|pro|檢舉|举报|靜音|静音|麥克風|設定|设置|傳送|发送|登入|登录)/i;
    const CONFIRM_BTN_RE = /\b(?:really|confirm|sure|yes)\b|確定|确定|確認|确认|再按一次/i;
    const START_BTN_RE = /\b(?:new\s*chat|new|start|begin|find|resume|reconnect)\b|開始|开始|重新開始|重新开始|新對話|繼續|继续/i;
    const STOP_BTN_RE = /\b(?:stop|skip|next|disconnect|end|leave)\b|停止|跳過|跳过|下一個|下一个|換下一個|换下一个|斷開|断开/i;
    const WAITING_BTN_RE = /(?:searching|looking|connecting|waiting|matching|loading|配對中|匹配中|尋找中|寻找中|連線中|连接中)/i;

    const COUNTRY_NAME_ZH = {
        TW: '台灣', HK: '香港', MO: '澳門', CN: '中國', JP: '日本', KR: '韓國',
        US: '美國', CA: '加拿大', GB: '英國', AU: '澳洲', NZ: '紐西蘭', SG: '新加坡',
        MY: '馬來西亞', VN: '越南', TH: '泰國', ID: '印尼', PH: '菲律賓', IN: '印度',
        DE: '德國', FR: '法國', ES: '西班牙', IT: '義大利', NL: '荷蘭', SE: '瑞典',
        RU: '俄羅斯', UA: '烏克蘭', BR: '巴西', MX: '墨西哥', AR: '阿根廷', TR: '土耳其',
        PL: '波蘭', CH: '瑞士', BE: '比利時', AT: '奧地利', IE: '愛爾蘭', PT: '葡萄牙'
    };

    const COUNTRY_FLAGS = {
        TW: '🇹🇼', HK: '🇭🇰', MO: '🇲🇴', CN: '🇨🇳', JP: '🇯🇵', KR: '🇰🇷',
        US: '🇺🇸', CA: '🇨🇦', GB: '🇬🇧', AU: '🇦🇺', NZ: '🇳🇿', SG: '🇸🇬',
        MY: '🇲🇾', VN: '🇻🇳', TH: '🇹🇭', ID: '🇮🇩', PH: '🇵🇭', IN: '🇮🇳',
        DE: '🇩🇪', FR: '🇫🇷', ES: '🇪🇸', IT: '🇮🇹', NL: '🇳🇱', RU: '🇷🇺',
        BR: '🇧🇷', MX: '🇲🇽', TR: '🇹🇷'
    };

    const LANG_LABELS = { zh: '中文', en: '英文', ja: '日文', ko: '韓文', sea: '東南亞', eu: '歐語' };

    const COUNTRY_TO_LANGS = {
        TW: ['zh'], HK: ['zh', 'en'], MO: ['zh'], CN: ['zh'], SG: ['zh', 'en', 'sea'],
        JP: ['ja'], KR: ['ko'],
        US: ['en'], GB: ['en'], CA: ['en', 'eu'], AU: ['en'], NZ: ['en'], IE: ['en'], ZA: ['en'],
        PH: ['en', 'sea'], MY: ['zh', 'sea', 'en'], VN: ['sea'], TH: ['sea'], ID: ['sea'],
        DE: ['eu'], FR: ['eu'], ES: ['eu'], IT: ['eu'], NL: ['eu'], PT: ['eu'], SE: ['eu'],
        PL: ['eu'], CH: ['eu'], BE: ['eu'], AT: ['eu'], RU: ['eu'], UA: ['eu'], BR: ['eu'], MX: ['eu'], AR: ['eu']
    };

    const CITY_ALIASES = [
        ['台北', '臺北', 'taipei'], ['新北', '板橋', '三重', '中和', '永和', '新莊', 'new taipei', 'banqiao'],
        ['桃園', '中壢', 'taoyuan', 'zhongli'], ['台中', '臺中', 'taichung'],
        ['台南', '臺南', 'tainan'], ['高雄', 'kaohsiung'], ['基隆', 'keelung'],
        ['新竹', 'hsinchu'], ['苗栗', 'miaoli'], ['彰化', 'changhua'],
        ['南投', 'nantou'], ['雲林', 'yunlin'], ['嘉義', 'chiayi'],
        ['屏東', 'pingtung'], ['宜蘭', 'yilan'], ['花蓮', 'hualien'], ['台東', '臺東', 'taitung'],
        ['香港', '九龍', 'hong kong', 'kowloon'], ['澳門', 'macau', 'macao'],
        ['東京', 'tokyo'], ['大阪', 'osaka'], ['京都', 'kyoto'], ['橫濱', 'yokohama'],
        ['名古屋', 'nagoya'], ['福岡', 'fukuoka'], ['札幌', 'sapporo'],
        ['首爾', 'seoul'], ['釜山', 'busan'], ['仁川', 'incheon'],
        ['北京', 'beijing'], ['上海', 'shanghai'], ['廣州', 'guangzhou'], ['深圳', 'shenzhen'],
        ['新加坡', 'singapore'], ['吉隆坡', 'kuala lumpur'], ['曼谷', 'bangkok'],
        ['紐約', 'new york'], ['洛杉磯', 'los angeles'], ['舊金山', 'san francisco'],
        ['多倫多', 'toronto'], ['溫哥華', 'vancouver'], ['倫敦', 'london'], ['雪梨', 'sydney']
    ];

    const GPU_PROFILES = [
        ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (Apple)', 'ANGLE (Apple, Apple M1, OpenGL 4.1)'],
        ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)']
    ];

    const FACEAPI_SOURCES = [
        {
            script: 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/dist/face-api.min.js',
            model: 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/model'
        },
        {
            script: 'https://unpkg.com/@vladmandic/face-api@1.7.14/dist/face-api.min.js',
            model: 'https://unpkg.com/@vladmandic/face-api@1.7.14/model'
        }
    ];

    let cfg = loadCfg();
    if (!cfg.fpSeed) {
        cfg.fpSeed = Math.floor(Math.random() * 899999) + 100000;
        saveCfg();
    }
    let savedImageDataUrl = loadSavedImage();

    let origGetUserMedia = null;
    let origEnumerateDevices = null;
    let origDrawImage = null;
    let origCreateImageBitmap = null;
    let OrigVideoFrameCtor = typeof window.VideoFrame === 'function' ? window.VideoFrame : null;

    // 本機與遠端視訊軌道雙向追蹤，確保精準識別
    const localVideoTrackIds = new Set();
    const remoteVideoTrackIds = new Set();
    const localRealTracks = new Set();
    const activePeers = new Set();
    let currentRealStream = null;
    let activeCameraLabel = '';
    let isSwitchingCamera = false;
    let autoFaceSwitched = false;
    let autoRestoreRealTimer = null;

    const ipGeoCache = new Map();
    let activeSessionToken = 0;

    let aiLoadState = 'idle';
    let aiLoadPromise = null;
    let aiDetectBusy = false;
    let aiGenderVotes = [];
    let aiCanvas = null;
    let aiCtx = null;
    let lastAutoSkipTs = 0;

    let partnerState = createEmptyPartnerState();
    let lastRemoteStreamKey = '';
    let hadActiveRemoteSession = false;

    let skipInProgress = false;
    let isDispatchingSyntheticEsc = false;
    let learningSkipMode = false;
    let wasPanelCollapsedBeforeBind = false;

    let faceImgEl = null;
    let faceImgReady = false;
    let customVideoEl = null;
    let customVideoReady = false;
    let customVideoObjectUrl = '';

    let spoofCanvas = null;
    let spoofCtx = null;
    let lastSpoofDrawTs = 0;
    let spoofHitCount = 0;
    let lastHitUiTs = 0;

    const VCAM_W = 640;
    const VCAM_H = 480;
    let vcamCanvas = null;
    let vcamCtx = null;
    let vcamStream = null;
    let vcamSourceVideo = null;
    let vcamIntervalId = null;

    let lastBanAlertTs = 0;
    let toastTimer = null;

    function createEmptyPartnerState() {
        return {
            connected: false,
            gender: 'unknown',
            prob: 0,
            confirmed: false,
            countryCode: '',
            countryName: '',
            countryNameEn: '',
            region: '',
            city: '',
            cityZh: '',
            langs: [],
            chatLang: '',
            ip: '',
            isRelay: false,
            geoStatus: 'idle',
            source: '',
            aiStatus: aiLoadState || 'idle',
            updatedAt: 0
        };
    }

    function loadCfg() {
        try {
            const raw = localStorage.getItem(CFG_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            return Object.assign({}, DEFAULT_CFG, parsed, {
                activeTab: ['skip', 'filter', 'cam', 'shield'].includes(parsed.activeTab) ? parsed.activeTab : 'skip',
                skipTapCount: parsed.skipTapCount === 3 ? 3 : 2,
                targetLanguages: Array.isArray(parsed.targetLanguages) ? parsed.targetLanguages : [],
                targetCountries: Array.isArray(parsed.targetCountries) ? parsed.targetCountries : [],
                targetCities: Array.isArray(parsed.targetCities) ? parsed.targetCities : []
            });
        } catch {
            return Object.assign({}, DEFAULT_CFG);
        }
    }

    function saveCfg() {
        try {
            localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
        } catch {}
    }

    function loadSavedImage() {
        try {
            return localStorage.getItem(IMG_STORAGE_KEY) || '';
        } catch {
            return '';
        }
    }

    function saveImageDataUrl(dataUrl) {
        savedImageDataUrl = dataUrl || '';
        try {
            if (savedImageDataUrl) localStorage.setItem(IMG_STORAGE_KEY, savedImageDataUrl);
            else localStorage.removeItem(IMG_STORAGE_KEY);
        } catch {
            if (IS_TOP) showToast('⚠️ 圖片偏大無法寫入持久快取，本次瀏覽仍可正常運作');
        }
    }

    function loadFaceImageFromDataUrl(dataUrl) {
        if (!dataUrl) {
            faceImgEl = null;
            faceImgReady = false;
            if (IS_TOP) updatePanelStatus();
            return;
        }
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            faceImgEl = img;
            faceImgReady = true;
            lastSpoofDrawTs = 0; // 立即刷新過檢畫布
            if (IS_TOP) updatePanelStatus();
        };
        img.onerror = () => {
            faceImgReady = false;
            if (IS_TOP) updatePanelStatus();
        };
        img.src = dataUrl;
    }

    if (savedImageDataUrl) {
        loadFaceImageFromDataUrl(savedImageDataUrl);
    }

    function sleep(ms) {
        return new Promise((r) => setTimeout(r, ms));
    }

    // ==================== 1. 主視窗 <-> iframe 同步橋接 ====================
    function broadcastToIframes(payload) {
        if (!IS_TOP) return;
        const msg = Object.assign({ __umg: MSG_TAG }, payload);
        document.querySelectorAll('iframe').forEach((fr) => {
            try { fr.contentWindow?.postMessage(msg, '*'); } catch {}
        });
    }

    function notifyTop(payload) {
        if (IS_TOP) return;
        try { window.top?.postMessage(Object.assign({ __umg: MSG_TAG }, payload), '*'); } catch {}
    }

    function setupFrameBridge() {
        window.addEventListener('message', (e) => {
            const data = e.data;
            if (!data || data.__umg !== MSG_TAG) return;

            if (IS_TOP) {
                if (data.type === 'CHILD_READY') {
                    try {
                        e.source?.postMessage({ __umg: MSG_TAG, type: 'SYNC_ALL', cfg, imageDataUrl: savedImageDataUrl }, '*');
                    } catch {}
                } else if (data.type === 'SPOOF_HIT') {
                    incrementHitCounterUI();
                } else if (data.type === 'BAN_DETECTED') {
                    handleBanNoticeFromAnyFrame();
                } else if (data.type === 'PARTNER_UPDATE' && data.partner) {
                    applyPartnerState(data.partner, false);
                } else if (data.type === 'AI_STATUS' && data.status) {
                    aiLoadState = data.status;
                    partnerState.aiStatus = data.status;
                    updatePartnerBadgeUI();
                } else if (data.type === 'BIND_SKIP_DONE' && data.target) {
                    cfg.customSkipTarget = data.target;
                    saveCfg();
                    finishBindModeUI(`✅ 已綁定跳過鈕「${data.target.sampleText || '指定位置'}」`);
                    broadcastToIframes({ type: 'SYNC_CFG', cfg });
                } else if (data.type === 'CAMERA_SWITCHED') {
                    if (typeof data.facingMode === 'string') cfg.facingMode = data.facingMode;
                    if (typeof data.deviceId === 'string') cfg.preferredDeviceId = data.deviceId;
                    if (typeof data.label === 'string') activeCameraLabel = data.label;
                    saveCfg();
                    syncPanelUI();
                    if (data.toastMsg) showToast(data.toastMsg);
                }
                return;
            }

            if (data.type === 'SYNC_ALL' || data.type === 'SYNC_CFG') {
                const prevMode = cfg.mode;
                const prevFacing = cfg.facingMode;
                const prevDev = cfg.preferredDeviceId;
                if (data.cfg && typeof data.cfg === 'object') {
                    cfg = Object.assign({}, cfg, data.cfg);
                    saveCfg();
                }
                if (typeof data.imageDataUrl === 'string' && data.imageDataUrl !== savedImageDataUrl) {
                    savedImageDataUrl = data.imageDataUrl;
                    loadFaceImageFromDataUrl(savedImageDataUrl);
                }
                if (data.forceSwitch || prevMode !== cfg.mode || prevFacing !== cfg.facingMode || prevDev !== cfg.preferredDeviceId) {
                    applyLiveTrackSwitch(Boolean(data.reopenCam), Boolean(data.cycleNextCam));
                }
                if (!cfg.hideWarningModal) restoreHiddenWarnings();
            } else if (data.type === 'SYNC_VIDEO_BLOB' && data.blob) {
                applyVideoBlobLocally(data.blob);
            } else if (data.type === 'DO_QUICK_SKIP') {
                performOneTapSkip(false);
            } else if (data.type === 'START_BIND_SKIP') {
                attachBindCaptureListeners();
            } else if (data.type === 'STOP_BIND_SKIP') {
                detachBindCaptureListeners();
            } else if (data.type === 'CLEAR_LOCAL') {
                wipeOriginStorage();
            }
        });

        if (!IS_TOP) {
            notifyTop({ type: 'CHILD_READY' });
            window.addEventListener('DOMContentLoaded', () => notifyTop({ type: 'CHILD_READY' }), { once: true });
        }
    }

    // ==================== 2. 🌍 WebRTC IP 反查國家／城市與語系篩選 ====================
    function isPublicIp(ip) {
        const s = String(ip || '').trim();
        if (!s || s.endsWith('.local')) return false;
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
            const p = s.split('.').map(Number);
            if (p.some((n) => n < 0 || n > 255)) return false;
            if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false;
            if (p[0] === 169 && p[1] === 254) return false;
            if (p[0] === 192 && p[1] === 168) return false;
            if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
            if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
            if (p[0] >= 224) return false;
            return true;
        }
        if (s.includes(':')) {
            const lower = s.toLowerCase();
            if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return false;
            return true;
        }
        return false;
    }

    function extractCandidatesFromText(text) {
        const out = [];
        const re = /candidate:\S+\s+\d+\s+\S+\s+\d+\s+([0-9a-fA-F:.]+)\s+\d+\s+typ\s+(host|srflx|prflx|relay)/gi;
        let m;
        while ((m = re.exec(String(text || ''))) !== null) {
            out.push({ ip: m[1], type: m[2].toLowerCase() });
        }
        return out;
    }

    function translateCityDisplay(city, region) {
        const raw = `${city || ''}`.trim();
        const rawLow = raw.toLowerCase();
        if (rawLow) {
            for (const group of CITY_ALIASES) {
                if (group.some((alias) => rawLow.includes(alias.toLowerCase()))) return group[0];
            }
        }
        return raw || (region || '');
    }

    function inferLangsFromCountry(countryCode) {
        const cc = String(countryCode || '').toUpperCase();
        return COUNTRY_TO_LANGS[cc] ? COUNTRY_TO_LANGS[cc].slice() : [];
    }

    function detectLanguageFromText(text) {
        const s = String(text || '').trim();
        if (!s || s.length < 2) return '';
        if (/[\u3040-\u30ff]/.test(s)) return 'ja';
        if (/[\uac00-\ud7af\u1100-\u11ff]/.test(s)) return 'ko';
        if (/[\u4e00-\u9fff\u3100-\u312f]/.test(s)) return 'zh';
        if (/[\u0e00-\u0e7f]/.test(s) || /[ăâđêôơư]/i.test(s)) return 'sea';
        if (/[а-яёіїєґäöüßéèêëàâçñáíóú]/i.test(s)) return 'eu';
        if (/[a-z]{3,}/i.test(s)) return 'en';
        return '';
    }

    async function lookupIpGeo(ip) {
        if (!ip) return null;
        if (ipGeoCache.has(ip)) return ipGeoCache.get(ip);

        const providers = [
            async () => {
                const res = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, { cache: 'force-cache' });
                if (!res.ok) return null;
                const d = await res.json();
                if (!d || d.success === false || !d.country_code) return null;
                return { countryCode: String(d.country_code).toUpperCase(), countryName: d.country || '', region: d.region || '', city: d.city || '' };
            },
            async () => {
                const res = await fetch(`https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`, { cache: 'force-cache' });
                if (!res.ok) return null;
                const d = await res.json();
                if (!d || !d.country_code) return null;
                return { countryCode: String(d.country_code).toUpperCase(), countryName: d.country || '', region: d.region || '', city: d.city || '' };
            },
            async () => {
                const res = await fetch(`https://freeipapi.com/api/json/${encodeURIComponent(ip)}`, { cache: 'force-cache' });
                if (!res.ok) return null;
                const d = await res.json();
                if (!d || !d.countryCode) return null;
                return { countryCode: String(d.countryCode).toUpperCase(), countryName: d.countryName || '', region: d.regionName || '', city: d.cityName || '' };
            }
        ];

        for (const fn of providers) {
            try {
                const info = await fn();
                if (info && info.countryCode) {
                    const normalized = {
                        countryCode: info.countryCode,
                        countryName: COUNTRY_NAME_ZH[info.countryCode] || info.countryName || info.countryCode,
                        countryNameEn: info.countryName || '',
                        region: info.region || '',
                        city: info.city || '',
                        cityZh: translateCityDisplay(info.city, info.region),
                        langs: inferLangsFromCountry(info.countryCode)
                    };
                    ipGeoCache.set(ip, normalized);
                    return normalized;
                }
            } catch {}
        }
        return null;
    }

    function handleRemoteIceCandidates(pc, candidateList) {
        if (!cfg.geoLookupEnabled || !Array.isArray(candidateList) || candidateList.length === 0) return;

        const srflx = candidateList.find((c) => (c.type === 'srflx' || c.type === 'prflx') && isPublicIp(c.ip));
        const pubHost = candidateList.find((c) => c.type === 'host' && isPublicIp(c.ip));
        const relay = candidateList.find((c) => c.type === 'relay' && isPublicIp(c.ip));

        const chosen = srflx || pubHost;
        if (!chosen) {
            if (relay && !pc.__umgResolvedIp && !pc.__umgRelayMarked) {
                pc.__umgRelayMarked = true;
                applyPartnerState({ connected: true, isRelay: true, geoStatus: 'relay', updatedAt: Date.now() }, true);
            }
            return;
        }

        if (pc.__umgResolvedIp === chosen.ip) return;
        pc.__umgResolvedIp = chosen.ip;
        const tokenAtStart = pc.__umgSessionToken || activeSessionToken;

        applyPartnerState({ connected: true, ip: chosen.ip, isRelay: false, geoStatus: 'loading', updatedAt: Date.now() }, true);

        lookupIpGeo(chosen.ip).then((geo) => {
            if (pc.connectionState === 'closed' || (pc.__umgSessionToken && pc.__umgSessionToken !== tokenAtStart)) return;
            if (!geo) {
                applyPartnerState({ geoStatus: 'error', updatedAt: Date.now() }, true);
                return;
            }
            applyPartnerState({
                connected: true,
                ip: chosen.ip,
                isRelay: false,
                countryCode: geo.countryCode,
                countryName: geo.countryName,
                countryNameEn: geo.countryNameEn,
                region: geo.region,
                city: geo.city,
                cityZh: geo.cityZh,
                langs: geo.langs,
                geoStatus: 'ready',
                updatedAt: Date.now()
            }, true);
        }).catch(() => {});
    }

    function hasActiveGeoOrLangFilters() {
        return cfg.targetLanguages.length > 0 || cfg.targetCountries.length > 0 || cfg.targetCities.length > 0;
    }

    function cityMatchesUserTarget(partner, targetList) {
        if (!targetList || targetList.length === 0) return true;
        const haystack = [partner.city, partner.cityZh, partner.region, partner.countryName, partner.countryNameEn]
            .filter(Boolean).join(' ').toLowerCase();
        if (!haystack) return false;

        return targetList.some((rawKw) => {
            const kw = String(rawKw || '').trim().toLowerCase();
            if (!kw) return false;
            if (haystack.includes(kw)) return true;
            for (const group of CITY_ALIASES) {
                if (group.some((a) => a.toLowerCase() === kw || kw.includes(a.toLowerCase()))) {
                    if (group.some((a) => haystack.includes(a.toLowerCase()))) return true;
                }
            }
            return false;
        });
    }

    function countryMatchesUserTarget(partner, targetList) {
        if (!targetList || targetList.length === 0) return true;
        const cc = (partner.countryCode || '').toUpperCase();
        const zh = (partner.countryName || '').toLowerCase();
        const en = (partner.countryNameEn || '').toLowerCase();

        return targetList.some((raw) => {
            const t = String(raw || '').trim();
            if (!t) return false;
            if (t.toUpperCase() === cc) return true;
            if (zh && zh.includes(t.toLowerCase())) return true;
            if (en && en.includes(t.toLowerCase())) return true;
            const mappedZh = COUNTRY_NAME_ZH[cc];
            if (mappedZh && mappedZh.includes(t)) return true;
            return false;
        });
    }

    function languageMatchesUserTarget(partner, targetList) {
        if (!targetList || targetList.length === 0) return true;
        const detected = new Set(Array.isArray(partner.langs) ? partner.langs : []);
        if (partner.chatLang) detected.add(partner.chatLang);
        if (detected.size === 0) return true;
        return targetList.some((l) => detected.has(l));
    }

    function evaluateAutoSkipConditions() {
        if (!partnerState.connected) return;
        const now = Date.now();
        if (now - lastAutoSkipTs < 2000) return;

        if (
            cfg.targetGender !== 'all' &&
            cfg.autoSkipGender &&
            partnerState.confirmed &&
            partnerState.gender !== 'unknown' &&
            partnerState.gender !== cfg.targetGender
        ) {
            lastAutoSkipTs = now;
            const gLabel = partnerState.gender === 'female' ? '女性' : '男性';
            const pStr = partnerState.prob > 0 ? ` ${partnerState.prob}%` : '';
            if (IS_TOP) showToast(`⏭ AI 辨識為${gLabel}${pStr}，自動一鍵跳過...`, 1800);
            setTimeout(() => performOneTapSkip(false), 300);
            return;
        }

        if (cfg.autoSkipGeoLang && hasActiveGeoOrLangFilters()) {
            if (partnerState.geoStatus === 'relay' && cfg.skipIfRelayUnknown) {
                lastAutoSkipTs = now;
                if (IS_TOP) showToast('⏭ 對方使用中轉節點，自動跳過...', 1800);
                setTimeout(() => performOneTapSkip(false), 350);
                return;
            }

            if (partnerState.geoStatus === 'ready' && partnerState.countryCode) {
                const countryOk = countryMatchesUserTarget(partnerState, cfg.targetCountries);
                const cityOk = cityMatchesUserTarget(partnerState, cfg.targetCities);
                const langOk = languageMatchesUserTarget(partnerState, cfg.targetLanguages);

                if (!countryOk || !cityOk || !langOk) {
                    lastAutoSkipTs = now;
                    const flag = COUNTRY_FLAGS[partnerState.countryCode] || '🌍';
                    const loc = `${flag} ${partnerState.countryName}${partnerState.cityZh ? ' ' + partnerState.cityZh : ''}`;
                    const reason = !countryOk ? '國家不符' : (!cityOk ? '城市不符' : '語言不符');
                    if (IS_TOP) showToast(`⏭ 對方位於 ${loc}（${reason}），自動跳過...`, 2000);
                    setTimeout(() => performOneTapSkip(false), 320);
                }
            }
        }
    }

    // ==================== 3. ⚡ 一鍵跳過引擎 ====================
    function isOwnUiElement(el) {
        return Boolean(el && el.closest('#umg-panel, #umg-partner-badge, #umg-quick-skip-btn, #umg-learn-banner, #umg-toast, .umg-click-ring'));
    }

    function isClickableVisible(el) {
        if (!el || isOwnUiElement(el)) return false;
        if (el.disabled || el.getAttribute('disabled') !== null || el.getAttribute('aria-disabled') === 'true') return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 14 || rect.height < 14) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.1 && cs.pointerEvents !== 'none';
    }

    function getCleanBtnText(el) {
        if (!el) return '';
        const raw = (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '')
            .replace(/\s+/g, ' ')
            .trim();
        return raw.replace(/[\(\[\s]*(?:esc|escape)[\)\]\s]*/gi, ' ').replace(/\s+/g, ' ').trim();
    }

    function buildStableDomPath(el) {
        if (!el || el === document.body || el === document.documentElement) return '';
        const parts = [];
        let cur = el;
        for (let depth = 0; depth < 12 && cur && cur !== document.body && cur !== document.documentElement; depth++) {
            const tag = cur.tagName.toLowerCase();
            if (cur.id && !/^\d/.test(cur.id)) {
                parts.unshift(`#${CSS.escape(cur.id)}`);
                break;
            }
            const parent = cur.parentElement;
            if (!parent) {
                parts.unshift(tag);
                break;
            }
            const sameTagSiblings = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
            const idx = sameTagSiblings.indexOf(cur) + 1;
            parts.unshift(sameTagSiblings.length > 1 ? `${tag}:nth-of-type(${idx})` : tag);
            cur = parent;
        }
        return parts.join(' > ');
    }

    function getElementAtRatio(rx, ry) {
        if (typeof rx !== 'number' || typeof ry !== 'number') return null;
        const x = Math.round(rx * window.innerWidth);
        const y = Math.round(ry * window.innerHeight);
        if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return null;

        const ownNodes = Array.from(document.querySelectorAll('#umg-panel, #umg-quick-skip-btn, #umg-partner-badge'));
        const prevPE = ownNodes.map((n) => n.style.pointerEvents);
        ownNodes.forEach((n) => { n.style.pointerEvents = 'none'; });
        let hit = null;
        try {
            hit = document.elementFromPoint(x, y);
        } finally {
            ownNodes.forEach((n, i) => { n.style.pointerEvents = prevPE[i]; });
        }
        if (!hit || isOwnUiElement(hit)) return null;
        return hit.closest('button, a, [role="button"], [tabindex], [onclick]') || hit;
    }

    function resolveBoundSkipElement() {
        const target = cfg.customSkipTarget;
        if (!target) return null;
        if (target.domPath) {
            try {
                const el = document.querySelector(target.domPath);
                if (el && isClickableVisible(el)) return el;
            } catch {}
        }
        const byPoint = getElementAtRatio(target.rx, target.ry);
        if (byPoint && isClickableVisible(byPoint)) return byPoint;
        return null;
    }

    function findSiteButtons() {
        return Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"], [tabindex="0"]'))
            .filter(isClickableVisible);
    }

    function findAutoButtonByRegex(regex) {
        const btns = findSiteButtons();
        for (const el of btns) {
            const txt = getCleanBtnText(el);
            if (!txt || txt.length > 36) continue;
            if (EXCLUDE_BTN_RE.test(txt) || WAITING_BTN_RE.test(txt)) continue;
            if (regex.test(txt)) return el;
        }
        return null;
    }

    function locateSkipTarget() {
        const boundEl = resolveBoundSkipElement();
        if (boundEl) {
            const txt = getCleanBtnText(boundEl);
            if (WAITING_BTN_RE.test(txt)) return { el: boundEl, kind: 'waiting', txt, bound: true };
            if (CONFIRM_BTN_RE.test(txt)) return { el: boundEl, kind: 'confirm', txt, bound: true };
            if (START_BTN_RE.test(txt) && !STOP_BTN_RE.test(txt)) return { el: boundEl, kind: 'start', txt, bound: true };
            return { el: boundEl, kind: 'bound', txt, bound: true };
        }

        const confirmBtn = findAutoButtonByRegex(CONFIRM_BTN_RE);
        if (confirmBtn) return { el: confirmBtn, kind: 'confirm', txt: getCleanBtnText(confirmBtn), bound: false };

        const stopBtn = findAutoButtonByRegex(STOP_BTN_RE);
        if (stopBtn) return { el: stopBtn, kind: 'stop', txt: getCleanBtnText(stopBtn), bound: false };

        const startBtn = findAutoButtonByRegex(START_BTN_RE);
        if (startBtn) return { el: startBtn, kind: 'start', txt: getCleanBtnText(startBtn), bound: false };

        const byClass = document.querySelector('.disconnectbtn, .skip-btn, .next-btn, [class*="skip" i], [class*="disconnect" i], [data-testid*="skip" i], [data-testid*="next" i]');
        if (byClass && isClickableVisible(byClass)) {
            const txt = getCleanBtnText(byClass);
            if (!EXCLUDE_BTN_RE.test(txt) && !WAITING_BTN_RE.test(txt)) {
                return { el: byClass, kind: 'stop', txt, bound: false };
            }
        }
        return null;
    }

    function flashClickRipple(el) {
        if (!el || !document.body) return;
        try {
            const r = el.getBoundingClientRect();
            const ring = document.createElement('div');
            ring.className = 'umg-click-ring';
            ring.style.cssText = `
                position:fixed;z-index:2147483647;pointer-events:none;
                left:${Math.round(r.left - 3)}px;top:${Math.round(r.top - 3)}px;
                width:${Math.round(r.width + 6)}px;height:${Math.round(r.height + 6)}px;
                border:2.5px solid #f59e0b;border-radius:10px;
                box-shadow:0 0 14px rgba(245,158,11,0.85);
                transition:opacity 0.35s ease,transform 0.35s ease;
            `;
            document.body.appendChild(ring);
            requestAnimationFrame(() => {
                ring.style.opacity = '0';
                ring.style.transform = 'scale(1.06)';
            });
            setTimeout(() => ring.remove(), 380);
        } catch {}
    }

    function dispatchRealClick(el) {
        if (!el) return;
        flashClickRipple(el);
        try {
            const r = el.getBoundingClientRect();
            const cx = Math.round(r.left + r.width / 2);
            const cy = Math.round(r.top + r.height / 2);
            const common = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };

            if (typeof PointerEvent === 'function') {
                el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'touch', isPrimary: true }, common)));
            }
            el.dispatchEvent(new MouseEvent('mousedown', common));
            if (typeof PointerEvent === 'function') {
                el.dispatchEvent(new PointerEvent('pointerup', Object.assign({ pointerId: 1, pointerType: 'touch', isPrimary: true, buttons: 0 }, common)));
            }
            el.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, common, { buttons: 0 })));
            el.click();
        } catch {
            try { el.click(); } catch {}
        }
    }

    function dispatchDoubleEscFallback() {
        isDispatchingSyntheticEsc = true;
        const fire = () => {
            const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true });
            document.dispatchEvent(ev);
            window.dispatchEvent(ev);
        };
        fire();
        setTimeout(() => {
            fire();
            setTimeout(() => { isDispatchingSyntheticEsc = false; }, 120);
        }, 120);
    }

    function maybeSwitchAutoFaceForMatching(isConnected) {
        if (!cfg.autoFaceDuringMatch || !faceImgReady) return;

        if (!isConnected) {
            clearTimeout(autoRestoreRealTimer);
            autoRestoreRealTimer = null;
            if (cfg.mode === 'real') {
                autoFaceSwitched = true;
                cfg.mode = 'image';
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
                applyLiveTrackSwitch(false, false);
            }
        } else if (autoFaceSwitched && cfg.mode === 'image') {
            clearTimeout(autoRestoreRealTimer);
            autoRestoreRealTimer = setTimeout(() => {
                if (!partnerState.connected || !autoFaceSwitched) return;
                autoFaceSwitched = false;
                cfg.mode = 'real';
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
                applyLiveTrackSwitch(false, false);
            }, 850);
        }
    }

    function resetPartnerForNewMatch() {
        activeSessionToken++;
        aiGenderVotes = [];
        applyPartnerState(createEmptyPartnerState(), true);
        maybeSwitchAutoFaceForMatching(false);
    }

    async function performOneTapSkip(fromUser = true) {
        if (skipInProgress) return false;

        if (IS_TOP && cfg.customSkipTarget?.inIframe) {
            broadcastToIframes({ type: 'DO_QUICK_SKIP' });
            return true;
        }

        const first = locateSkipTarget();
        if (!first) {
            if (IS_TOP) {
                const hasIframe = document.querySelectorAll('iframe').length > 0;
                if (hasIframe) {
                    broadcastToIframes({ type: 'DO_QUICK_SKIP' });
                    return true;
                }
                dispatchDoubleEscFallback();
                if (fromUser) showToast('⚠️ 未自動抓到原按鈕，請點「⚡ 跳過 → 🎯 綁定原跳過鈕」點一下原按鈕即可', 3000);
            }
            return false;
        }

        if (first.kind === 'waiting') {
            if (IS_TOP && fromUser) showToast('⏳ 目前正在配對中...', 1200);
            return false;
        }

        skipInProgress = true;
        try {
            dispatchRealClick(first.el);

            if (first.kind === 'start') {
                resetPartnerForNewMatch();
                return true;
            }

            await sleep(140);
            const second = locateSkipTarget();
            if (second && second.kind !== 'waiting') {
                const needSecondClick =
                    second.kind === 'confirm' ||
                    second.kind === 'start' ||
                    (first.kind !== 'confirm' && (second.bound || second.el === first.el));
                if (needSecondClick) dispatchRealClick(second.el);
            }

            await sleep(230);
            const third = locateSkipTarget();
            if (third && third.kind !== 'waiting') {
                if (third.kind === 'start' || (cfg.skipTapCount >= 3 && third.bound)) {
                    dispatchRealClick(third.el);
                }
            }

            resetPartnerForNewMatch();
            return true;
        } finally {
            setTimeout(() => { skipInProgress = false; }, 450);
        }
    }

    // ==================== 綁定跳過按鈕 ====================
    function onBindPointerDown(e) {
        if (!learningSkipMode) return;
        if (isOwnUiElement(e.target)) return;

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        const btn = e.target.closest('button, a, [role="button"], [tabindex], [onclick]') || e.target;
        const rect = btn.getBoundingClientRect();
        const targetInfo = {
            domPath: buildStableDomPath(btn),
            rx: Number(((rect.left + rect.width / 2) / Math.max(1, window.innerWidth)).toFixed(4)),
            ry: Number(((rect.top + rect.height / 2) / Math.max(1, window.innerHeight)).toFixed(4)),
            sampleText: getCleanBtnText(btn).slice(0, 20),
            inIframe: !IS_TOP
        };

        flashClickRipple(btn);
        detachBindCaptureListeners();

        if (IS_TOP) {
            cfg.customSkipTarget = targetInfo;
            saveCfg();
            broadcastToIframes({ type: 'STOP_BIND_SKIP' });
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            finishBindModeUI(`✅ 已成功綁定「${targetInfo.sampleText || '按鈕位置'}」！以後按 ⚡ 跳過 即可一鍵略過`);
        } else {
            notifyTop({ type: 'BIND_SKIP_DONE', target: targetInfo });
        }
    }

    function swallowNextClickDuringBind(e) {
        if (!learningSkipMode || isOwnUiElement(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    }

    function attachBindCaptureListeners() {
        if (learningSkipMode) return;
        learningSkipMode = true;
        window.addEventListener('pointerdown', onBindPointerDown, true);
        window.addEventListener('click', swallowNextClickDuringBind, true);
    }

    function detachBindCaptureListeners() {
        learningSkipMode = false;
        window.removeEventListener('pointerdown', onBindPointerDown, true);
        window.removeEventListener('click', swallowNextClickDuringBind, true);
    }

    function finishBindModeUI(toastMsg = '') {
        detachBindCaptureListeners();
        broadcastToIframes({ type: 'STOP_BIND_SKIP' });
        document.getElementById('umg-learn-banner')?.classList.remove('open');

        cfg.panelCollapsed = wasPanelCollapsedBeforeBind;
        saveCfg();
        const panel = document.getElementById('umg-panel');
        if (panel) {
            panel.classList.toggle('collapsed', cfg.panelCollapsed);
            const colBtn = panel.querySelector('#umg-btn-collapse');
            if (colBtn) colBtn.textContent = cfg.panelCollapsed ? '展開' : '收合';
        }
        syncPanelUI();
        if (toastMsg) showToast(toastMsg, 3200);
    }

    function startBindSkipButton() {
        if (!IS_TOP || learningSkipMode) return;

        wasPanelCollapsedBeforeBind = cfg.panelCollapsed;
        const panel = document.getElementById('umg-panel');
        if (panel) {
            panel.classList.add('collapsed');
            const colBtn = panel.querySelector('#umg-btn-collapse');
            if (colBtn) colBtn.textContent = '展開';
        }
        document.getElementById('umg-quick-skip-btn')?.classList.add('hidden');

        let banner = document.getElementById('umg-learn-banner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'umg-learn-banner';
            banner.innerHTML = `
                <span>🎯 請直接點一下網站原本的「Stop / Skip / 停止」按鈕</span>
                <button type="button" id="umg-learn-cancel" class="umg-btn">取消</button>
            `;
            document.body.appendChild(banner);
            banner.querySelector('#umg-learn-cancel').addEventListener('click', () => finishBindModeUI('已取消綁定'));
        }
        banner.classList.add('open');

        setTimeout(() => {
            attachBindCaptureListeners();
            broadcastToIframes({ type: 'START_BIND_SKIP' });
        }, 120);
    }

    // ==================== 4. 🤖 本地 AI 畫面辨識對方性別 ====================
    function setAiLoadState(nextState) {
        aiLoadState = nextState;
        partnerState.aiStatus = nextState;
        if (IS_TOP) updatePartnerBadgeUI();
        else notifyTop({ type: 'AI_STATUS', status: nextState });
    }

    function loadScriptTag(src) {
        return new Promise((resolve, reject) => {
            const sc = document.createElement('script');
            sc.src = src;
            sc.async = true;
            sc.crossOrigin = 'anonymous';
            sc.onload = () => resolve(true);
            sc.onerror = () => reject(new Error('load failed'));
            (document.head || document.documentElement).appendChild(sc);
        });
    }

    async function ensureAiModelsLoaded() {
        if (aiLoadState === 'ready' && window.faceapi) return true;
        if (aiLoadPromise) return aiLoadPromise;

        setAiLoadState('loading');
        aiLoadPromise = (async () => {
            for (const srcInfo of FACEAPI_SOURCES) {
                try {
                    if (!window.faceapi) await loadScriptTag(srcInfo.script);
                    if (!window.faceapi) continue;
                    await Promise.all([
                        window.faceapi.nets.tinyFaceDetector.loadFromUri(srcInfo.model),
                        window.faceapi.nets.ageGenderNet.loadFromUri(srcInfo.model)
                    ]);
                    setAiLoadState('ready');
                    if (IS_TOP) showToast('🤖 AI 性別辨識模型已就緒', 2000);
                    return true;
                } catch {}
            }
            setAiLoadState('error');
            aiLoadPromise = null;
            return false;
        })();

        return aiLoadPromise;
    }

    function findActiveRemoteVideo() {
        const videos = Array.from(document.querySelectorAll('video')).filter((v) => v.dataset?.umgInternal !== '1');
        for (const v of videos) {
            if (!v.srcObject || isLocalMediaStream(v.srcObject)) continue;
            if (v.readyState >= 2 && v.videoWidth >= 64 && v.videoHeight >= 64 && !v.paused && !v.ended) {
                return v;
            }
        }
        return null;
    }

    function getStreamKey(st) {
        if (!st) return '';
        const tIds = typeof st.getVideoTracks === 'function' ? st.getVideoTracks().map((t) => t.id).join(',') : '';
        return `${st.id || ''}:${tIds}`;
    }

    async function runPartnerInspectionTick() {
        const remoteVid = findActiveRemoteVideo();

        if (!remoteVid) {
            if (lastRemoteStreamKey) {
                lastRemoteStreamKey = '';
                resetPartnerForNewMatch();

                if (cfg.autoNextOnDisconnect && hadActiveRemoteSession) {
                    hadActiveRemoteSession = false;
                    setTimeout(() => {
                        const startBtn = findAutoButtonByRegex(START_BTN_RE);
                        if (startBtn && !STOP_BTN_RE.test(getCleanBtnText(startBtn))) {
                            dispatchRealClick(startBtn);
                        }
                    }, 550);
                }
            }
            return;
        }

        const streamKey = getStreamKey(remoteVid.srcObject);
        if (streamKey !== lastRemoteStreamKey) {
            lastRemoteStreamKey = streamKey;
            hadActiveRemoteSession = true;
            aiGenderVotes = [];
            applyPartnerState({
                connected: true,
                gender: partnerState.source === 'ws' ? partnerState.gender : 'unknown',
                prob: partnerState.source === 'ws' ? partnerState.prob : 0,
                confirmed: partnerState.source === 'ws' ? partnerState.confirmed : false,
                source: cfg.aiGenderDetect ? 'ai' : (partnerState.source || 'dom'),
                aiStatus: aiLoadState,
                updatedAt: Date.now()
            }, true);
            maybeSwitchAutoFaceForMatching(true);
        }

        if (!cfg.aiGenderDetect) return;
        if (partnerState.source === 'ws' && partnerState.gender !== 'unknown') return;
        if (aiDetectBusy) return;

        if (aiLoadState === 'idle') {
            ensureAiModelsLoaded();
            return;
        }
        if (aiLoadState !== 'ready' || !window.faceapi) return;

        aiDetectBusy = true;
        try {
            if (!aiCanvas) {
                aiCanvas = document.createElement('canvas');
                aiCanvas.width = 224;
                aiCanvas.height = 224;
                aiCanvas.dataset.umgInternal = '1';
                aiCtx = aiCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
            }
            aiCtx.fillStyle = '#000';
            aiCtx.fillRect(0, 0, 224, 224);
            drawCover(aiCtx, remoteVid, remoteVid.videoWidth, remoteVid.videoHeight, 224, 224);

            const opts = new window.faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.42 });
            const det = await window.faceapi.detectSingleFace(aiCanvas, opts).withAgeAndGender();

            if (!det || !det.gender || det.genderProbability < 0.62) return;
            if (getStreamKey(remoteVid.srcObject) !== lastRemoteStreamKey) return;

            const g = det.gender === 'female' ? 'female' : 'male';
            const p = Number(det.genderProbability) || 0;

            aiGenderVotes.push({ g, p });
            if (aiGenderVotes.length > 3) aiGenderVotes.shift();

            const sameVotes = aiGenderVotes.filter((v) => v.g === g);
            const avgProb = sameVotes.reduce((s, v) => s + v.p, 0) / sameVotes.length;
            const confirmed = p >= 0.85 || (sameVotes.length >= 2 && avgProb >= 0.72);

            applyPartnerState({
                connected: true,
                gender: g,
                prob: Math.round(avgProb * 100),
                source: 'ai',
                aiStatus: 'ready',
                confirmed,
                updatedAt: Date.now()
            }, true);
        } catch {} finally {
            aiDetectBusy = false;
        }
    }

    function normalizeGenderValue(val) {
        if (val === null || val === undefined) return '';
        if (typeof val === 'string') {
            const s = val.trim().toLowerCase();
            if (/^(?:f|female|woman|girl|lady|she|her|♀|女|女性|女生|女子)$/.test(s)) return 'female';
            if (/^(?:m|male|man|boy|guy|he|him|♂|男|男性|男生|男子)$/.test(s)) return 'male';
        }
        return '';
    }

    function inspectSocketMessage(rawData) {
        if (typeof rawData !== 'string' || rawData.length < 2 || rawData.length > 40000) return;
        let jsonStr = rawData.trim();
        if (/^\d+[\[{]/.test(jsonStr)) jsonStr = jsonStr.replace(/^\d+/, '');
        if (!jsonStr.startsWith('{') && !jsonStr.startsWith('[')) return;
        let parsed = null;
        try { parsed = JSON.parse(jsonStr); } catch { return; }

        let gender = '';
        let countryCode = '';
        let city = '';
        let chatLang = '';

        const visited = new Set();
        const ignoreKeys = new Set(['self', 'me', 'myProfile', 'filters', 'filter', 'preferences', 'options', 'settings', 'config', 'genders']);

        const walk = (node, depth) => {
            if (!node || typeof node !== 'object' || depth > 7 || visited.has(node)) return;
            visited.add(node);
            if (Array.isArray(node)) {
                for (let i = 0; i < Math.min(node.length, 8); i++) walk(node[i], depth + 1);
                return;
            }
            for (const k of Object.keys(node)) {
                if (ignoreKeys.has(k.toLowerCase())) continue;
                const v = node[k];
                if (typeof v === 'string') {
                    if (!gender && /(?:partner|stranger|peer|remote|other)?[_-]?(?:gender|sex)$/i.test(k)) {
                        const g = normalizeGenderValue(v);
                        if (g) gender = g;
                    } else if (!countryCode && /(?:partner|stranger|peer|remote)?[_-]?(?:countrycode|country_code|country)$/i.test(k) && v.trim().length === 2) {
                        countryCode = v.trim().toUpperCase();
                    } else if (!city && /(?:partner|stranger|peer|remote)?[_-]?city$/i.test(k) && v.trim().length >= 2 && v.trim().length <= 36) {
                        city = v.trim();
                    } else if (!chatLang && /^(?:message|msg|text|body)$/i.test(k) && v.trim().length >= 2) {
                        chatLang = detectLanguageFromText(v);
                    }
                } else if (v && typeof v === 'object') {
                    walk(v, depth + 1);
                }
            }
        };
        walk(parsed, 0);

        if (gender || countryCode || city || chatLang) {
            const patch = { connected: true, updatedAt: Date.now() };
            if (gender) {
                patch.gender = gender;
                patch.prob = 100;
                patch.confirmed = true;
                patch.source = 'ws';
            }
            if (countryCode && !partnerState.countryCode) {
                patch.countryCode = countryCode;
                patch.countryName = COUNTRY_NAME_ZH[countryCode] || countryCode;
                patch.langs = inferLangsFromCountry(countryCode);
                patch.geoStatus = 'ready';
            }
            if (city && !partnerState.city) {
                patch.city = city;
                patch.cityZh = translateCityDisplay(city, '');
            }
            if (chatLang) patch.chatLang = chatLang;
            applyPartnerState(patch, true);
        }
    }

    function applyPartnerState(next, shouldForwardToTop) {
        partnerState = Object.assign({}, partnerState, next);
        if (!IS_TOP && shouldForwardToTop) {
            notifyTop({ type: 'PARTNER_UPDATE', partner: partnerState });
        }
        if (IS_TOP) updatePartnerBadgeUI();
        evaluateAutoSkipConditions();
    }

    // ==================== 5. 動態解析度對齊的過檢畫布產生器 ====================
    function drawCover(ctx, src, srcW, srcH, dstW, dstH, opts = {}) {
        if (!src || !srcW || !srcH) return;
        const { scaleBoost = 1, offsetX = 0, offsetY = 0, mirror = false, filterStr = 'none' } = opts;
        const srcRatio = srcW / srcH;
        const dstRatio = dstW / dstH;
        let drawW = dstW;
        let drawH = dstH;
        if (srcRatio > dstRatio) {
            drawH = dstH;
            drawW = dstH * srcRatio;
        } else {
            drawW = dstW;
            drawH = dstW / srcRatio;
        }
        drawW *= scaleBoost;
        drawH *= scaleBoost;
        const dx = (dstW - drawW) / 2 + offsetX;
        const dy = (dstH - drawH) / 2 + offsetY;

        ctx.save();
        if (filterStr && filterStr !== 'none') ctx.filter = filterStr;
        if (mirror) {
            ctx.translate(dstW, 0);
            ctx.scale(-1, 1);
        }
        const fn = origDrawImage || CanvasRenderingContext2D.prototype.drawImage;
        fn.call(ctx, src, dx, dy, drawW, drawH);
        ctx.restore();
    }

    function drawMicroNoise(ctx, w, h, t) {
        const alpha = 0.012 + Math.sin(t * 1.6) * 0.008;
        ctx.fillStyle = Math.sin(t * 1.2) >= 0
            ? `rgba(255,255,255,${Math.max(0.004, alpha).toFixed(4)})`
            : `rgba(0,0,0,${Math.max(0.004, alpha).toFixed(4)})`;
        ctx.fillRect(0, 0, w, h);

        for (let i = 0; i < 16; i++) {
            const x = Math.floor(Math.random() * w);
            const y = Math.floor(Math.random() * h);
            const v = Math.random() > 0.5 ? 255 : 0;
            ctx.fillStyle = `rgba(${v},${v},${v},0.055)`;
            ctx.fillRect(x, y, 2, 2);
        }
    }

    function drawFaceFrameOnCtx(ctx, w, h) {
        if (!faceImgReady || !faceImgEl) return false;
        const t = performance.now() / 1000;
        const scaleBoost = cfg.antiFreezeMotion ? (1.04 + Math.sin(t * 0.95) * 0.016) : 1.0;
        const offsetX = cfg.antiFreezeMotion ? Math.sin(t * 0.62) * 5.2 : 0;
        const offsetY = cfg.antiFreezeMotion ? Math.cos(t * 0.46) * 3.8 : 0;

        drawCover(ctx, faceImgEl, faceImgEl.naturalWidth, faceImgEl.naturalHeight, w, h, {
            scaleBoost,
            offsetX,
            offsetY,
            mirror: cfg.mirrorOutput
        });
        if (cfg.antiFreezeMotion) drawMicroNoise(ctx, w, h, t);
        return true;
    }

    // 依來源 <video> 真實寬高動態對齊，避免手機直屏／高解析後鏡頭裁切偏移
    function getSpoofFrameCanvas(reqW = 0, reqH = 0) {
        const w = (reqW >= 64 && reqW <= 1920) ? Math.round(reqW) : 640;
        const h = (reqH >= 64 && reqH <= 1920) ? Math.round(reqH) : 480;

        if (!spoofCanvas) {
            spoofCanvas = document.createElement('canvas');
            spoofCanvas.dataset.umgInternal = '1';
            spoofCtx = spoofCanvas.getContext('2d', { alpha: false });
        }

        const sizeChanged = spoofCanvas.width !== w || spoofCanvas.height !== h;
        if (sizeChanged) {
            spoofCanvas.width = w;
            spoofCanvas.height = h;
        }

        const now = performance.now();
        if (sizeChanged || now - lastSpoofDrawTs > 80) {
            lastSpoofDrawTs = now;
            drawFaceFrameOnCtx(spoofCtx, w, h);
        }
        return spoofCanvas;
    }

    function incrementHitCounterUI() {
        spoofHitCount++;
        const now = Date.now();
        if (now - lastHitUiTs > 350) {
            lastHitUiTs = now;
            const el = document.getElementById('umg-hit-count');
            if (el) el.textContent = `🛡️ 背景過檢攔截：${spoofHitCount} 次`;
            updatePanelStatus();
        }
    }

    function recordSpoofHit() {
        if (IS_TOP) incrementHitCounterUI();
        else notifyTop({ type: 'SPOOF_HIT' });
    }

    function isRemoteMediaStream(stream) {
        if (!stream || typeof stream.getVideoTracks !== 'function') return false;
        return stream.getVideoTracks().some((t) => remoteVideoTrackIds.has(t.id));
    }

    function isLocalMediaStream(stream) {
        if (!stream || typeof stream.getVideoTracks !== 'function') return false;
        if (isRemoteMediaStream(stream)) return false;
        return stream.getVideoTracks().some((t) => localVideoTrackIds.has(t.id));
    }

    function isLocalVideoElement(el) {
        if (!el || el.tagName !== 'VIDEO') return false;
        if (el.dataset?.umgInternal === '1') return false;
        const st = el.srcObject;
        if (!st || typeof st.getVideoTracks !== 'function') return false;
        if (isRemoteMediaStream(st)) return false;
        if (isLocalMediaStream(st)) return true;
        // 備援：未被標記為遠端、且 muted 帶有視訊軌道的 <video> 即視為本機鏡頭預覽
        return Boolean(el.muted && st.getVideoTracks().length > 0);
    }

    function shouldSpoofFaceCheck() {
        return Boolean(cfg.enabled && cfg.spoofFaceCheck && faceImgReady && faceImgEl);
    }

    function trackLocalRealTrack(t) {
        if (!t) return;
        localVideoTrackIds.add(t.id);
        localRealTracks.add(t);
    }

    function findLocalPreviewVideos() {
        return Array.from(document.querySelectorAll('video')).filter((v) => isLocalVideoElement(v));
    }

    function hasActiveCameraInThisFrame() {
        if (activePeers.size > 0) return true;
        if (currentRealStream && currentRealStream.getVideoTracks().some((t) => t.readyState === 'live')) return true;
        if (vcamStream && vcamStream.getVideoTracks().some((t) => t.readyState === 'live')) return true;
        return findLocalPreviewVideos().length > 0;
    }

    function maskVirtualTrackIdentity(track) {
        if (!track || track.__umgMasked) return track;
        try {
            Object.defineProperty(track, 'label', { get: () => 'HD Pro Webcam C920', configurable: true });
            const origGetSettings = track.getSettings?.bind(track);
            if (origGetSettings) {
                track.getSettings = function () {
                    const base = origGetSettings() || {};
                    return Object.assign({ width: VCAM_W, height: VCAM_H, frameRate: 24, facingMode: cfg.facingMode || 'user' }, base);
                };
            }
            track.__umgMasked = true;
        } catch {}
        return track;
    }

    // ==================== 6. 前後鏡頭切換引擎 ====================
    async function releaseAllLocalRealVideoTracks() {
        const replaceJobs = [];
        activePeers.forEach((pc) => {
            if (!pc || pc.connectionState === 'closed' || pc.signalingState === 'closed') {
                activePeers.delete(pc);
                return;
            }
            try {
                pc.getSenders().forEach((sender) => {
                    if (sender.track && sender.track.kind === 'video') {
                        replaceJobs.push(sender.replaceTrack(null).catch(() => {}));
                    }
                });
            } catch {}
        });
        if (replaceJobs.length > 0) await Promise.all(replaceJobs);

        const stopTrack = (tr) => {
            if (!tr || tr.kind !== 'video') return;
            try { tr.stop(); } catch {}
        };
        localRealTracks.forEach(stopTrack);
        localRealTracks.clear();

        if (currentRealStream) {
            currentRealStream.getVideoTracks().forEach(stopTrack);
            currentRealStream = null;
        }

        findLocalPreviewVideos().forEach((v) => {
            const st = v.srcObject;
            if (st && typeof st.getVideoTracks === 'function') {
                st.getVideoTracks().forEach((tr) => {
                    if (!vcamStream || !vcamStream.getVideoTracks().some((vt) => vt.id === tr.id)) stopTrack(tr);
                });
            }
        });

        await sleep(160);
    }

    async function getPhysicalVideoDevices() {
        if (!origEnumerateDevices) return [];
        try {
            const list = await origEnumerateDevices();
            return list.filter((d) => d.kind === 'videoinput' && d.deviceId);
        } catch {
            return [];
        }
    }

    function pickDeviceForFacing(devices, targetFacing, currentDeviceId, cycleMode = false) {
        if (!devices || devices.length === 0) return null;
        if (cycleMode && devices.length > 1) {
            const curIdx = devices.findIndex((d) => d.deviceId === currentDeviceId);
            return devices[(curIdx + 1) % devices.length];
        }
        const rearRe = /(?:back|rear|environment|world|後|后|背面|外|camera2\s*0)/i;
        const frontRe = /(?:front|user|selfie|facetime|前|正面|自拍|camera2\s*1)/i;

        if (targetFacing === 'environment') {
            return devices.find((d) => rearRe.test(d.label || '')) || devices.find((d) => d.deviceId !== currentDeviceId) || devices[devices.length - 1];
        }
        return devices.find((d) => frontRe.test(d.label || '')) || devices.find((d) => d.deviceId !== currentDeviceId) || devices[0];
    }

    function buildCleanVideoConstraints(rawInput) {
        const clean = {};
        if (rawInput && typeof rawInput === 'object') {
            if (rawInput.width) clean.width = rawInput.width;
            if (rawInput.height) clean.height = rawInput.height;
            if (rawInput.frameRate) clean.frameRate = rawInput.frameRate;
            if (rawInput.aspectRatio) clean.aspectRatio = rawInput.aspectRatio;
        }
        if (!clean.width) clean.width = { ideal: 640 };
        if (!clean.height) clean.height = { ideal: 480 };
        return clean;
    }

    async function openTargetRealCamera({ forceReopen = false, cycleNext = false } = {}) {
        if (!origGetUserMedia) return null;
        const existingLive = currentRealStream?.getVideoTracks().find((t) => t.readyState === 'live');
        if (!forceReopen && !cycleNext && existingLive) return currentRealStream;

        const prevDeviceId = existingLive?.getSettings?.()?.deviceId || cfg.preferredDeviceId || '';
        if (forceReopen || cycleNext) await releaseAllLocalRealVideoTracks();

        const devices = await getPhysicalVideoDevices();
        const targetFacing = cfg.facingMode === 'environment' ? 'environment' : 'user';
        const attempts = [];

        if (cycleNext && devices.length > 1) {
            const nextDev = pickDeviceForFacing(devices, targetFacing, prevDeviceId, true);
            if (nextDev) attempts.push({ deviceId: { exact: nextDev.deviceId }, width: { ideal: 640 }, height: { ideal: 480 } });
        } else {
            attempts.push({ facingMode: { exact: targetFacing }, width: { ideal: 640 }, height: { ideal: 480 } });
            const matchedDev = pickDeviceForFacing(devices, targetFacing, prevDeviceId, false);
            if (matchedDev) attempts.push({ deviceId: { exact: matchedDev.deviceId }, width: { ideal: 640 }, height: { ideal: 480 } });
            attempts.push({ facingMode: targetFacing });
            attempts.push(true);
        }

        for (const videoConstraint of attempts) {
            try {
                const st = await origGetUserMedia({ video: videoConstraint, audio: false });
                const vTrack = st.getVideoTracks()[0];
                if (vTrack) {
                    currentRealStream = st;
                    trackLocalRealTrack(vTrack);
                    const settings = vTrack.getSettings ? vTrack.getSettings() : {};
                    if (settings.deviceId) cfg.preferredDeviceId = settings.deviceId;
                    if (settings.facingMode === 'environment' || settings.facingMode === 'user') cfg.facingMode = settings.facingMode;
                    else if (/back|rear|environment|後|后/i.test(vTrack.label || '')) cfg.facingMode = 'environment';
                    else if (/front|user|selfie|前/i.test(vTrack.label || '')) cfg.facingMode = 'user';
                    activeCameraLabel = vTrack.label || (cfg.facingMode === 'environment' ? '後置鏡頭' : '前置鏡頭');
                    saveCfg();
                    return st;
                }
            } catch {}
        }
        return null;
    }

    function stopVcamLoop() {
        if (vcamIntervalId) {
            clearInterval(vcamIntervalId);
            vcamIntervalId = null;
        }
    }

    function renderVcamFrame() {
        if (!vcamCtx || !vcamCanvas) return;
        const w = vcamCanvas.width;
        const h = vcamCanvas.height;
        const t = performance.now() / 1000;
        vcamCtx.fillStyle = '#090b10';
        vcamCtx.fillRect(0, 0, w, h);

        if (cfg.mode === 'video' && customVideoReady && customVideoEl && customVideoEl.readyState >= 2) {
            if (customVideoEl.paused) customVideoEl.play().catch(() => {});
            drawCover(vcamCtx, customVideoEl, customVideoEl.videoWidth, customVideoEl.videoHeight, w, h, { mirror: cfg.mirrorOutput });
            return;
        }
        if (cfg.mode === 'image' && faceImgReady && faceImgEl) {
            drawFaceFrameOnCtx(vcamCtx, w, h);
            return;
        }
        if (cfg.mode === 'blur' && vcamSourceVideo && vcamSourceVideo.readyState >= 2) {
            drawCover(vcamCtx, vcamSourceVideo, vcamSourceVideo.videoWidth, vcamSourceVideo.videoHeight, w, h, {
                scaleBoost: 1.08,
                mirror: cfg.mirrorOutput,
                filterStr: `blur(${Math.max(8, Number(cfg.blurPx) || 18)}px) brightness(0.88)`
            });
            return;
        }
        drawMicroNoise(vcamCtx, w, h, t);
    }

    async function getProcessedVcamTrack() {
        if (!vcamCanvas) {
            vcamCanvas = document.createElement('canvas');
            vcamCanvas.width = VCAM_W;
            vcamCanvas.height = VCAM_H;
            vcamCanvas.dataset.umgInternal = '1';
            vcamCtx = vcamCanvas.getContext('2d', { alpha: false });
        }
        if (cfg.mode === 'blur') {
            const raw = await openTargetRealCamera({ forceReopen: false, cycleNext: false });
            if (raw) {
                if (!vcamSourceVideo) {
                    vcamSourceVideo = document.createElement('video');
                    vcamSourceVideo.muted = true;
                    vcamSourceVideo.playsInline = true;
                    vcamSourceVideo.autoplay = true;
                    vcamSourceVideo.dataset.umgInternal = '1';
                }
                vcamSourceVideo.srcObject = raw;
                await vcamSourceVideo.play().catch(() => {});
            }
        }
        renderVcamFrame();
        if (!vcamIntervalId) vcamIntervalId = setInterval(renderVcamFrame, 42);
        if (!vcamStream || vcamStream.getVideoTracks().every((t) => t.readyState === 'ended')) {
            vcamStream = vcamCanvas.captureStream(24);
        }
        const track = vcamStream.getVideoTracks()[0];
        if (track) {
            maskVirtualTrackIdentity(track);
            localVideoTrackIds.add(track.id);
        }
        return track || null;
    }

    async function applyLiveTrackSwitch(forceReopenCamera = false, cycleNextCam = false) {
        if (isSwitchingCamera) return;
        if (!hasActiveCameraInThisFrame()) return;

        isSwitchingCamera = true;
        try {
            let nextTrack = null;
            if (cfg.mode === 'real') {
                stopVcamLoop();
                const raw = await openTargetRealCamera({ forceReopen: forceReopenCamera, cycleNext: cycleNextCam });
                nextTrack = raw?.getVideoTracks()[0] || null;
            } else {
                nextTrack = await getProcessedVcamTrack();
            }

            if (!nextTrack) {
                if (IS_TOP) showToast('⚠️ 切換鏡頭失敗，請確認相機權限');
                return;
            }
            localVideoTrackIds.add(nextTrack.id);

            activePeers.forEach((pc) => {
                if (!pc || pc.connectionState === 'closed' || pc.signalingState === 'closed') {
                    activePeers.delete(pc);
                    return;
                }
                try {
                    pc.getSenders().forEach((sender) => {
                        if (sender.track === null || sender.track?.kind === 'video') {
                            const trans = pc.getTransceivers ? pc.getTransceivers().find((tr) => tr.sender === sender) : null;
                            const isVideoSender = sender.track?.kind === 'video' || trans?.receiver?.track?.kind === 'video';
                            if (isVideoSender) sender.replaceTrack(nextTrack).catch(() => {});
                        }
                    });
                } catch {}
            });

            findLocalPreviewVideos().forEach((v) => {
                const st = v.srcObject;
                const audioTracks = st && typeof st.getAudioTracks === 'function' ? st.getAudioTracks() : [];
                try {
                    v.srcObject = new MediaStream([nextTrack, ...audioTracks]);
                    v.play().catch(() => {});
                } catch {}
            });

            const toastMsg = forceReopenCamera || cycleNextCam
                ? `🔄 已切換：${cfg.facingMode === 'environment' ? '後置鏡頭' : '前置鏡頭'}`
                : '';

            if (IS_TOP) {
                syncPanelUI();
                if (toastMsg) showToast(toastMsg);
            } else {
                notifyTop({
                    type: 'CAMERA_SWITCHED',
                    facingMode: cfg.facingMode,
                    deviceId: cfg.preferredDeviceId,
                    label: activeCameraLabel,
                    toastMsg
                });
            }
        } finally {
            isSwitchingCamera = false;
        }
    }

    async function triggerPanicShield(alsoNext = false) {
        autoFaceSwitched = false;
        clearTimeout(autoRestoreRealTimer);
        const safeMode = faceImgReady ? 'image' : 'blur';
        cfg.mode = safeMode;
        saveCfg();
        syncPanelUI();
        broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
        await applyLiveTrackSwitch(false, false);

        if (alsoNext) await performOneTapSkip(false);
        if (IS_TOP) {
            showToast(alsoNext ? '🚨 已遮臉並跳過下一位' : '🚨 緊急遮臉護盾已啟動', 2200);
        }
    }

    // ==================== 7. 裝置指紋偽裝與全通道人臉攔截 ====================
    function installAntiFingerprintHooks() {
        const seed = Number(cfg.fpSeed) || 123456;
        const gpu = GPU_PROFILES[seed % GPU_PROFILES.length];

        try {
            if (window.HTMLCanvasElement?.prototype?.toDataURL && !HTMLCanvasElement.prototype.__umgFpHooked) {
                const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
                HTMLCanvasElement.prototype.toDataURL = function (...args) {
                    try {
                        const isInternal = this.dataset?.umgInternal === '1';
                        if (cfg.enabled && cfg.antiFingerprint && !isInternal && this.width > 0 && this.height > 0 && this.width <= 420 && this.height <= 220) {
                            const ctx = this.getContext('2d');
                            if (ctx) {
                                ctx.save();
                                ctx.fillStyle = `rgba(${seed % 251}, ${(seed >> 3) % 251}, ${(seed >> 6) % 251}, 0.004)`;
                                ctx.fillRect(seed % this.width, (seed >> 2) % this.height, 1, 1);
                                ctx.restore();
                            }
                        }
                    } catch {}
                    return origToDataURL.apply(this, args);
                };
                HTMLCanvasElement.prototype.__umgFpHooked = true;
            }
        } catch {}

        const hookGlParam = (proto) => {
            try {
                if (!proto || !proto.getParameter || proto.__umgGlParamHooked) return;
                const origGetParam = proto.getParameter;
                proto.getParameter = function (param) {
                    if (cfg.enabled && cfg.antiFingerprint) {
                        if (param === 37445) return gpu[0];
                        if (param === 37446) return gpu[1];
                    }
                    return origGetParam.apply(this, arguments);
                };
                proto.__umgGlParamHooked = true;
            } catch {}
        };
        hookGlParam(window.WebGLRenderingContext?.prototype);
        hookGlParam(window.WebGL2RenderingContext?.prototype);

        try {
            if (window.AudioBuffer?.prototype?.getChannelData && !AudioBuffer.prototype.__umgAudioFpHooked) {
                const origGetChan = AudioBuffer.prototype.getChannelData;
                AudioBuffer.prototype.getChannelData = function (...args) {
                    const buf = origGetChan.apply(this, args);
                    try {
                        if (cfg.enabled && cfg.antiFingerprint && buf && buf.length > 0 && !buf.__umgNoised) {
                            const offset = ((seed % 97) + 1) * 1e-7;
                            const step = Math.max(1, Math.floor(buf.length / 32));
                            for (let i = 0; i < buf.length; i += step) buf[i] = buf[i] + offset;
                            buf.__umgNoised = true;
                        }
                    } catch {}
                    return buf;
                };
                AudioBuffer.prototype.__umgAudioFpHooked = true;
            }
        } catch {}
    }

    function installMediaAndFaceHooks() {
        try {
            if (typeof window.WebSocket === 'function' && !window.__umgWsHooked) {
                const OrigWS = window.WebSocket;
                const WrappedWS = function (url, protocols) {
                    const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
                    ws.addEventListener('message', (evt) => {
                        try { inspectSocketMessage(evt.data); } catch {}
                    });
                    return ws;
                };
                WrappedWS.prototype = OrigWS.prototype;
                WrappedWS.CONNECTING = OrigWS.CONNECTING;
                WrappedWS.OPEN = OrigWS.OPEN;
                WrappedWS.CLOSING = OrigWS.CLOSING;
                WrappedWS.CLOSED = OrigWS.CLOSED;
                try { Object.setPrototypeOf(WrappedWS, OrigWS); } catch {}
                window.WebSocket = WrappedWS;
                window.__umgWsHooked = true;
            }
        } catch {}

        try {
            if (window.MediaStreamTrack?.prototype?.clone && !MediaStreamTrack.prototype.__umgCloneHooked) {
                const origClone = MediaStreamTrack.prototype.clone;
                MediaStreamTrack.prototype.clone = function (...args) {
                    const cloned = origClone.apply(this, args);
                    if (cloned && localVideoTrackIds.has(this.id)) {
                        localVideoTrackIds.add(cloned.id);
                        if (localRealTracks.has(this)) localRealTracks.add(cloned);
                        if (this.__umgMasked) maskVirtualTrackIdentity(cloned);
                    }
                    return cloned;
                };
                MediaStreamTrack.prototype.__umgCloneHooked = true;
            }
        } catch {}

        try {
            if (window.MediaStream?.prototype?.clone && !MediaStream.prototype.__umgStreamCloneHooked) {
                const origSClone = MediaStream.prototype.clone;
                MediaStream.prototype.clone = function (...args) {
                    const cloned = origSClone.apply(this, args);
                    if (cloned && isLocalMediaStream(this)) {
                        cloned.getVideoTracks().forEach((t) => trackLocalRealTrack(t));
                    }
                    return cloned;
                };
                MediaStream.prototype.__umgStreamCloneHooked = true;
            }
        } catch {}

        try {
            if (typeof window.RTCPeerConnection === 'function' && !window.__umgRtcHooked) {
                const OrigRTC = window.RTCPeerConnection;

                if (OrigRTC.prototype.addIceCandidate && !OrigRTC.prototype.__umgIceHooked) {
                    const origAddIce = OrigRTC.prototype.addIceCandidate;
                    OrigRTC.prototype.addIceCandidate = function (candidate, ...rest) {
                        try {
                            const candStr = typeof candidate === 'string' ? candidate : (candidate?.candidate || '');
                            if (candStr) {
                                const found = extractCandidatesFromText(candStr);
                                if (found.length > 0) handleRemoteIceCandidates(this, found);
                            }
                        } catch {}
                        return origAddIce.call(this, candidate, ...rest);
                    };
                    OrigRTC.prototype.__umgIceHooked = true;
                }

                if (OrigRTC.prototype.setRemoteDescription && !OrigRTC.prototype.__umgSdpHooked) {
                    const origSetRemote = OrigRTC.prototype.setRemoteDescription;
                    OrigRTC.prototype.setRemoteDescription = function (desc, ...rest) {
                        try {
                            const sdp = desc?.sdp || '';
                            if (sdp) {
                                const found = extractCandidatesFromText(sdp);
                                if (found.length > 0) handleRemoteIceCandidates(this, found);
                            }
                        } catch {}
                        return origSetRemote.call(this, desc, ...rest);
                    };
                    OrigRTC.prototype.__umgSdpHooked = true;
                }

                const WrappedRTC = function (...args) {
                    const pc = new OrigRTC(...args);
                    activeSessionToken++;
                    pc.__umgSessionToken = activeSessionToken;
                    activePeers.add(pc);

                    // 記錄遠端傳來的視訊軌道 ID，確保過檢攔截絕不誤蓋對方畫面
                    pc.addEventListener('track', (ev) => {
                        try {
                            if (ev.track?.kind === 'video') remoteVideoTrackIds.add(ev.track.id);
                            if (Array.isArray(ev.streams)) {
                                ev.streams.forEach((st) => st.getVideoTracks?.().forEach((t) => remoteVideoTrackIds.add(t.id)));
                            }
                        } catch {}
                    });

                    pc.addEventListener('connectionstatechange', () => {
                        if (pc.connectionState === 'closed') activePeers.delete(pc);
                    });
                    return pc;
                };
                WrappedRTC.prototype = OrigRTC.prototype;
                try { Object.setPrototypeOf(WrappedRTC, OrigRTC); } catch {}
                window.RTCPeerConnection = WrappedRTC;
                window.__umgRtcHooked = true;
            }
        } catch {}

        try {
            if (navigator.mediaDevices?.getUserMedia && !navigator.mediaDevices.__umgHooked) {
                origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
                    origEnumerateDevices = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
                }

                navigator.mediaDevices.getUserMedia = async function (constraints) {
                    const wantsVideo = Boolean(constraints && constraints.video);
                    const wantsAudio = Boolean(constraints && constraints.audio);

                    if (!cfg.enabled || !wantsVideo) return origGetUserMedia(constraints);

                    if (cfg.mode === 'real') {
                        const cleanVid = buildCleanVideoConstraints(constraints.video);
                        const targetFacing = cfg.facingMode === 'environment' ? 'environment' : 'user';
                        let stream = null;

                        if (targetFacing === 'environment') {
                            try {
                                stream = await origGetUserMedia({
                                    video: Object.assign({}, cleanVid, { facingMode: { exact: 'environment' } }),
                                    audio: wantsAudio ? constraints.audio : false
                                });
                            } catch {
                                const devices = await getPhysicalVideoDevices();
                                const rearDev = pickDeviceForFacing(devices, 'environment', '', false);
                                if (rearDev) {
                                    try {
                                        stream = await origGetUserMedia({
                                            video: Object.assign({}, cleanVid, { deviceId: { exact: rearDev.deviceId } }),
                                            audio: wantsAudio ? constraints.audio : false
                                        });
                                    } catch {}
                                }
                            }
                        }

                        if (!stream) {
                            stream = await origGetUserMedia({
                                video: Object.assign({}, cleanVid, { facingMode: targetFacing }),
                                audio: wantsAudio ? constraints.audio : false
                            }).catch(() => origGetUserMedia(constraints));
                        }

                        currentRealStream = stream;
                        stream.getVideoTracks().forEach((t) => {
                            trackLocalRealTrack(t);
                            activeCameraLabel = t.label || activeCameraLabel;
                        });
                        return stream;
                    }

                    const vTrack = await getProcessedVcamTrack();
                    const tracks = [];
                    if (vTrack) {
                        const outV = typeof vTrack.clone === 'function' ? vTrack.clone() : vTrack;
                        maskVirtualTrackIdentity(outV);
                        localVideoTrackIds.add(outV.id);
                        tracks.push(outV);
                    }
                    if (wantsAudio) {
                        try {
                            const aStream = await origGetUserMedia({ audio: constraints.audio, video: false });
                            aStream.getAudioTracks().forEach((at) => tracks.push(at));
                        } catch {}
                    }
                    return new MediaStream(tracks);
                };

                if (origEnumerateDevices) {
                    navigator.mediaDevices.enumerateDevices = async function () {
                        const list = await origEnumerateDevices();
                        if (!cfg.enabled) return list;
                        return list.map((d) => {
                            if (d.kind === 'videoinput' && /(?:obs|virtual|manycam|snap|droidcam|iriun)/i.test(d.label || '')) {
                                return {
                                    deviceId: d.deviceId,
                                    groupId: d.groupId,
                                    kind: d.kind,
                                    label: 'HD Pro Webcam C920',
                                    toJSON() { return { deviceId: this.deviceId, groupId: this.groupId, kind: this.kind, label: this.label }; }
                                };
                            }
                            return d;
                        });
                    };
                }

                navigator.mediaDevices.__umgHooked = true;
            }
        } catch {}

        // Canvas 2D / OffscreenCanvas drawImage（動態對齊 source.videoWidth x videoHeight）
        const hookDrawImageOnProto = (proto) => {
            try {
                if (!proto || !proto.drawImage || proto.__umgDrawHooked) return;
                const prevDraw = proto.drawImage;
                if (proto === CanvasRenderingContext2D.prototype) origDrawImage = prevDraw;
                proto.drawImage = function (source, ...rest) {
                    try {
                        const isInternal = this.canvas?.dataset?.umgInternal === '1';
                        if (!isInternal && shouldSpoofFaceCheck() && isLocalVideoElement(source)) {
                            recordSpoofHit();
                            const sw = source.videoWidth || this.canvas?.width || 640;
                            const sh = source.videoHeight || this.canvas?.height || 480;
                            return prevDraw.call(this, getSpoofFrameCanvas(sw, sh), ...rest);
                        }
                    } catch {}
                    return prevDraw.call(this, source, ...rest);
                };
                proto.__umgDrawHooked = true;
            } catch {}
        };
        hookDrawImageOnProto(window.CanvasRenderingContext2D?.prototype);
        hookDrawImageOnProto(window.OffscreenCanvasRenderingContext2D?.prototype);

        // WebGL / WebGL2 texImage2D & texSubImage2D（動態對齊尺寸避免 GL 報錯或比例變形）
        const hookWebGLProto = (proto) => {
            try {
                if (!proto || proto.__umgGlHooked) return;
                ['texImage2D', 'texSubImage2D'].forEach((method) => {
                    if (typeof proto[method] !== 'function') return;
                    const origFn = proto[method];
                    proto[method] = function (...args) {
                        try {
                            if (shouldSpoofFaceCheck()) {
                                for (let i = 0; i < args.length; i++) {
                                    if (isLocalVideoElement(args[i])) {
                                        recordSpoofHit();
                                        const v = args[i];
                                        args[i] = getSpoofFrameCanvas(v.videoWidth || 640, v.videoHeight || 480);
                                        break;
                                    }
                                }
                            }
                        } catch {}
                        return origFn.apply(this, args);
                    };
                });
                proto.__umgGlHooked = true;
            } catch {}
        };
        hookWebGLProto(window.WebGLRenderingContext?.prototype);
        hookWebGLProto(window.WebGL2RenderingContext?.prototype);

        // createImageBitmap
        try {
            if (typeof window.createImageBitmap === 'function' && !window.__umgCibHooked) {
                origCreateImageBitmap = window.createImageBitmap.bind(window);
                window.createImageBitmap = function (source, ...rest) {
                    try {
                        if (shouldSpoofFaceCheck() && isLocalVideoElement(source)) {
                            recordSpoofHit();
                            return origCreateImageBitmap(getSpoofFrameCanvas(source.videoWidth || 640, source.videoHeight || 480), ...rest);
                        }
                    } catch {}
                    return origCreateImageBitmap(source, ...rest);
                };
                window.__umgCibHooked = true;
            }
        } catch {}

        // WebCodecs VideoFrame
        try {
            if (typeof window.VideoFrame === 'function' && !window.__umgVfHooked) {
                OrigVideoFrameCtor = window.VideoFrame;
                const WrappedVF = function (source, init) {
                    try {
                        if (shouldSpoofFaceCheck() && isLocalVideoElement(source)) {
                            recordSpoofHit();
                            const safeInit = Object.assign({ timestamp: Math.round(performance.now() * 1000) }, init || {});
                            return new OrigVideoFrameCtor(getSpoofFrameCanvas(source.videoWidth || 640, source.videoHeight || 480), safeInit);
                        }
                    } catch {}
                    return new OrigVideoFrameCtor(source, init);
                };
                WrappedVF.prototype = OrigVideoFrameCtor.prototype;
                try { Object.setPrototypeOf(WrappedVF, OrigVideoFrameCtor); } catch {}
                window.VideoFrame = WrappedVF;
                window.__umgVfHooked = true;
            }
        } catch {}

        // WebCodecs MediaStreamTrackProcessor（攔截新版 Chrome/Edge 直接從軌道讀幀的 AI 模型）
        try {
            if (typeof window.MediaStreamTrackProcessor === 'function' && typeof window.TransformStream === 'function' && !window.__umgMstpHooked) {
                const OrigMSTP = window.MediaStreamTrackProcessor;
                const WrappedMSTP = function (init) {
                    const inst = new OrigMSTP(init);
                    const track = init?.track;
                    if (track && track.kind === 'video' && !remoteVideoTrackIds.has(track.id) && (localVideoTrackIds.has(track.id) || track.readyState === 'live')) {
                        try {
                            const origReadable = inst.readable;
                            const VF = OrigVideoFrameCtor || window.VideoFrame;
                            if (origReadable && typeof origReadable.pipeThrough === 'function' && typeof VF === 'function') {
                                const transform = new TransformStream({
                                    transform(frame, controller) {
                                        try {
                                            if (shouldSpoofFaceCheck() && frame && typeof frame.close === 'function') {
                                                const fw = frame.displayWidth || frame.codedWidth || 640;
                                                const fh = frame.displayHeight || frame.codedHeight || 480;
                                                const spoofed = new VF(getSpoofFrameCanvas(fw, fh), { timestamp: frame.timestamp });
                                                frame.close();
                                                recordSpoofHit();
                                                controller.enqueue(spoofed);
                                                return;
                                            }
                                        } catch {}
                                        controller.enqueue(frame);
                                    }
                                });
                                const piped = origReadable.pipeThrough(transform);
                                Object.defineProperty(inst, 'readable', { get: () => piped, configurable: true });
                            }
                        } catch {}
                    }
                    return inst;
                };
                WrappedMSTP.prototype = OrigMSTP.prototype;
                try { Object.setPrototypeOf(WrappedMSTP, OrigMSTP); } catch {}
                window.MediaStreamTrackProcessor = WrappedMSTP;
                window.__umgMstpHooked = true;
            }
        } catch {}

        // ImageCapture.grabFrame
        try {
            if (typeof window.ImageCapture === 'function' && !window.__umgIcHooked) {
                const OrigIC = window.ImageCapture;
                const WrappedIC = function (track) {
                    const inst = new OrigIC(track);
                    inst.__umgTrack = track || null;
                    return inst;
                };
                WrappedIC.prototype = OrigIC.prototype;
                const origGrab = OrigIC.prototype.grabFrame;
                if (typeof origGrab === 'function') {
                    OrigIC.prototype.grabFrame = function (...args) {
                        try {
                            const tr = this.__umgTrack;
                            if (shouldSpoofFaceCheck() && tr && !remoteVideoTrackIds.has(tr.id) && origCreateImageBitmap) {
                                recordSpoofHit();
                                const st = tr.getSettings ? tr.getSettings() : {};
                                return origCreateImageBitmap(getSpoofFrameCanvas(st.width || 640, st.height || 480));
                            }
                        } catch {}
                        return origGrab.apply(this, args);
                    };
                }
                window.ImageCapture = WrappedIC;
                window.__umgIcHooked = true;
            }
        } catch {}

        // FaceDetector API
        try {
            if (typeof window.FaceDetector === 'function' && !window.__umgFdHooked) {
                const OrigFD = window.FaceDetector;
                window.FaceDetector = function (...args) {
                    const inst = new OrigFD(...args);
                    const origDetect = inst.detect.bind(inst);
                    inst.detect = async function (imgSource) {
                        if (!cfg.enabled || !cfg.spoofFaceCheck) return origDetect(imgSource);
                        recordSpoofHit();
                        const w = imgSource?.videoWidth || imgSource?.naturalWidth || imgSource?.width || 640;
                        const h = imgSource?.videoHeight || imgSource?.naturalHeight || imgSource?.height || 480;
                        return [{ boundingBox: new DOMRectReadOnly(w * 0.28, h * 0.16, w * 0.44, h * 0.56), landmarks: [] }];
                    };
                    return inst;
                };
                window.__umgFdHooked = true;
            }
        } catch {}
    }

    // ==================== 8. 警告／封禁監測與深度洗白重置 ====================
    function handleBanNoticeFromAnyFrame() {
        const now = Date.now();
        if (now - lastBanAlertTs < 10000) return;
        lastBanAlertTs = now;
        if (IS_TOP) showToast('⚠️ 偵測到封禁提醒：建議點「🛡️ 防護 → 深度洗白重置」並切換網路 IP', 4500);
    }

    function scanWarningsAndBans() {
        if (!document.body) return;
        document.querySelectorAll('div, section, aside').forEach((el) => {
            if (isOwnUiElement(el) || el.querySelector('video, canvas')) return;
            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed' && cs.position !== 'absolute') return;
            if ((parseInt(cs.zIndex, 10) || 0) < 5) return;

            const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!txt || txt.length > 320) return;

            if (BAN_ALERT_RE.test(txt)) {
                if (IS_TOP) handleBanNoticeFromAnyFrame();
                else notifyTop({ type: 'BAN_DETECTED' });
            }
            if (cfg.hideWarningModal && el.dataset.umgWarnHidden !== '1' && FACE_WARN_RE.test(txt)) {
                el.dataset.umgWarnHidden = '1';
                el.style.setProperty('display', 'none', 'important');
            }
        });
    }

    function restoreHiddenWarnings() {
        document.querySelectorAll('[data-umg-warn-hidden="1"]').forEach((el) => {
            el.style.removeProperty('display');
            delete el.dataset.umgWarnHidden;
        });
    }

    async function wipeOriginStorage() {
        try {
            const keepKeys = new Set([CFG_KEY, IMG_STORAGE_KEY]);
            Object.keys(localStorage).forEach((k) => { if (!keepKeys.has(k)) localStorage.removeItem(k); });
            sessionStorage.clear();
            document.cookie.split(';').forEach((c) => {
                const name = c.split('=')[0].trim();
                if (!name) return;
                document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
                document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=.${location.hostname.replace(/^www\./, '')}`;
            });
            if (window.indexedDB?.databases) {
                const dbs = await window.indexedDB.databases().catch(() => []);
                for (const db of dbs) { if (db?.name) try { window.indexedDB.deleteDatabase(db.name); } catch {} }
            }
            if (window.caches?.keys) {
                const keys = await window.caches.keys().catch(() => []);
                for (const k of keys) { try { await window.caches.delete(k); } catch {} }
            }
        } catch {}
    }

    async function deepResetIdentity() {
        if (!confirm('將清除本站 Cookies / LocalStorage / IndexedDB 並換發全新隨機裝置指紋（保留過檢人像圖與設定）後自動重整。\n確定執行嗎？')) return;
        cfg.fpSeed = Math.floor(Math.random() * 899999) + 100000;
        saveCfg();
        broadcastToIframes({ type: 'SYNC_CFG', cfg });
        broadcastToIframes({ type: 'CLEAR_LOCAL' });
        await wipeOriginStorage();
        showToast(`🧹 已洗白紀錄並換發新指紋 #${cfg.fpSeed}，重新整理中...`, 1800);
        setTimeout(() => location.reload(), 750);
    }

    // ==================== 9. 上傳過檢人像圖 / 循環短片 ====================
    function applyVideoBlobLocally(fileOrBlob) {
        if (!fileOrBlob) return;
        if (customVideoObjectUrl) try { URL.revokeObjectURL(customVideoObjectUrl); } catch {}
        customVideoObjectUrl = URL.createObjectURL(fileOrBlob);
        if (!customVideoEl) {
            customVideoEl = document.createElement('video');
            customVideoEl.muted = true;
            customVideoEl.loop = true;
            customVideoEl.playsInline = true;
            customVideoEl.autoplay = true;
            customVideoEl.dataset.umgInternal = '1';
        }
        customVideoReady = false;
        customVideoEl.onloadeddata = () => {
            customVideoReady = true;
            customVideoEl.play().catch(() => {});
            if (IS_TOP) updatePanelStatus();
        };
        customVideoEl.src = customVideoObjectUrl;
        customVideoEl.load();
        customVideoEl.play().catch(() => {});
        cfg.mode = 'video';
        saveCfg();
        applyLiveTrackSwitch(false, false);
    }

    function handleImageUpload(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => {
                const maxSide = 720;
                const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
                const cw = Math.max(160, Math.round(img.naturalWidth * scale));
                const ch = Math.max(160, Math.round(img.naturalHeight * scale));
                const tmp = document.createElement('canvas');
                tmp.width = cw;
                tmp.height = ch;
                tmp.dataset.umgInternal = '1';
                const tctx = tmp.getContext('2d');
                const fn = origDrawImage || CanvasRenderingContext2D.prototype.drawImage;
                fn.call(tctx, img, 0, 0, cw, ch);
                const compressed = tmp.toDataURL('image/jpeg', 0.86);

                saveImageDataUrl(compressed);
                loadFaceImageFromDataUrl(compressed);
                cfg.spoofFaceCheck = true;
                saveCfg();
                broadcastToIframes({ type: 'SYNC_ALL', cfg, imageDataUrl: compressed });
                syncPanelUI();
                showToast('✅ 已儲存過檢人像圖！真實鏡頭照常輸出，背景抽檢自動替換', 3000);
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    }

    function handleVideoUpload(file) {
        if (!file) return;
        applyVideoBlobLocally(file);
        broadcastToIframes({ type: 'SYNC_VIDEO_BLOB', blob: file });
        broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true });
        syncPanelUI();
        showToast('✅ 已切換為循環短片輸出', 2400);
    }

    // ==================== 10. 精簡四分頁懸浮面板 ====================
    const CSS = `
        #umg-panel, #umg-panel *, #umg-partner-badge, #umg-quick-skip-btn, #umg-learn-banner {
            box-sizing: border-box !important;
        }
        #umg-partner-badge {
            position: fixed !important;
            top: calc(10px + env(safe-area-inset-top, 0px));
            left: 10px;
            z-index: 2147483644 !important;
            padding: 5px 11px;
            border-radius: 999px;
            background: rgba(16, 18, 26, 0.9);
            border: 1.5px solid rgba(255, 255, 255, 0.22);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 12px;
            font-weight: 800;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
            display: none;
            align-items: center;
            gap: 6px;
            pointer-events: none;
            max-width: calc(100vw - 20px);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        #umg-partner-badge.show { display: inline-flex; }
        #umg-partner-badge.female {
            border-color: rgba(244, 114, 182, 0.95);
            background: rgba(131, 24, 67, 0.88);
            color: #fce7f3;
        }
        #umg-partner-badge.male {
            border-color: rgba(56, 189, 248, 0.95);
            background: rgba(12, 74, 110, 0.88);
            color: #e0f2fe;
        }

        #umg-quick-skip-btn {
            position: fixed !important;
            left: 12px;
            bottom: calc(18px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483645 !important;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 5px;
            padding: 11px 18px;
            border-radius: 999px;
            border: 1.5px solid rgba(255, 255, 255, 0.28);
            background: linear-gradient(135deg, #f59e0b, #ef4444);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 14.5px;
            font-weight: 900;
            box-shadow: 0 8px 24px rgba(239, 68, 68, 0.48);
            cursor: pointer;
            user-select: none;
            touch-action: none;
            transition: transform 0.1s ease;
        }
        #umg-quick-skip-btn:active { transform: scale(0.93); }
        #umg-quick-skip-btn.hidden { display: none !important; }

        #umg-learn-banner {
            position: fixed !important;
            top: calc(12px + env(safe-area-inset-top, 0px));
            left: 50%;
            transform: translateX(-50%);
            z-index: 2147483647 !important;
            padding: 9px 13px;
            border-radius: 12px;
            background: rgba(16, 18, 26, 0.97);
            border: 1.5px solid #f59e0b;
            color: #fff;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 12.5px;
            font-weight: 700;
            box-shadow: 0 8px 26px rgba(0, 0, 0, 0.78);
            display: none;
            align-items: center;
            gap: 10px;
            max-width: calc(100vw - 20px);
        }
        #umg-learn-banner.open { display: flex; }

        #umg-panel {
            position: fixed !important;
            right: 10px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483645 !important;
            width: min(306px, calc(100vw - 20px));
            border-radius: 15px;
            background: rgba(16, 18, 26, 0.96);
            border: 1.5px solid rgba(244, 63, 94, 0.72);
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.76);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 12px;
            overflow: hidden;
            user-select: none;
        }
        #umg-panel.collapsed {
            width: auto !important;
            border-radius: 999px;
        }
        #umg-panel.collapsed .umg-body { display: none !important; }
        .umg-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 7px 10px;
            background: linear-gradient(135deg, rgba(244, 63, 94, 0.3), rgba(192, 38, 211, 0.22));
            cursor: grab;
            touch-action: none;
            font-weight: 800;
            font-size: 12px;
        }
        .umg-head button { touch-action: manipulation; }
        .umg-body {
            padding: 8px 10px 10px;
            display: flex;
            flex-direction: column;
            gap: 7px;
        }
        .umg-status {
            padding: 5px 8px;
            border-radius: 8px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            font-size: 11px;
            font-weight: 700;
            color: #e2e8f0;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .umg-status.ok {
            background: rgba(34, 197, 94, 0.14);
            border-color: rgba(34, 197, 94, 0.45);
            color: #bbf7d0;
        }
        .umg-status.warn {
            background: rgba(245, 158, 11, 0.16);
            border-color: rgba(245, 158, 11, 0.5);
            color: #fde68a;
        }

        .umg-tabs {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 4px;
            padding: 3px;
            border-radius: 10px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.09);
        }
        .umg-tab-btn {
            padding: 5px 2px;
            border-radius: 7px;
            border: none;
            background: transparent;
            color: #9ca3af;
            font-size: 11px;
            font-weight: 800;
            cursor: pointer;
            transition: background 0.15s, color 0.15s;
            white-space: nowrap;
        }
        .umg-tab-btn.active {
            background: linear-gradient(135deg, rgba(244, 63, 94, 0.85), rgba(192, 38, 211, 0.85));
            color: #ffffff;
            box-shadow: 0 2px 8px rgba(244, 63, 94, 0.35);
        }
        .umg-pane {
            display: none;
            flex-direction: column;
            gap: 6px;
        }
        .umg-pane.active { display: flex; }

        .umg-sub-label {
            font-size: 11px;
            font-weight: 700;
            color: #94a3b8;
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-top: 2px;
        }
        .umg-grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 5px; }
        .umg-grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }

        .umg-btn {
            padding: 6px 6px;
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.06);
            color: #d1d5db;
            font-size: 11.5px;
            font-weight: 700;
            text-align: center;
            cursor: pointer;
            line-height: 1.25;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            transition: background 0.15s, border-color 0.15s, transform 0.1s;
        }
        .umg-btn:active { transform: scale(0.96); }
        .umg-btn.accent {
            background: linear-gradient(135deg, #f43f5e, #c026d3);
            border-color: transparent;
            color: #fff;
        }
        .umg-btn.skip-accent {
            background: linear-gradient(135deg, #f59e0b, #ef4444);
            border-color: transparent;
            color: #fff;
        }
        .umg-btn.danger {
            background: linear-gradient(135deg, #dc2626, #ea580c);
            border-color: transparent;
            color: #fff;
        }
        .umg-btn.on {
            background: rgba(244, 63, 94, 0.28);
            border-color: rgba(251, 113, 133, 0.85);
            color: #fff;
        }
        .umg-btn.on-male {
            background: rgba(56, 189, 248, 0.28);
            border-color: rgba(56, 189, 248, 0.88);
            color: #e0f2fe;
        }
        .umg-btn.on-geo {
            background: rgba(16, 185, 129, 0.28);
            border-color: rgba(52, 211, 153, 0.88);
            color: #d1fae5;
        }

        .umg-face-row {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 6px;
            border-radius: 10px;
            background: rgba(255, 255, 255, 0.04);
            border: 1px solid rgba(255, 255, 255, 0.1);
        }
        #umg-face-thumb {
            width: 40px;
            height: 40px;
            border-radius: 7px;
            object-fit: cover;
            background: #0b0d14;
            border: 1px solid rgba(255, 255, 255, 0.15);
            flex-shrink: 0;
        }
        .umg-face-info {
            flex: 1;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 2px;
        }
        .umg-face-title { font-size: 11.5px; font-weight: 800; color: #fff; }
        .umg-face-sub { font-size: 10.5px; color: #9ca3af; font-variant-numeric: tabular-nums; }

        #umg-toast {
            position: fixed !important;
            left: 50%;
            bottom: calc(28px + env(safe-area-inset-bottom, 0px));
            transform: translateX(-50%);
            z-index: 2147483647 !important;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(16, 18, 26, 0.96);
            border: 1px solid rgba(244, 63, 94, 0.8);
            color: #fff;
            font-size: 12.5px;
            font-weight: 700;
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.18s ease;
            max-width: calc(100vw - 24px);
            text-align: center;
        }
        #umg-toast.show { opacity: 1; }
    `;

    function injectStyles() {
        if (!IS_TOP || document.getElementById('umg-style')) return;
        const st = document.createElement('style');
        st.id = 'umg-style';
        st.textContent = CSS;
        (document.head || document.documentElement).appendChild(st);
    }

    function showToast(msg, duration = 2600) {
        if (!IS_TOP || !document.body) return;
        let el = document.getElementById('umg-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'umg-toast';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), duration);
    }

    function formatPartnerLocationText() {
        if (!partnerState.connected) return '待機中';
        if (partnerState.geoStatus === 'loading') return '⏳ 查詢地區中';
        if (partnerState.geoStatus === 'relay') return '🔒 中轉節點';
        if (partnerState.geoStatus === 'error') return '⚠️ 地區受限';
        if (partnerState.countryCode) {
            const flag = COUNTRY_FLAGS[partnerState.countryCode] || '🌍';
            const cName = partnerState.countryName || partnerState.countryCode;
            const cityPart = partnerState.cityZh ? ` ${partnerState.cityZh}` : (partnerState.city ? ` ${partnerState.city}` : '');
            const langSet = new Set(partnerState.langs || []);
            if (partnerState.chatLang) langSet.add(partnerState.chatLang);
            const langStr = Array.from(langSet).map((l) => LANG_LABELS[l] || l).slice(0, 2).join('/');
            return `${flag} ${cName}${cityPart}${langStr ? ` · ${langStr}` : ''}`;
        }
        return '🔍 等待連線資訊';
    }

    function updatePartnerBadgeUI() {
        if (!IS_TOP) return;
        let badge = document.getElementById('umg-partner-badge');
        if (!badge && document.body) {
            badge = document.createElement('div');
            badge.id = 'umg-partner-badge';
            document.body.appendChild(badge);
        }
        const liveLine = document.getElementById('umg-filter-live');

        let genderText = '待機';
        if (partnerState.connected) {
            if (partnerState.gender === 'female') genderText = `♀️ 女 ${partnerState.prob || ''}%`;
            else if (partnerState.gender === 'male') genderText = `♂️ 男 ${partnerState.prob || ''}%`;
            else if (cfg.aiGenderDetect) {
                if (partnerState.aiStatus === 'loading') genderText = '⏳ AI載入';
                else if (partnerState.aiStatus === 'error') genderText = '⚠️ AI受限';
                else genderText = '🔍 AI辨識中';
            } else {
                genderText = '👤 已連線';
            }
        } else if (cfg.aiGenderDetect && partnerState.aiStatus === 'ready') {
            genderText = 'AI就緒';
        }

        const locText = formatPartnerLocationText();
        if (liveLine) liveLine.textContent = `${genderText} ｜ ${locText}`;

        if (badge) {
            badge.classList.remove('show', 'female', 'male');
            if (cfg.showPartnerBadge && partnerState.connected) {
                badge.classList.add('show');
                if (partnerState.gender === 'female') badge.classList.add('female');
                else if (partnerState.gender === 'male') badge.classList.add('male');
                badge.textContent = `${genderText} ｜ ${locText}`;
            }
        }
    }

    function updatePanelStatus() {
        if (!IS_TOP) return;
        const box = document.getElementById('umg-status');
        const thumb = document.getElementById('umg-face-thumb');
        const faceTitle = document.getElementById('umg-face-title');

        if (thumb) {
            if (savedImageDataUrl) {
                thumb.src = savedImageDataUrl;
                thumb.style.display = 'block';
            } else {
                thumb.style.display = 'none';
            }
        }
        if (faceTitle) {
            faceTitle.textContent = faceImgReady ? '✅ 已設定過檢人像圖' : '❌ 尚未選過檢人像圖';
        }
        if (!box) return;

        const camName = cfg.facingMode === 'environment' ? '後鏡' : '前鏡';
        if (cfg.mode === 'real') {
            if (cfg.spoofFaceCheck && faceImgReady) {
                box.className = 'umg-status ok';
                box.textContent = `🟢 真實${camName} · 過檢攔截 ${spoofHitCount} 次`;
            } else {
                box.className = 'umg-status warn';
                box.textContent = `⚠️ 尚未選過檢圖！請切「🛡️防護」選一張正臉圖`;
            }
        } else if (cfg.mode === 'blur') {
            box.className = 'umg-status ok';
            box.textContent = '🌫️ 霧化保護中（可至「📷鏡頭」切回真實鏡頭）';
        } else if (cfg.mode === 'image') {
            box.className = faceImgReady ? 'umg-status ok' : 'umg-status warn';
            box.textContent = autoFaceSwitched
                ? '⚡ 配對過檢中（連上對象後自動切回真鏡）'
                : (faceImgReady ? '🛡️ 安全人像保護中' : '⚠️ 尚未選擇人像圖');
        } else if (cfg.mode === 'video') {
            box.className = customVideoReady ? 'umg-status ok' : 'umg-status warn';
            box.textContent = customVideoReady ? '🎞️ 循環短片輸出中' : '⚠️ 尚未選擇短片';
        }
    }

    function switchTab(tabKey) {
        cfg.activeTab = ['skip', 'filter', 'cam', 'shield'].includes(tabKey) ? tabKey : 'skip';
        saveCfg();
        const panel = document.getElementById('umg-panel');
        if (!panel) return;
        panel.querySelectorAll('.umg-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === cfg.activeTab));
        panel.querySelectorAll('.umg-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === cfg.activeTab));
    }

    function syncPanelUI() {
        if (!IS_TOP) return;
        const panel = document.getElementById('umg-panel');
        if (!panel) return;

        panel.querySelectorAll('.umg-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === cfg.activeTab));
        panel.querySelectorAll('.umg-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === cfg.activeTab));

        panel.querySelectorAll('[data-mode]').forEach((btn) => {
            btn.classList.toggle('on', btn.dataset.mode === cfg.mode);
        });

        panel.querySelectorAll('[data-gender]').forEach((btn) => {
            const g = btn.dataset.gender;
            btn.classList.toggle('on', g === cfg.targetGender && g !== 'male');
            btn.classList.toggle('on-male', g === cfg.targetGender && g === 'male');
        });

        panel.querySelectorAll('[data-lang]').forEach((btn) => {
            const l = btn.dataset.lang;
            const active = l === 'all' ? cfg.targetLanguages.length === 0 : cfg.targetLanguages.includes(l);
            btn.classList.toggle('on-geo', active);
        });

        panel.querySelectorAll('[data-country]').forEach((btn) => {
            const codes = btn.dataset.country.split(',');
            const active = codes[0] === 'ALL' ? cfg.targetCountries.length === 0 : codes.every((c) => cfg.targetCountries.includes(c));
            btn.classList.toggle('on-geo', active);
        });

        const customCountryBtn = panel.querySelector('#umg-btn-custom-country');
        if (customCountryBtn) {
            const presetCodes = new Set(['TW', 'HK', 'MO', 'JP', 'KR', 'US', 'CA']);
            const hasCustom = cfg.targetCountries.some((c) => !presetCodes.has(c));
            customCountryBtn.classList.toggle('on-geo', hasCustom);
            customCountryBtn.textContent = cfg.targetCountries.length > 0 ? `✏️ 國:${cfg.targetCountries.join('/')}` : '✏️ 自訂國家';
        }

        const cityBtn = panel.querySelector('#umg-btn-city');
        if (cityBtn) {
            cityBtn.classList.toggle('on-geo', cfg.targetCities.length > 0);
            cityBtn.textContent = cfg.targetCities.length > 0 ? `🏙️ ${cfg.targetCities.join('/')}` : '🏙️ 城市：不限';
        }

        const tapBtn = panel.querySelector('#umg-opt-tapcount');
        if (tapBtn) {
            tapBtn.textContent = cfg.skipTapCount === 3 ? '🔢 連點：3下' : '🔢 連點：2下';
            tapBtn.classList.toggle('on', true);
        }

        const bindBtn = panel.querySelector('#umg-btn-bind-skip');
        if (bindBtn) {
            bindBtn.classList.toggle('on-geo', Boolean(cfg.customSkipTarget));
            bindBtn.textContent = cfg.customSkipTarget
                ? `🎯 已綁定(${cfg.customSkipTarget.sampleText || '點重綁'})`
                : '🎯 綁定原跳過鈕';
        }

        panel.querySelector('#umg-opt-geoskip')?.classList.toggle('on-geo', cfg.autoSkipGeoLang);
        panel.querySelector('#umg-opt-aigender')?.classList.toggle('on', cfg.aiGenderDetect);
        panel.querySelector('#umg-opt-autoskip')?.classList.toggle('on', cfg.autoSkipGender);
        panel.querySelector('#umg-opt-quickbtn')?.classList.toggle('on', cfg.showQuickSkipBtn);
        panel.querySelector('#umg-opt-escskip')?.classList.toggle('on', cfg.singleEscSkip);
        panel.querySelector('#umg-opt-autonext')?.classList.toggle('on', cfg.autoNextOnDisconnect);
        panel.querySelector('#umg-opt-mirror')?.classList.toggle('on', cfg.mirrorOutput);
        panel.querySelector('#umg-opt-spoof')?.classList.toggle('on', cfg.spoofFaceCheck);
        panel.querySelector('#umg-opt-autofacematch')?.classList.toggle('on-geo', cfg.autoFaceDuringMatch);
        panel.querySelector('#umg-opt-fp')?.classList.toggle('on', cfg.antiFingerprint);
        panel.querySelector('#umg-opt-hidewarn')?.classList.toggle('on', cfg.hideWarningModal);
        panel.querySelector('#umg-opt-badge')?.classList.toggle('on', cfg.showPartnerBadge);

        const facingBtn = panel.querySelector('#umg-btn-facing');
        if (facingBtn) {
            facingBtn.textContent = cfg.facingMode === 'environment' ? '🔄 切前鏡 (現後)' : '🔄 切後鏡 (現前)';
            facingBtn.classList.toggle('on', cfg.facingMode === 'environment');
        }

        const floatSkip = document.getElementById('umg-quick-skip-btn');
        if (floatSkip && !learningSkipMode) {
            floatSkip.classList.toggle('hidden', !cfg.showQuickSkipBtn);
        }

        updatePanelStatus();
        updatePartnerBadgeUI();
    }

    function createQuickSkipButton() {
        if (!IS_TOP || !document.body || document.getElementById('umg-quick-skip-btn')) return;

        const btn = document.createElement('button');
        btn.id = 'umg-quick-skip-btn';
        btn.type = 'button';
        btn.title = '一鍵跳過（可按住拖曳移動位置）';
        btn.textContent = '⚡ 跳過';
        if (!cfg.showQuickSkipBtn) btn.classList.add('hidden');
        document.body.appendChild(btn);

        let dragging = false, moved = false, sx = 0, sy = 0, ol = 0, ot = 0;

        btn.addEventListener('pointerdown', (e) => {
            const r = btn.getBoundingClientRect();
            dragging = true; moved = false;
            sx = e.clientX; sy = e.clientY; ol = r.left; ot = r.top;
            try { btn.setPointerCapture(e.pointerId); } catch {}
        });
        btn.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - sx;
            const dy = e.clientY - sy;
            if (!moved && Math.hypot(dx, dy) > 14) moved = true;
            if (moved) {
                const r = btn.getBoundingClientRect();
                const nl = Math.max(8, Math.min(ol + dx, window.innerWidth - r.width - 8));
                const nt = Math.max(8, Math.min(ot + dy, window.innerHeight - r.height - 8));
                btn.style.right = 'auto';
                btn.style.bottom = 'auto';
                btn.style.left = `${nl}px`;
                btn.style.top = `${nt}px`;
            }
        });
        btn.addEventListener('pointerup', () => {
            if (!dragging) return;
            dragging = false;
            if (!moved) performOneTapSkip(true);
        });
        btn.addEventListener('pointercancel', () => { dragging = false; });
    }

    function createPanel() {
        if (!IS_TOP || !document.body || document.getElementById('umg-panel')) return;

        createQuickSkipButton();

        const panel = document.createElement('div');
        panel.id = 'umg-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        panel.innerHTML = `
            <div class="umg-head" id="umg-head">
                <span>🛡️ Umingle</span>
                <div style="display:flex;align-items:center;gap:4px;">
                    <button type="button" id="umg-btn-mini-skip" class="umg-btn skip-accent" style="padding:3px 8px;font-size:11px;">⚡跳過</button>
                    <button type="button" id="umg-btn-mini-panic" class="umg-btn danger" style="padding:3px 7px;font-size:11px;" title="一鍵緊急遮臉">🚨</button>
                    <button type="button" id="umg-btn-collapse" class="umg-btn" style="padding:3px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="umg-body">
                <div id="umg-status" class="umg-status">準備就緒</div>

                <div class="umg-tabs">
                    <button type="button" class="umg-tab-btn" data-tab="skip">⚡ 跳過</button>
                    <button type="button" class="umg-tab-btn" data-tab="filter">🌍 篩選</button>
                    <button type="button" class="umg-tab-btn" data-tab="cam">📷 鏡頭</button>
                    <button type="button" class="umg-tab-btn" data-tab="shield">🛡️ 防護</button>
                </div>

                <!-- 分頁 1：跳過與快捷 -->
                <div class="umg-pane" data-pane="skip">
                    <div class="umg-grid-2">
                        <button type="button" id="umg-btn-quick-skip" class="umg-btn skip-accent" style="padding:8px;">⚡ 一鍵跳過</button>
                        <button type="button" id="umg-btn-panic-next" class="umg-btn danger" style="padding:8px;">🚨 遮臉＋跳</button>
                    </div>
                    <button type="button" id="umg-btn-bind-skip" class="umg-btn">🎯 綁定原跳過鈕</button>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-opt-quickbtn" class="umg-btn">🔘 左下跳過鈕</button>
                        <button type="button" id="umg-opt-tapcount" class="umg-btn">🔢 連點：2下</button>
                        <button type="button" id="umg-opt-escskip" class="umg-btn">⌨️ 單按 Esc</button>
                        <button type="button" id="umg-opt-autonext" class="umg-btn">🔁 斷線自動下</button>
                    </div>
                </div>

                <!-- 分頁 2：對方語言 / 國家 / 城市 / 性別篩選 -->
                <div class="umg-pane" data-pane="filter">
                    <div id="umg-filter-live" style="font-size:11px;color:#6ee7b7;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">待機中</div>
                    <div class="umg-sub-label"><span>🤖 AI 性別篩選</span></div>
                    <div class="umg-grid-3">
                        <button type="button" class="umg-btn" data-gender="all">全部</button>
                        <button type="button" class="umg-btn" data-gender="female">♀️ 只看女</button>
                        <button type="button" class="umg-btn" data-gender="male">♂️ 只看男</button>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-opt-aigender" class="umg-btn">🤖 AI 辨識</button>
                        <button type="button" id="umg-opt-autoskip" class="umg-btn">⏭ 性別自動跳</button>
                    </div>

                    <div class="umg-sub-label"><span>🗣️ 語言篩選（可複選）</span></div>
                    <div class="umg-grid-3">
                        <button type="button" class="umg-btn" data-lang="all">不限語</button>
                        <button type="button" class="umg-btn" data-lang="zh">中文</button>
                        <button type="button" class="umg-btn" data-lang="en">英文</button>
                        <button type="button" class="umg-btn" data-lang="ja">日文</button>
                        <button type="button" class="umg-btn" data-lang="ko">韓文</button>
                        <button type="button" class="umg-btn" data-lang="sea">東南亞</button>
                    </div>

                    <div class="umg-sub-label"><span>🌍 國家與城市篩選</span></div>
                    <div class="umg-grid-3">
                        <button type="button" class="umg-btn" data-country="ALL">不限國</button>
                        <button type="button" class="umg-btn" data-country="TW">🇹🇼 台灣</button>
                        <button type="button" class="umg-btn" data-country="HK,MO">🇭🇰 港澳</button>
                        <button type="button" class="umg-btn" data-country="JP">🇯🇵 日本</button>
                        <button type="button" class="umg-btn" data-country="KR">🇰🇷 韓國</button>
                        <button type="button" class="umg-btn" data-country="US,CA">🇺🇸 美加</button>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-btn-custom-country" class="umg-btn">✏️ 自訂國家</button>
                        <button type="button" id="umg-btn-city" class="umg-btn">🏙️ 城市：不限</button>
                    </div>
                    <button type="button" id="umg-opt-geoskip" class="umg-btn">⏭ 語言 / 國家 / 城市不符自動跳</button>
                </div>

                <!-- 分頁 3：鏡頭與畫面模式 -->
                <div class="umg-pane" data-pane="cam">
                    <div class="umg-grid-2">
                        <button type="button" class="umg-btn" data-mode="real">📷 我的真實鏡頭</button>
                        <button type="button" id="umg-btn-facing" class="umg-btn">🔄 切後鏡 (現前)</button>
                        <button type="button" id="umg-btn-cycle-cam" class="umg-btn">🔁 輪切下一顆</button>
                        <button type="button" class="umg-btn" data-mode="blur">🌫️ 霧化真實鏡</button>
                        <button type="button" class="umg-btn" data-mode="image">🖼️ 暫切人像圖</button>
                        <button type="button" id="umg-btn-pick-vid" class="umg-btn">🎞️ 選循環短片</button>
                    </div>
                    <button type="button" id="umg-opt-mirror" class="umg-btn">🪞 畫面左右鏡像</button>
                </div>

                <!-- 分頁 4：過檢與防封防護 -->
                <div class="umg-pane" data-pane="shield">
                    <div class="umg-face-row">
                        <img id="umg-face-thumb" src="" alt="" style="display:none;" />
                        <div class="umg-face-info">
                            <div id="umg-face-title" class="umg-face-title">❌ 尚未選過檢人像圖</div>
                            <div id="umg-hit-count" class="umg-face-sub">🛡️ 背景過檢攔截：0 次</div>
                        </div>
                        <button type="button" id="umg-btn-pick-img" class="umg-btn accent" style="padding:6px 9px;">🖼️ 選圖</button>
                    </div>
                    <button type="button" id="umg-opt-autofacematch" class="umg-btn" title="伺服器端檢查時開啟：配對等待送人像圖，連上對方後自動切回真實鏡頭">⚡ 配對送人像→連上自動切回真鏡</button>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-opt-spoof" class="umg-btn">🕵️ 背景過檢</button>
                        <button type="button" id="umg-opt-fp" class="umg-btn">🎭 指紋偽裝</button>
                        <button type="button" id="umg-opt-hidewarn" class="umg-btn">🙈 藏警告框</button>
                        <button type="button" id="umg-opt-badge" class="umg-btn">🏷️ 左上資訊</button>
                    </div>
                    <button type="button" id="umg-btn-reset" class="umg-btn">🧹 深度洗白紀錄＋換新指紋</button>
                </div>

                <input type="file" id="umg-file-img" accept="image/*" style="display:none" />
                <input type="file" id="umg-file-vid" accept="video/*" style="display:none" />
            </div>
        `;
        document.body.appendChild(panel);

        const head = panel.querySelector('#umg-head');
        let dragging = false, sx = 0, sy = 0, ol = 0, ot = 0;
        head.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button')) return;
            const r = panel.getBoundingClientRect();
            dragging = true; sx = e.clientX; sy = e.clientY; ol = r.left; ot = r.top;
            try { head.setPointerCapture(e.pointerId); } catch {}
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

        panel.querySelectorAll('.umg-tab-btn').forEach((btn) => {
            btn.addEventListener('click', () => switchTab(btn.dataset.tab));
        });

        panel.querySelector('#umg-btn-collapse').addEventListener('click', () => {
            cfg.panelCollapsed = !cfg.panelCollapsed;
            saveCfg();
            panel.classList.toggle('collapsed', cfg.panelCollapsed);
            panel.querySelector('#umg-btn-collapse').textContent = cfg.panelCollapsed ? '展開' : '收合';
        });

        panel.querySelector('#umg-btn-quick-skip').addEventListener('click', () => performOneTapSkip(true));
        panel.querySelector('#umg-btn-mini-skip').addEventListener('click', (e) => {
            e.stopPropagation();
            performOneTapSkip(true);
        });
        panel.querySelector('#umg-btn-mini-panic').addEventListener('click', (e) => {
            e.stopPropagation();
            triggerPanicShield(false);
        });
        panel.querySelector('#umg-btn-panic-next').addEventListener('click', () => triggerPanicShield(true));

        const imgInput = panel.querySelector('#umg-file-img');
        const vidInput = panel.querySelector('#umg-file-vid');
        panel.querySelector('#umg-btn-pick-img').addEventListener('click', () => imgInput.click());
        panel.querySelector('#umg-btn-pick-vid').addEventListener('click', () => vidInput.click());
        imgInput.addEventListener('change', (e) => { if (e.target.files?.[0]) handleImageUpload(e.target.files[0]); e.target.value = ''; });
        vidInput.addEventListener('change', (e) => { if (e.target.files?.[0]) handleVideoUpload(e.target.files[0]); e.target.value = ''; });

        panel.querySelector('#umg-btn-bind-skip').addEventListener('click', () => {
            if (cfg.customSkipTarget) {
                if (confirm(`目前已綁定跳過按鈕「${cfg.customSkipTarget.sampleText || '指定位置'}」。\n要重新綁定嗎？`)) {
                    cfg.customSkipTarget = null;
                    saveCfg();
                    broadcastToIframes({ type: 'SYNC_CFG', cfg });
                    startBindSkipButton();
                }
            } else {
                startBindSkipButton();
            }
        });

        panel.querySelector('#umg-opt-tapcount').addEventListener('click', () => {
            cfg.skipTapCount = cfg.skipTapCount === 2 ? 3 : 2;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            showToast(cfg.skipTapCount === 3 ? '🔢 切換為 3 連點模式（停止→確認→新配對）' : '🔢 切換為 2 連點模式（停止→確認）');
        });

        panel.querySelector('#umg-opt-quickbtn').addEventListener('click', () => {
            cfg.showQuickSkipBtn = !cfg.showQuickSkipBtn;
            saveCfg();
            syncPanelUI();
        });

        panel.querySelector('#umg-opt-escskip').addEventListener('click', () => {
            cfg.singleEscSkip = !cfg.singleEscSkip;
            saveCfg();
            syncPanelUI();
            showToast(cfg.singleEscSkip ? '⌨️ 按一次 Esc 直接跳過已開啟' : '已關閉單按 Esc 跳過');
        });

        panel.querySelector('#umg-opt-autonext').addEventListener('click', () => {
            cfg.autoNextOnDisconnect = !cfg.autoNextOnDisconnect;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelectorAll('[data-lang]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const l = btn.dataset.lang;
                if (l === 'all') cfg.targetLanguages = [];
                else {
                    const idx = cfg.targetLanguages.indexOf(l);
                    if (idx >= 0) cfg.targetLanguages.splice(idx, 1);
                    else cfg.targetLanguages.push(l);
                }
                if (hasActiveGeoOrLangFilters()) cfg.autoSkipGeoLang = true;
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg });
            });
        });

        panel.querySelectorAll('[data-country]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const codes = btn.dataset.country.split(',');
                if (codes[0] === 'ALL') cfg.targetCountries = [];
                else {
                    const allSelected = codes.every((c) => cfg.targetCountries.includes(c));
                    if (allSelected) cfg.targetCountries = cfg.targetCountries.filter((c) => !codes.includes(c));
                    else codes.forEach((c) => { if (!cfg.targetCountries.includes(c)) cfg.targetCountries.push(c); });
                }
                if (hasActiveGeoOrLangFilters()) cfg.autoSkipGeoLang = true;
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg });
            });
        });

        panel.querySelector('#umg-btn-custom-country').addEventListener('click', () => {
            const raw = prompt('輸入國家代碼或名稱（逗號分隔，清空不限）\n例：TW, JP, SG, 英國', cfg.targetCountries.join(', '));
            if (raw === null) return;
            cfg.targetCountries = raw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean).map((s) => (s.length === 2 ? s.toUpperCase() : s));
            if (hasActiveGeoOrLangFilters()) cfg.autoSkipGeoLang = true;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelector('#umg-btn-city').addEventListener('click', () => {
            const raw = prompt('輸入城市或縣市（中英文皆可，逗號分隔，清空不限）\n例：台北, 台中, 高雄, 東京', cfg.targetCities.join(', '));
            if (raw === null) return;
            cfg.targetCities = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
            if (hasActiveGeoOrLangFilters()) cfg.autoSkipGeoLang = true;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelector('#umg-opt-geoskip').addEventListener('click', () => {
            cfg.autoSkipGeoLang = !cfg.autoSkipGeoLang;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelectorAll('[data-gender]').forEach((btn) => {
            btn.addEventListener('click', () => {
                cfg.targetGender = btn.dataset.gender;
                if (cfg.targetGender !== 'all') {
                    cfg.aiGenderDetect = true;
                    cfg.autoSkipGender = true;
                    ensureAiModelsLoaded();
                }
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg });
            });
        });

        panel.querySelector('#umg-opt-aigender').addEventListener('click', () => {
            cfg.aiGenderDetect = !cfg.aiGenderDetect;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            if (cfg.aiGenderDetect) ensureAiModelsLoaded();
        });

        panel.querySelector('#umg-opt-autoskip').addEventListener('click', () => {
            cfg.autoSkipGender = !cfg.autoSkipGender;
            if (cfg.autoSkipGender && cfg.targetGender === 'all') {
                cfg.targetGender = 'female';
                cfg.aiGenderDetect = true;
                ensureAiModelsLoaded();
            }
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelectorAll('[data-mode]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const nextMode = btn.dataset.mode;
                if (nextMode === 'image' && !faceImgReady) {
                    showToast('💡 請先選一張人像圖');
                    imgInput.click();
                    return;
                }
                autoFaceSwitched = false;
                clearTimeout(autoRestoreRealTimer);
                cfg.mode = nextMode;
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
                await applyLiveTrackSwitch(false, false);
            });
        });

        panel.querySelector('#umg-btn-facing').addEventListener('click', async () => {
            autoFaceSwitched = false;
            clearTimeout(autoRestoreRealTimer);
            cfg.facingMode = cfg.facingMode === 'user' ? 'environment' : 'user';
            cfg.mode = 'real';
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: true, cycleNextCam: false });
            await applyLiveTrackSwitch(true, false);
        });

        panel.querySelector('#umg-btn-cycle-cam').addEventListener('click', async () => {
            autoFaceSwitched = false;
            clearTimeout(autoRestoreRealTimer);
            cfg.mode = 'real';
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: true, cycleNextCam: true });
            await applyLiveTrackSwitch(true, true);
        });

        panel.querySelector('#umg-opt-mirror').addEventListener('click', () => {
            cfg.mirrorOutput = !cfg.mirrorOutput;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelector('#umg-opt-autofacematch').addEventListener('click', () => {
            if (!cfg.autoFaceDuringMatch && !faceImgReady) {
                showToast('💡 請先點上方「🖼️ 選圖」存一張正臉圖');
                imgInput.click();
                return;
            }
            cfg.autoFaceDuringMatch = !cfg.autoFaceDuringMatch;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            if (cfg.autoFaceDuringMatch && !partnerState.connected) {
                maybeSwitchAutoFaceForMatching(false);
            } else if (!cfg.autoFaceDuringMatch && autoFaceSwitched) {
                autoFaceSwitched = false;
                cfg.mode = 'real';
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
                applyLiveTrackSwitch(false, false);
            }
            showToast(cfg.autoFaceDuringMatch ? '⚡ 已開啟：配對時送人像，連上自動切回真實鏡頭' : '已關閉配對自動切換');
        });

        panel.querySelector('#umg-opt-spoof').addEventListener('click', () => {
            cfg.spoofFaceCheck = !cfg.spoofFaceCheck;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelector('#umg-opt-fp').addEventListener('click', () => {
            cfg.antiFingerprint = !cfg.antiFingerprint;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelector('#umg-opt-hidewarn').addEventListener('click', () => {
            cfg.hideWarningModal = !cfg.hideWarningModal;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            if (cfg.hideWarningModal) scanWarningsAndBans();
            else restoreHiddenWarnings();
        });

        panel.querySelector('#umg-opt-badge').addEventListener('click', () => {
            cfg.showPartnerBadge = !cfg.showPartnerBadge;
            saveCfg();
            syncPanelUI();
        });

        panel.querySelector('#umg-btn-reset').addEventListener('click', deepResetIdentity);

        syncPanelUI();
    }

    function installKeyboardShortcuts() {
        window.addEventListener('keydown', (e) => {
            if (isDispatchingSyntheticEsc) return;
            if (learningSkipMode) {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    if (IS_TOP) finishBindModeUI('已取消綁定');
                }
                return;
            }
            if (e.key === 'Escape' && cfg.singleEscSkip) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                performOneTapSkip(true);
                return;
            }
            const activeTag = document.activeElement?.tagName;
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag) || document.activeElement?.isContentEditable) return;
            if (e.key === 'ArrowRight') {
                e.preventDefault();
                performOneTapSkip(true);
            } else if (e.shiftKey && e.key.toLowerCase() === 'x') {
                e.preventDefault();
                triggerPanicShield(false);
            }
        }, true);
    }

    // ==================== 11. 啟動 ====================
    installAntiFingerprintHooks();
    installMediaAndFaceHooks();
    setupFrameBridge();
    installKeyboardShortcuts();

    function ensureUiMounted() {
        if (!IS_TOP || !document.body) return;
        if (!document.getElementById('umg-style')) injectStyles();
        if (!document.getElementById('umg-panel')) createPanel();
        if (!document.getElementById('umg-quick-skip-btn')) createQuickSkipButton();
    }

    function boot() {
        if (!document.body) {
            setTimeout(boot, 50);
            return;
        }
        ensureUiMounted();
        if (cfg.aiGenderDetect) {
            setTimeout(() => ensureAiModelsLoaded(), 1200);
        }
        setInterval(() => {
            ensureUiMounted();
            scanWarningsAndBans();
            runPartnerInspectionTick();
        }, 850);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
