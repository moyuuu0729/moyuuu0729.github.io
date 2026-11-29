// ==UserScript==
// @name         Umingle 鏡頭助手：保留真實鏡頭 / 跳過人臉偵測 / 防封鎖保護
// @namespace    https://umingle.com/
// @version      1.2.0
// @description  針對 umingle.com/video/ 打造：保留真實鏡頭與前後鏡切換、一鍵快捷跳過（免按兩次＋Esc單鍵跳過）、本地 AI 看畫面辨識對方性別並自動跳過、背景全通道攔截人臉偵測、緊急遮臉護盾與防封洗白。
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
        targetGender: 'all', // 'all' | 'female' | 'male'
        aiGenderDetect: true, // 本地 AI 畫面辨識對方性別
        autoSkipGender: false, // 辨識到不符性別自動一鍵跳過
        showPartnerBadge: true, // 左上角顯示對方性別浮標
        showQuickSkipBtn: true, // 左下角常駐「⚡ 跳過」快捷按鈕
        singleEscSkip: true, // 按一次 Esc 直接跳過
        autoNextOnDisconnect: false, // 對方斷線自動點下一位
        customSkipSelector: '', // 手動綁定的跳過按鈕選擇器
        spoofFaceCheck: true,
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

    const CONFIRM_BTN_RE = /^(?:really\??|confirm\??|sure\??|are you sure\??|yes|確定\??|确定\??|再按一次|確認\??)$/i;
    const START_BTN_RE = /^(?:new|new chat|start|next|find|開始|开始|下一個|下一个|重新開始|重新开始|換下一個|换下一个|繼續|继续)$/i;
    const STOP_BTN_RE = /^(?:stop|disconnect|end|leave|skip|next|停止|斷開|断开|跳過|跳过|下一個|下一个)$/i;
    const WAITING_BTN_RE = /(?:searching|looking|connecting|waiting|matching|配對中|匹配中|尋找中|寻找中|連線中|连接中)/i;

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

    // 本機鏡頭與連線追蹤
    const localVideoTrackIds = new Set();
    const localRealTracks = new Set();
    const activePeers = new Set();
    let currentRealStream = null;
    let activeCameraLabel = '';
    let isSwitchingCamera = false;

    // 對方性別與 AI 辨識狀態
    let partnerState = {
        connected: false,
        gender: 'unknown', // 'female' | 'male' | 'unknown'
        prob: 0,
        country: '',
        source: '', // 'ws' | 'ai' | 'dom'
        aiStatus: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        updatedAt: 0
    };
    let lastRemoteStreamKey = '';
    let hadActiveRemoteSession = false;
    let aiLoadState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
    let aiLoadPromise = null;
    let aiDetectBusy = false;
    let aiGenderVotes = [];
    let aiCanvas = null;
    let aiCtx = null;
    let lastAutoSkipTs = 0;

    // 一鍵跳過與按鈕綁定狀態
    let skipInProgress = false;
    let isDispatchingSyntheticEsc = false;
    let learningSkipMode = false;

    // 過檢人像圖與本地短片
    let faceImgEl = null;
    let faceImgReady = false;
    let customVideoEl = null;
    let customVideoReady = false;
    let customVideoObjectUrl = '';

    // 背景過檢專用畫布
    let spoofCanvas = null;
    let spoofCtx = null;
    let lastSpoofDrawTs = 0;
    let spoofHitCount = 0;
    let lastHitUiTs = 0;

    // 虛擬濾鏡／替身輸出畫布
    const VCAM_W = 640;
    const VCAM_H = 480;
    let vcamCanvas = null;
    let vcamCtx = null;
    let vcamStream = null;
    let vcamSourceVideo = null;
    let vcamIntervalId = null;

    let lastBanAlertTs = 0;
    let toastTimer = null;

    function loadCfg() {
        try {
            const raw = localStorage.getItem(CFG_KEY);
            return Object.assign({}, DEFAULT_CFG, raw ? JSON.parse(raw) : {});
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

    // ==================== 1. 主視窗 <-> iframe 單一面板同步橋接 ====================
    function broadcastToIframes(payload) {
        if (!IS_TOP) return;
        const msg = Object.assign({ __umg: MSG_TAG }, payload);
        document.querySelectorAll('iframe').forEach((fr) => {
            try {
                fr.contentWindow?.postMessage(msg, '*');
            } catch {}
        });
    }

    function notifyTop(payload) {
        if (IS_TOP) return;
        try {
            window.top?.postMessage(Object.assign({ __umg: MSG_TAG }, payload), '*');
        } catch {}
    }

    function setupFrameBridge() {
        window.addEventListener('message', (e) => {
            const data = e.data;
            if (!data || data.__umg !== MSG_TAG) return;

            if (IS_TOP) {
                if (data.type === 'CHILD_READY') {
                    try {
                        e.source?.postMessage({
                            __umg: MSG_TAG,
                            type: 'SYNC_ALL',
                            cfg,
                            imageDataUrl: savedImageDataUrl
                        }, '*');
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
            } else if (data.type === 'CLEAR_LOCAL') {
                wipeOriginStorage();
            }
        });

        if (!IS_TOP) {
            notifyTop({ type: 'CHILD_READY' });
            window.addEventListener('DOMContentLoaded', () => notifyTop({ type: 'CHILD_READY' }), { once: true });
        }
    }

    // ==================== 2. ⚡ 一鍵快捷跳過引擎（自動處理 停止 → 確認 → 下一位） ====================
    function isBtnVisible(el) {
        if (!el || el.closest('#umg-panel, #umg-partner-badge, #umg-quick-skip-btn, #umg-learn-banner, #umg-toast')) return false;
        if (el.disabled || el.getAttribute('disabled') !== null || el.getAttribute('aria-disabled') === 'true') return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.1 && cs.pointerEvents !== 'none';
    }

    function getBtnLabel(el) {
        if (!el) return '';
        return (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function getAllSiteButtons() {
        return Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'))
            .filter(isBtnVisible);
    }

    function findMatchingButton(regex, preferSelector = '') {
        if (preferSelector) {
            try {
                const custom = document.querySelector(preferSelector);
                if (custom && isBtnVisible(custom)) {
                    const txt = getBtnLabel(custom);
                    if (!regex || regex.test(txt) || !txt) return custom;
                }
            } catch {}
        }

        const list = getAllSiteButtons();
        for (const el of list) {
            const txt = getBtnLabel(el);
            if (!txt || txt.length > 26) continue;
            if (WAITING_BTN_RE.test(txt)) continue;
            if (regex.test(txt)) return el;
        }
        return null;
    }

    function findPrimarySkipButton() {
        // 1. 優先使用使用者手動綁定的跳過按鈕
        if (cfg.customSkipSelector) {
            try {
                const el = document.querySelector(cfg.customSkipSelector);
                if (el && isBtnVisible(el)) {
                    const txt = getBtnLabel(el);
                    if (!WAITING_BTN_RE.test(txt)) return { el, kind: 'custom', txt };
                }
            } catch {}
        }

        // 2. 已處於二次確認狀態（Really? / Confirm / 確定）
        const confirmBtn = findMatchingButton(CONFIRM_BTN_RE);
        if (confirmBtn) return { el: confirmBtn, kind: 'confirm', txt: getBtnLabel(confirmBtn) };

        // 3. 正在連線中（Stop / Skip / 停止 / 跳過）
        const stopBtn = findMatchingButton(STOP_BTN_RE);
        if (stopBtn) return { el: stopBtn, kind: 'stop', txt: getBtnLabel(stopBtn) };

        // 4. 已斷線狀態（New / Start / Next / 開始 / 下一個）
        const startBtn = findMatchingButton(START_BTN_RE);
        if (startBtn) return { el: startBtn, kind: 'start', txt: getBtnLabel(startBtn) };

        // 5. 依常見 class 名稱備援搜尋
        const byClass = document.querySelector('.disconnectbtn, .skip-btn, .next-btn, [class*="skip" i], [class*="disconnect" i], [data-testid*="skip" i], [data-testid*="next" i]');
        if (byClass && isBtnVisible(byClass) && !WAITING_BTN_RE.test(getBtnLabel(byClass))) {
            return { el: byClass, kind: 'stop', txt: getBtnLabel(byClass) };
        }

        return null;
    }

    function safeClickButton(el) {
        if (!el) return;
        try {
            el.focus?.();
            el.click();
        } catch {
            try {
                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            } catch {}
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

    async function performOneTapSkip(fromUser = true) {
        if (skipInProgress) return false;
        skipInProgress = true;

        try {
            const primary = findPrimarySkipButton();
            if (!primary) {
                if (IS_TOP) {
                    const hasIframe = document.querySelectorAll('iframe').length > 0;
                    if (hasIframe) {
                        broadcastToIframes({ type: 'DO_QUICK_SKIP' });
                        return true;
                    }
                    dispatchDoubleEscFallback();
                    if (fromUser) showToast('⚡ 已發送快捷跳過（若沒反應可點面板「🎯 綁定跳過鈕」）', 2000);
                }
                return false;
            }

            // 第一步：立刻點擊
            safeClickButton(primary.el);

            // 若原本就只是「開始／下一位」，點一次就完成
            if (primary.kind === 'start') {
                return true;
            }

            // 若是手動綁定的無文字圖示按鈕，等待 130ms 後補點一次完成二次確認
            if (primary.kind === 'custom' && !primary.txt) {
                await sleep(130);
                if (isBtnVisible(primary.el) && !WAITING_BTN_RE.test(getBtnLabel(primary.el))) {
                    safeClickButton(primary.el);
                }
                await sleep(220);
                const startAfter = findMatchingButton(START_BTN_RE);
                if (startAfter && startAfter !== primary.el) safeClickButton(startAfter);
                return true;
            }

            // 第二步與第三步：短間隔輪詢「確認鈕 (Really?)」與「新配對鈕 (New/Start)」
            let clickedConfirm = primary.kind === 'confirm';
            const checkDelays = [75, 110, 150, 210, 280];

            for (const delay of checkDelays) {
                await sleep(delay);

                // 若按鈕已進入「搜尋中 / 配對中」，代表已成功跳轉下一位，立刻停止
                const curLabel = getBtnLabel(primary.el);
                if (WAITING_BTN_RE.test(curLabel)) break;

                if (!clickedConfirm) {
                    const confirmBtn = findMatchingButton(CONFIRM_BTN_RE, cfg.customSkipSelector);
                    if (confirmBtn) {
                        safeClickButton(confirmBtn);
                        clickedConfirm = true;
                        continue;
                    }
                }

                const startBtn = findMatchingButton(START_BTN_RE);
                if (startBtn) {
                    // 避免把未切換的同一顆 Stop 按鈕誤判為 Start
                    const sTxt = getBtnLabel(startBtn);
                    if (!STOP_BTN_RE.test(sTxt) || clickedConfirm) {
                        safeClickButton(startBtn);
                        break;
                    }
                }
            }

            // 立即重置本輪對象狀態，準備接下一個配對
            aiGenderVotes = [];
            applyPartnerState({
                connected: false,
                gender: 'unknown',
                prob: 0,
                country: '',
                source: '',
                aiStatus: aiLoadState,
                updatedAt: Date.now()
            }, true);

            return true;
        } finally {
            setTimeout(() => { skipInProgress = false; }, 520);
        }
    }

    // 手動綁定原站跳過按鈕（遇特殊圖示或非英文介面時用）
    function buildSimpleSelector(el) {
        if (!el || el === document.body) return '';
        if (el.id && !/^\d/.test(el.id)) return `#${CSS.escape(el.id)}`;
        const tag = el.tagName.toLowerCase();
        const testId = el.getAttribute('data-testid');
        if (testId) return `${tag}[data-testid="${CSS.escape(testId)}"]`;
        const classes = Array.from(el.classList || []).filter((c) => c && !c.startsWith('umg-') && !/hover|active|focus/i.test(c));
        if (classes.length > 0) return `${tag}.${classes.slice(0, 2).map((c) => CSS.escape(c)).join('.')}`;
        return '';
    }

    function startBindSkipButton() {
        if (learningSkipMode) return;
        learningSkipMode = true;

        let banner = document.getElementById('umg-learn-banner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'umg-learn-banner';
            banner.innerHTML = `
                <span>🎯 請點一下網站原本的「Stop / Skip / 停止」按鈕來完成綁定</span>
                <button type="button" id="umg-learn-cancel" class="umg-btn">取消</button>
            `;
            document.body.appendChild(banner);
            banner.querySelector('#umg-learn-cancel').addEventListener('click', stopBindSkipButton);
        }
        banner.classList.add('open');

        window.__umgBindSkipHandler = (e) => {
            if (!learningSkipMode) return;
            if (e.target.closest('#umg-panel, #umg-learn-banner, #umg-quick-skip-btn')) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            const btn = e.target.closest('button, a, [role="button"]') || e.target;
            const sel = buildSimpleSelector(btn);
            stopBindSkipButton();

            if (!sel) {
                showToast('⚠️ 無法產生穩定選擇器，請點擊按鈕本體再試一次');
                return;
            }
            cfg.customSkipSelector = sel;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            showToast(`✅ 已綁定跳過鈕：${sel}，以後點「⚡ 跳過」即可一鍵略過`);
        };

        document.addEventListener('click', window.__umgBindSkipHandler, true);
    }

    function stopBindSkipButton() {
        learningSkipMode = false;
        if (window.__umgBindSkipHandler) {
            document.removeEventListener('click', window.__umgBindSkipHandler, true);
        }
        document.getElementById('umg-learn-banner')?.classList.remove('open');
    }

    // ==================== 3. 🤖 本地 AI 畫面辨識對方性別（取代空抓訊號） ====================
    function setAiLoadState(nextState) {
        aiLoadState = nextState;
        partnerState.aiStatus = nextState;
        if (IS_TOP) {
            updatePartnerBadgeUI();
        } else {
            notifyTop({ type: 'AI_STATUS', status: nextState });
        }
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
                    if (!window.faceapi) {
                        await loadScriptTag(srcInfo.script);
                    }
                    if (!window.faceapi) continue;
                    await Promise.all([
                        window.faceapi.nets.tinyFaceDetector.loadFromUri(srcInfo.model),
                        window.faceapi.nets.ageGenderNet.loadFromUri(srcInfo.model)
                    ]);
                    setAiLoadState('ready');
                    if (IS_TOP) showToast('🤖 AI 性別辨識模型載入完成！連上對象將自動辨識', 2400);
                    return true;
                } catch {}
            }
            setAiLoadState('error');
            aiLoadPromise = null;
            if (IS_TOP) showToast('⚠️ AI 模型載入失敗（可能被瀏覽器或網站安全策略阻擋）', 3400);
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
                aiGenderVotes = [];
                applyPartnerState({
                    connected: false,
                    gender: 'unknown',
                    prob: 0,
                    country: '',
                    source: '',
                    aiStatus: aiLoadState,
                    updatedAt: Date.now()
                }, true);

                // 若開啟「對方斷線自動配下一位」，確認先前確實有連上過才自動點擊 New/Start
                if (cfg.autoNextOnDisconnect && hadActiveRemoteSession) {
                    hadActiveRemoteSession = false;
                    setTimeout(() => {
                        const startBtn = findMatchingButton(START_BTN_RE);
                        if (startBtn && !STOP_BTN_RE.test(getBtnLabel(startBtn))) {
                            safeClickButton(startBtn);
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
                gender: 'unknown',
                prob: 0,
                country: partnerState.country || '',
                source: cfg.aiGenderDetect ? 'ai' : 'dom',
                aiStatus: aiLoadState,
                updatedAt: Date.now()
            }, true);
        }

        // 若未開啟 AI 畫面辨識，或 WebSocket 已明確抓到性別，就不必重複推理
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
            // 確認推理期間對象還沒換人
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
                country: partnerState.country || '',
                source: 'ai',
                aiStatus: 'ready',
                confirmed,
                updatedAt: Date.now()
            }, true);
        } catch {
            // 忽略單幀推理失敗
        } finally {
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
        let country = '';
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
                    } else if (!country && /(?:partner|stranger|peer|remote)?[_-]?(?:country|countrycode|country_code|countryname)$/i.test(k) && v.trim().length >= 2 && v.trim().length <= 32) {
                        country = v.trim();
                    }
                } else if (v && typeof v === 'object') {
                    walk(v, depth + 1);
                }
            }
        };
        walk(parsed, 0);

        if (gender || country) {
            applyPartnerState({
                connected: true,
                gender: gender || partnerState.gender,
                prob: gender ? 100 : partnerState.prob,
                country: country || partnerState.country,
                source: gender ? 'ws' : partnerState.source,
                aiStatus: aiLoadState,
                confirmed: Boolean(gender),
                updatedAt: Date.now()
            }, true);
        }
    }

    function applyPartnerState(next, shouldForwardToTop) {
        partnerState = Object.assign({}, partnerState, next);

        if (!IS_TOP && shouldForwardToTop) {
            notifyTop({ type: 'PARTNER_UPDATE', partner: partnerState });
        }

        if (IS_TOP) {
            updatePartnerBadgeUI();
        }

        // 不符合目標性別且已高信心度確認時，自動一鍵跳過
        if (
            cfg.targetGender !== 'all' &&
            cfg.autoSkipGender &&
            partnerState.connected &&
            partnerState.confirmed &&
            partnerState.gender !== 'unknown' &&
            partnerState.gender !== cfg.targetGender
        ) {
            const now = Date.now();
            if (now - lastAutoSkipTs > 2000) {
                lastAutoSkipTs = now;
                const gLabel = partnerState.gender === 'female' ? '女性' : '男性';
                const pStr = partnerState.prob > 0 ? ` ${partnerState.prob}%` : '';
                if (IS_TOP) showToast(`⏭ AI 辨識對方為${gLabel}${pStr}，自動一鍵跳過...`, 1800);
                setTimeout(() => performOneTapSkip(false), 320);
            }
        }
    }

    // ==================== 4. 畫布繪製與背景過檢畫面產生器 ====================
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

    function getSpoofFrameCanvas() {
        if (!spoofCanvas) {
            spoofCanvas = document.createElement('canvas');
            spoofCanvas.width = 480;
            spoofCanvas.height = 360;
            spoofCanvas.dataset.umgInternal = '1';
            spoofCtx = spoofCanvas.getContext('2d', { alpha: false });
        }
        const now = performance.now();
        if (now - lastSpoofDrawTs > 85) {
            lastSpoofDrawTs = now;
            drawFaceFrameOnCtx(spoofCtx, spoofCanvas.width, spoofCanvas.height);
        }
        return spoofCanvas;
    }

    function incrementHitCounterUI() {
        spoofHitCount++;
        const now = Date.now();
        if (now - lastHitUiTs > 400) {
            lastHitUiTs = now;
            const el = document.getElementById('umg-hit-count');
            if (el) el.textContent = `🛡️ 背景過檢攔截：${spoofHitCount} 次`;
        }
    }

    function recordSpoofHit() {
        if (IS_TOP) incrementHitCounterUI();
        else notifyTop({ type: 'SPOOF_HIT' });
    }

    function isLocalMediaStream(stream) {
        if (!stream || typeof stream.getVideoTracks !== 'function') return false;
        return stream.getVideoTracks().some((t) => localVideoTrackIds.has(t.id));
    }

    function isLocalVideoElement(el) {
        if (!el || el.tagName !== 'VIDEO') return false;
        if (el.dataset?.umgInternal === '1') return false;
        return isLocalMediaStream(el.srcObject);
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
        const all = Array.from(document.querySelectorAll('video')).filter((v) => v.dataset?.umgInternal !== '1');
        const byId = all.filter((v) => isLocalMediaStream(v.srcObject));
        if (byId.length > 0) return byId;
        return all.filter((v) => v.muted && v.srcObject && typeof v.srcObject.getVideoTracks === 'function' && v.srcObject.getVideoTracks().length > 0);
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
            Object.defineProperty(track, 'label', {
                get: () => 'HD Pro Webcam C920',
                configurable: true
            });
            const origGetSettings = track.getSettings?.bind(track);
            if (origGetSettings) {
                track.getSettings = function () {
                    const base = origGetSettings() || {};
                    return Object.assign({
                        width: VCAM_W,
                        height: VCAM_H,
                        frameRate: 24,
                        facingMode: cfg.facingMode || 'user'
                    }, base);
                };
            }
            track.__umgMasked = true;
        } catch {}
        return track;
    }

    // ==================== 5. 強效前後鏡頭切換引擎 ====================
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
                    if (!vcamStream || !vcamStream.getVideoTracks().some((vt) => vt.id === tr.id)) {
                        stopTrack(tr);
                    }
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
            const byLabel = devices.find((d) => rearRe.test(d.label || ''));
            if (byLabel) return byLabel;
            const diff = devices.find((d) => d.deviceId !== currentDeviceId);
            return diff || devices[devices.length - 1];
        } else {
            const byLabel = devices.find((d) => frontRe.test(d.label || ''));
            if (byLabel) return byLabel;
            const diff = devices.find((d) => d.deviceId !== currentDeviceId);
            return diff || devices[0];
        }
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
        if (!forceReopen && !cycleNext && existingLive) {
            return currentRealStream;
        }

        const prevDeviceId = existingLive?.getSettings?.()?.deviceId || cfg.preferredDeviceId || '';
        if (forceReopen || cycleNext) {
            await releaseAllLocalRealVideoTracks();
        }

        const devices = await getPhysicalVideoDevices();
        const targetFacing = cfg.facingMode === 'environment' ? 'environment' : 'user';
        const attempts = [];

        if (cycleNext && devices.length > 1) {
            const nextDev = pickDeviceForFacing(devices, targetFacing, prevDeviceId, true);
            if (nextDev) {
                attempts.push({ deviceId: { exact: nextDev.deviceId }, width: { ideal: 640 }, height: { ideal: 480 } });
            }
        } else {
            attempts.push({ facingMode: { exact: targetFacing }, width: { ideal: 640 }, height: { ideal: 480 } });
            const matchedDev = pickDeviceForFacing(devices, targetFacing, prevDeviceId, false);
            if (matchedDev) {
                attempts.push({ deviceId: { exact: matchedDev.deviceId }, width: { ideal: 640 }, height: { ideal: 480 } });
            }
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
                    if (settings.facingMode === 'environment' || settings.facingMode === 'user') {
                        cfg.facingMode = settings.facingMode;
                    } else if (/back|rear|environment|後|后/i.test(vTrack.label || '')) {
                        cfg.facingMode = 'environment';
                    } else if (/front|user|selfie|前/i.test(vTrack.label || '')) {
                        cfg.facingMode = 'user';
                    }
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
            drawCover(vcamCtx, customVideoEl, customVideoEl.videoWidth, customVideoEl.videoHeight, w, h, {
                mirror: cfg.mirrorOutput
            });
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
        if (!vcamIntervalId) {
            vcamIntervalId = setInterval(renderVcamFrame, 42);
        }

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
                if (IS_TOP) showToast('⚠️ 切換鏡頭失敗，請確認手機相機權限或重整後再試');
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
                            if (isVideoSender) {
                                sender.replaceTrack(nextTrack).catch(() => {});
                            }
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
                ? `🔄 已切換鏡頭：${cfg.facingMode === 'environment' ? '後置鏡頭' : '前置鏡頭'}${activeCameraLabel ? ` (${activeCameraLabel.slice(0, 22)})` : ''}`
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
        const safeMode = faceImgReady ? 'image' : 'blur';
        cfg.mode = safeMode;
        saveCfg();
        syncPanelUI();
        broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
        await applyLiveTrackSwitch(false, false);

        if (alsoNext) {
            await performOneTapSkip(false);
        }

        if (IS_TOP) {
            showToast(
                alsoNext
                    ? `🚨 緊急護盾已啟動：切換為${safeMode === 'image' ? '安全人像' : '霧化鏡頭'}並一鍵跳過`
                    : `🚨 緊急護盾已啟動：畫面已切換為${safeMode === 'image' ? '安全人像' : '霧化鏡頭'}`,
                2400
            );
        }
    }

    // ==================== 6. 裝置指紋偽裝與全通道攔截 ====================
    function installAntiFingerprintHooks() {
        const seed = Number(cfg.fpSeed) || 123456;
        const gpu = GPU_PROFILES[seed % GPU_PROFILES.length];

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

        const hookGlParam = (proto) => {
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
        };
        hookGlParam(window.WebGLRenderingContext?.prototype);
        hookGlParam(window.WebGL2RenderingContext?.prototype);

        if (window.AudioBuffer?.prototype?.getChannelData && !AudioBuffer.prototype.__umgAudioFpHooked) {
            const origGetChan = AudioBuffer.prototype.getChannelData;
            AudioBuffer.prototype.getChannelData = function (...args) {
                const buf = origGetChan.apply(this, args);
                try {
                    if (cfg.enabled && cfg.antiFingerprint && buf && buf.length > 0 && !buf.__umgNoised) {
                        const offset = ((seed % 97) + 1) * 1e-7;
                        const step = Math.max(1, Math.floor(buf.length / 32));
                        for (let i = 0; i < buf.length; i += step) {
                            buf[i] = buf[i] + offset;
                        }
                        buf.__umgNoised = true;
                    }
                } catch {}
                return buf;
            };
            AudioBuffer.prototype.__umgAudioFpHooked = true;
        }
    }

    function installMediaAndFaceHooks() {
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
            Object.setPrototypeOf(WrappedWS, OrigWS);
            window.WebSocket = WrappedWS;
            window.__umgWsHooked = true;
        }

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

        if (typeof window.RTCPeerConnection === 'function' && !window.__umgRtcHooked) {
            const OrigRTC = window.RTCPeerConnection;
            window.RTCPeerConnection = function (...args) {
                const pc = new OrigRTC(...args);
                activePeers.add(pc);
                pc.addEventListener('connectionstatechange', () => {
                    if (pc.connectionState === 'closed') activePeers.delete(pc);
                });
                return pc;
            };
            window.RTCPeerConnection.prototype = OrigRTC.prototype;
            Object.setPrototypeOf(window.RTCPeerConnection, OrigRTC);
            window.__umgRtcHooked = true;
        }

        if (navigator.mediaDevices?.getUserMedia && !navigator.mediaDevices.__umgHooked) {
            origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
                origEnumerateDevices = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
            }

            navigator.mediaDevices.getUserMedia = async function (constraints) {
                const wantsVideo = Boolean(constraints && constraints.video);
                const wantsAudio = Boolean(constraints && constraints.audio);

                if (!cfg.enabled || !wantsVideo) {
                    return origGetUserMedia(constraints);
                }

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

        const hookDrawImageOnProto = (proto) => {
            if (!proto || !proto.drawImage || proto.__umgDrawHooked) return;
            const prevDraw = proto.drawImage;
            if (proto === CanvasRenderingContext2D.prototype) origDrawImage = prevDraw;

            proto.drawImage = function (source, ...rest) {
                try {
                    const isInternal = this.canvas?.dataset?.umgInternal === '1';
                    if (!isInternal && shouldSpoofFaceCheck() && isLocalVideoElement(source)) {
                        recordSpoofHit();
                        return prevDraw.call(this, getSpoofFrameCanvas(), ...rest);
                    }
                } catch {}
                return prevDraw.call(this, source, ...rest);
            };
            proto.__umgDrawHooked = true;
        };
        hookDrawImageOnProto(window.CanvasRenderingContext2D?.prototype);
        hookDrawImageOnProto(window.OffscreenCanvasRenderingContext2D?.prototype);

        const hookWebGLProto = (proto) => {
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
                                    args[i] = getSpoofFrameCanvas();
                                    break;
                                }
                            }
                        }
                    } catch {}
                    return origFn.apply(this, args);
                };
            });
            proto.__umgGlHooked = true;
        };
        hookWebGLProto(window.WebGLRenderingContext?.prototype);
        hookWebGLProto(window.WebGL2RenderingContext?.prototype);

        if (typeof window.createImageBitmap === 'function' && !window.__umgCibHooked) {
            origCreateImageBitmap = window.createImageBitmap.bind(window);
            window.createImageBitmap = function (source, ...rest) {
                try {
                    if (shouldSpoofFaceCheck() && isLocalVideoElement(source)) {
                        recordSpoofHit();
                        return origCreateImageBitmap(getSpoofFrameCanvas(), ...rest);
                    }
                } catch {}
                return origCreateImageBitmap(source, ...rest);
            };
            window.__umgCibHooked = true;
        }

        if (typeof window.VideoFrame === 'function' && !window.__umgVfHooked) {
            const OrigVF = window.VideoFrame;
            window.VideoFrame = function (source, init) {
                try {
                    if (shouldSpoofFaceCheck() && isLocalVideoElement(source)) {
                        recordSpoofHit();
                        const safeInit = Object.assign({ timestamp: Math.round(performance.now() * 1000) }, init || {});
                        return new OrigVF(getSpoofFrameCanvas(), safeInit);
                    }
                } catch {}
                return new OrigVF(source, init);
            };
            window.VideoFrame.prototype = OrigVF.prototype;
            Object.setPrototypeOf(window.VideoFrame, OrigVF);
            window.__umgVfHooked = true;
        }

        if (typeof window.ImageCapture === 'function' && !window.__umgIcHooked) {
            const OrigIC = window.ImageCapture;
            window.ImageCapture = function (track) {
                const inst = new OrigIC(track);
                inst.__umgTrackId = track?.id || '';
                return inst;
            };
            window.ImageCapture.prototype = OrigIC.prototype;
            const origGrab = OrigIC.prototype.grabFrame;
            if (typeof origGrab === 'function') {
                OrigIC.prototype.grabFrame = function (...args) {
                    try {
                        if (shouldSpoofFaceCheck() && localVideoTrackIds.has(this.__umgTrackId) && origCreateImageBitmap) {
                            recordSpoofHit();
                            return origCreateImageBitmap(getSpoofFrameCanvas());
                        }
                    } catch {}
                    return origGrab.apply(this, args);
                };
            }
            window.__umgIcHooked = true;
        }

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
                    return [{
                        boundingBox: new DOMRectReadOnly(w * 0.28, h * 0.16, w * 0.44, h * 0.56),
                        landmarks: []
                    }];
                };
                return inst;
            };
            window.__umgFdHooked = true;
        }
    }

    // ==================== 7. 警告／封禁監測與深度洗白重置 ====================
    function handleBanNoticeFromAnyFrame() {
        const now = Date.now();
        if (now - lastBanAlertTs < 10000) return;
        lastBanAlertTs = now;
        if (IS_TOP) {
            showToast('⚠️ 偵測到封禁提醒：建議點「🧹 深度洗白重置」並切換網路 IP 後再重新連線', 4800);
        }
    }

    function scanWarningsAndBans() {
        if (!document.body) return;

        document.querySelectorAll('div, section, aside').forEach((el) => {
            if (el.closest('#umg-panel, #umg-partner-badge, #umg-quick-skip-btn, #umg-learn-banner, #umg-toast')) return;
            if (el.querySelector('video, canvas')) return;

            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed' && cs.position !== 'absolute') return;
            const z = parseInt(cs.zIndex, 10) || 0;
            if (z < 5) return;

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
            Object.keys(localStorage).forEach((k) => {
                if (!keepKeys.has(k)) localStorage.removeItem(k);
            });
            sessionStorage.clear();

            document.cookie.split(';').forEach((c) => {
                const name = c.split('=')[0].trim();
                if (!name) return;
                document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
                document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=.${location.hostname.replace(/^www\./, '')}`;
            });

            if (window.indexedDB && typeof window.indexedDB.databases === 'function') {
                const dbs = await window.indexedDB.databases().catch(() => []);
                for (const db of dbs) {
                    if (db?.name) {
                        try { window.indexedDB.deleteDatabase(db.name); } catch {}
                    }
                }
            }

            if (window.caches && typeof window.caches.keys === 'function') {
                const keys = await window.caches.keys().catch(() => []);
                for (const k of keys) {
                    try { await window.caches.delete(k); } catch {}
                }
            }
        } catch {}
    }

    async function deepResetIdentity() {
        if (!confirm('將執行深度洗白（保留你的過檢人像圖與腳本設定）：\n1. 清除 Umingle 與內嵌框架的 Cookies / LocalStorage / IndexedDB / 快取\n2. 換發全新隨機裝置指紋種子\n3. 自動重新整理\n\n若剛被封禁，建議在重整前先切換 VPN 或行動網路 IP。\n確定執行嗎？')) {
            return;
        }
        cfg.fpSeed = Math.floor(Math.random() * 899999) + 100000;
        saveCfg();
        broadcastToIframes({ type: 'SYNC_CFG', cfg });
        broadcastToIframes({ type: 'CLEAR_LOCAL' });
        await wipeOriginStorage();
        showToast(`🧹 已洗白紀錄並換發新指紋 #${cfg.fpSeed}，重新整理中...`, 1800);
        setTimeout(() => location.reload(), 750);
    }

    // ==================== 8. 上傳過檢人像圖 / 循環短片 ====================
    function applyVideoBlobLocally(fileOrBlob) {
        if (!fileOrBlob) return;
        if (customVideoObjectUrl) {
            try { URL.revokeObjectURL(customVideoObjectUrl); } catch {}
        }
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
                const maxSide = 640;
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
                const compressed = tmp.toDataURL('image/jpeg', 0.85);

                saveImageDataUrl(compressed);
                loadFaceImageFromDataUrl(compressed);
                cfg.spoofFaceCheck = true;
                saveCfg();
                broadcastToIframes({ type: 'SYNC_ALL', cfg, imageDataUrl: compressed });
                syncPanelUI();
                showToast('✅ 已儲存過檢人像圖！真實鏡頭照常輸出，背景人臉偵測將自動替換', 3400);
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
        showToast('✅ 已切換為循環短片輸出（可隨時點「📷 我的真實鏡頭」切回）', 2800);
    }

    // ==================== 9. 懸浮介面（主面板 + 左上性別浮標 + 左下「⚡ 跳過」大按鈕） ====================
    const CSS = `
        #umg-panel, #umg-panel *, #umg-partner-badge, #umg-quick-skip-btn, #umg-learn-banner {
            box-sizing: border-box !important;
        }
        #umg-partner-badge {
            position: fixed !important;
            top: calc(12px + env(safe-area-inset-top, 0px));
            left: 12px;
            z-index: 2147483644 !important;
            padding: 6px 12px;
            border-radius: 999px;
            background: rgba(16, 18, 26, 0.9);
            border: 1.5px solid rgba(255, 255, 255, 0.22);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 12.5px;
            font-weight: 800;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
            display: none;
            align-items: center;
            gap: 6px;
            pointer-events: none;
        }
        #umg-partner-badge.show {
            display: inline-flex;
        }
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

        /* 左下角常駐「⚡ 跳過」快捷大鈕（可拖曳，收合面板時仍可單手一鍵跳過） */
        #umg-quick-skip-btn {
            position: fixed !important;
            left: 14px;
            bottom: calc(20px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483645 !important;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            padding: 12px 20px;
            border-radius: 999px;
            border: 1.5px solid rgba(255, 255, 255, 0.28);
            background: linear-gradient(135deg, #f59e0b, #ef4444);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 15px;
            font-weight: 900;
            letter-spacing: 0.03em;
            box-shadow: 0 8px 24px rgba(239, 68, 68, 0.48);
            cursor: pointer;
            user-select: none;
            touch-action: none;
            transition: transform 0.1s ease, opacity 0.15s ease;
        }
        #umg-quick-skip-btn:active {
            transform: scale(0.93);
        }
        #umg-quick-skip-btn.hidden {
            display: none !important;
        }

        #umg-learn-banner {
            position: fixed !important;
            top: calc(14px + env(safe-area-inset-top, 0px));
            left: 50%;
            transform: translateX(-50%);
            z-index: 2147483647 !important;
            padding: 10px 14px;
            border-radius: 12px;
            background: rgba(16, 18, 26, 0.96);
            border: 1.5px solid #f59e0b;
            color: #fff;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 12.5px;
            font-weight: 700;
            box-shadow: 0 8px 26px rgba(0, 0, 0, 0.72);
            display: none;
            align-items: center;
            gap: 10px;
            max-width: calc(100vw - 24px);
        }
        #umg-learn-banner.open {
            display: flex;
        }

        #umg-panel {
            position: fixed !important;
            right: 12px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483645 !important;
            width: min(330px, calc(100vw - 24px));
            border-radius: 16px;
            background: rgba(16, 18, 26, 0.96);
            border: 1.5px solid rgba(244, 63, 94, 0.72);
            box-shadow: 0 12px 34px rgba(0, 0, 0, 0.76);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 12.5px;
            overflow: hidden;
            user-select: none;
        }
        #umg-panel.collapsed {
            width: auto !important;
            border-radius: 999px;
        }
        #umg-panel.collapsed .umg-body {
            display: none !important;
        }
        .umg-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 12px;
            background: linear-gradient(135deg, rgba(244, 63, 94, 0.3), rgba(192, 38, 211, 0.22));
            cursor: grab;
            touch-action: none;
            font-weight: 800;
            font-size: 12.5px;
        }
        .umg-body {
            padding: 10px 12px 12px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            max-height: min(82vh, 680px);
            overflow-y: auto;
        }
        .umg-status {
            padding: 7px 9px;
            border-radius: 9px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            font-size: 11.5px;
            font-weight: 700;
            color: #e2e8f0;
            line-height: 1.45;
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
            width: 44px;
            height: 44px;
            border-radius: 8px;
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
        .umg-face-title {
            font-size: 11.5px;
            font-weight: 800;
            color: #fff;
        }
        .umg-face-sub {
            font-size: 10.5px;
            color: #9ca3af;
            font-variant-numeric: tabular-nums;
        }
        .umg-sec {
            display: flex;
            flex-direction: column;
            gap: 5px;
            padding-top: 6px;
            border-top: 1px solid rgba(255, 255, 255, 0.08);
        }
        .umg-sec-title {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 11.5px;
            font-weight: 700;
            color: #cbd5e1;
        }
        .umg-grid-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 5px;
        }
        .umg-grid-3 {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 5px;
        }
        .umg-btn {
            padding: 6px 8px;
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            background: rgba(255, 255, 255, 0.06);
            color: #d1d5db;
            font-size: 11.5px;
            font-weight: 700;
            text-align: center;
            cursor: pointer;
            line-height: 1.25;
            transition: background 0.15s, border-color 0.15s, transform 0.1s;
        }
        .umg-btn:active {
            transform: scale(0.96);
        }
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
            font-size: 13px;
            font-weight: 700;
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.18s ease;
            max-width: calc(100vw - 32px);
            text-align: center;
        }
        #umg-toast.show {
            opacity: 1;
        }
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

    function updatePartnerBadgeUI() {
        if (!IS_TOP) return;
        let badge = document.getElementById('umg-partner-badge');
        if (!badge && document.body) {
            badge = document.createElement('div');
            badge.id = 'umg-partner-badge';
            document.body.appendChild(badge);
        }
        const panelPartner = document.getElementById('umg-partner-state');

        let genderText = '待機中';
        if (partnerState.connected) {
            if (partnerState.gender === 'female') {
                genderText = `♀️ 女性${partnerState.prob ? ` ${partnerState.prob}%` : ''}${partnerState.source === 'ai' ? ' (AI)' : ''}`;
            } else if (partnerState.gender === 'male') {
                genderText = `♂️ 男性${partnerState.prob ? ` ${partnerState.prob}%` : ''}${partnerState.source === 'ai' ? ' (AI)' : ''}`;
            } else if (cfg.aiGenderDetect) {
                if (partnerState.aiStatus === 'loading') genderText = '⏳ 載入 AI 模型中...';
                else if (partnerState.aiStatus === 'error') genderText = '⚠️ AI 模型載入失敗';
                else genderText = '🔍 AI 辨識人臉中...';
            } else {
                genderText = '👤 已連線（AI 辨識已關閉）';
            }
        } else if (cfg.aiGenderDetect && partnerState.aiStatus === 'loading') {
            genderText = '⏳ 正在背景載入 AI 模型...';
        } else if (cfg.aiGenderDetect && partnerState.aiStatus === 'ready') {
            genderText = '待機中（AI 辨識就緒）';
        }

        const countrySuffix = partnerState.country ? ` · 🌍 ${partnerState.country}` : '';

        if (panelPartner) {
            panelPartner.textContent = `目前對象：${genderText}${countrySuffix}`;
        }

        if (badge) {
            badge.classList.remove('show', 'female', 'male');
            if (cfg.showPartnerBadge && partnerState.connected) {
                badge.classList.add('show');
                if (partnerState.gender === 'female') badge.classList.add('female');
                else if (partnerState.gender === 'male') badge.classList.add('male');
                badge.textContent = `對方：${genderText}${countrySuffix}`;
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
            faceTitle.textContent = faceImgReady ? '✅ 已設定過檢人像圖' : '未設定過檢人像圖';
        }
        if (!box) return;

        const camName = cfg.facingMode === 'environment' ? '後置鏡頭' : '前置鏡頭';
        if (cfg.mode === 'real') {
            if (cfg.spoofFaceCheck && faceImgReady) {
                box.className = 'umg-status ok';
                box.textContent = `🟢 正使用真實${camName}＋背景跳過人臉偵測中`;
            } else {
                box.className = 'umg-status warn';
                box.textContent = `📷 正使用真實${camName} · 請點下方「🖼️ 選圖」存一張正臉圖過檢`;
            }
        } else if (cfg.mode === 'blur') {
            box.className = 'umg-status ok';
            box.textContent = '🌫️ 霧化保護中（點「📷 我的真實鏡頭」可隨時秒切回）';
        } else if (cfg.mode === 'image') {
            box.className = faceImgReady ? 'umg-status ok' : 'umg-status warn';
            box.textContent = faceImgReady ? '🛡️ 安全人像輸出中（點「📷 我的真實鏡頭」可隨時秒切回）' : '⚠️ 尚未選擇人像圖';
        } else if (cfg.mode === 'video') {
            box.className = customVideoReady ? 'umg-status ok' : 'umg-status warn';
            box.textContent = customVideoReady ? '🎞️ 正在循環輸出短片' : '⚠️ 尚未選擇短片';
        }
    }

    function syncPanelUI() {
        if (!IS_TOP) return;
        const panel = document.getElementById('umg-panel');
        if (!panel) return;

        panel.querySelectorAll('[data-mode]').forEach((btn) => {
            btn.classList.toggle('on', btn.dataset.mode === cfg.mode);
        });

        panel.querySelectorAll('[data-gender]').forEach((btn) => {
            const g = btn.dataset.gender;
            btn.classList.toggle('on', g === cfg.targetGender && g !== 'male');
            btn.classList.toggle('on-male', g === cfg.targetGender && g === 'male');
        });

        panel.querySelector('#umg-opt-aigender')?.classList.toggle('on', cfg.aiGenderDetect);
        panel.querySelector('#umg-opt-autoskip')?.classList.toggle('on', cfg.autoSkipGender);
        panel.querySelector('#umg-opt-quickbtn')?.classList.toggle('on', cfg.showQuickSkipBtn);
        panel.querySelector('#umg-opt-escskip')?.classList.toggle('on', cfg.singleEscSkip);
        panel.querySelector('#umg-opt-autonext')?.classList.toggle('on', cfg.autoNextOnDisconnect);
        panel.querySelector('#umg-opt-spoof')?.classList.toggle('on', cfg.spoofFaceCheck);
        panel.querySelector('#umg-opt-fp')?.classList.toggle('on', cfg.antiFingerprint);
        panel.querySelector('#umg-opt-hidewarn')?.classList.toggle('on', cfg.hideWarningModal);

        const bindBtn = panel.querySelector('#umg-btn-bind-skip');
        if (bindBtn) {
            bindBtn.classList.toggle('on', Boolean(cfg.customSkipSelector));
            bindBtn.textContent = cfg.customSkipSelector ? '🎯 已綁定跳過(重綁)' : '🎯 綁定跳過鈕';
        }

        const facingBtn = panel.querySelector('#umg-btn-facing');
        if (facingBtn) {
            facingBtn.textContent = cfg.facingMode === 'environment' ? '🔄 切前鏡 (目前後)' : '🔄 切後鏡 (目前前)';
            facingBtn.classList.toggle('on', cfg.facingMode === 'environment');
        }

        const miniBadge = panel.querySelector('#umg-mini-mode');
        if (miniBadge) {
            const labels = {
                real: cfg.facingMode === 'environment' ? '📷 後鏡' : '📷 前鏡',
                blur: '🌫️ 霧化',
                image: '🛡️ 護盾',
                video: '🎞️ 短片'
            };
            miniBadge.textContent = labels[cfg.mode] || '📷 真鏡';
        }

        const floatSkip = document.getElementById('umg-quick-skip-btn');
        if (floatSkip) {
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

        // 支援拖曳移動，同時區分「點擊」與「拖曳」
        let dragging = false;
        let moved = false;
        let sx = 0, sy = 0, ol = 0, ot = 0;

        btn.addEventListener('pointerdown', (e) => {
            const r = btn.getBoundingClientRect();
            dragging = true;
            moved = false;
            sx = e.clientX;
            sy = e.clientY;
            ol = r.left;
            ot = r.top;
            btn.setPointerCapture(e.pointerId);
        });
        btn.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - sx;
            const dy = e.clientY - sy;
            if (!moved && Math.hypot(dx, dy) > 8) moved = true;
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
            if (!moved) {
                performOneTapSkip(true);
            }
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
                <span>🛡️ Umingle 鏡頭過檢助手</span>
                <div style="display:flex;align-items:center;gap:5px;">
                    <button type="button" id="umg-btn-mini-skip" class="umg-btn skip-accent" style="padding:2px 7px;font-size:11px;" title="一鍵跳過">⚡跳</button>
                    <button type="button" id="umg-btn-mini-panic" class="umg-btn danger" style="padding:2px 7px;font-size:11px;" title="一鍵緊急遮臉">🚨</button>
                    <span id="umg-mini-mode" class="umg-btn accent" style="padding:2px 7px;font-size:11px;cursor:default;">📷 前鏡</span>
                    <button type="button" id="umg-btn-collapse" class="umg-btn" style="padding:2px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="umg-body">
                <div id="umg-status" class="umg-status">準備就緒</div>

                <div class="umg-grid-2">
                    <button type="button" id="umg-btn-quick-skip" class="umg-btn skip-accent" title="免按兩次，一鍵停止並配對下一位">⚡ 一鍵跳過 (Esc)</button>
                    <button type="button" id="umg-btn-panic-next" class="umg-btn danger">🚨 遮臉＋跳下位</button>
                </div>

                <div class="umg-face-row">
                    <img id="umg-face-thumb" src="" alt="" style="display:none;" />
                    <div class="umg-face-info">
                        <div id="umg-face-title" class="umg-face-title">未設定過檢人像圖</div>
                        <div id="umg-hit-count" class="umg-face-sub">🛡️ 背景過檢攔截：0 次</div>
                    </div>
                    <button type="button" id="umg-btn-pick-img" class="umg-btn accent" style="padding:6px 9px;">🖼️ 選圖</button>
                </div>
                <input type="file" id="umg-file-img" accept="image/*" style="display:none" />
                <input type="file" id="umg-file-vid" accept="video/*" style="display:none" />

                <div class="umg-sec">
                    <div class="umg-sec-title">
                        <span>🤖 AI 看畫面辨識對方性別</span>
                    </div>
                    <div id="umg-partner-state" style="font-size:11px;color:#93c5fd;font-weight:700;">目前對象：待機中</div>
                    <div class="umg-grid-3">
                        <button type="button" class="umg-btn" data-gender="all">🌐 全部</button>
                        <button type="button" class="umg-btn" data-gender="female">♀️ 只看女性</button>
                        <button type="button" class="umg-btn" data-gender="male">♂️ 只看男性</button>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-opt-aigender" class="umg-btn">🤖 AI 畫面辨識</button>
                        <button type="button" id="umg-opt-autoskip" class="umg-btn">⏭ 不符自動跳過</button>
                    </div>
                </div>

                <div class="umg-sec">
                    <div class="umg-sec-title">
                        <span>⚡ 快捷跳過設定</span>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-opt-quickbtn" class="umg-btn">🔘 浮動跳過大鈕</button>
                        <button type="button" id="umg-opt-escskip" class="umg-btn">⌨️ 單按 Esc 跳過</button>
                        <button type="button" id="umg-opt-autonext" class="umg-btn">🔁 斷線自動下位</button>
                        <button type="button" id="umg-btn-bind-skip" class="umg-btn">🎯 綁定跳過鈕</button>
                    </div>
                </div>

                <div class="umg-sec">
                    <div class="umg-sec-title">
                        <span>🎥 鏡頭切換（通話中不斷線秒切）</span>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" class="umg-btn" data-mode="real">📷 我的真實鏡頭</button>
                        <button type="button" id="umg-btn-facing" class="umg-btn">🔄 切後鏡 (目前前)</button>
                        <button type="button" id="umg-btn-cycle-cam" class="umg-btn">🔁 輪切下一顆鏡頭</button>
                        <button type="button" class="umg-btn" data-mode="blur">🌫️ 霧化真實鏡頭</button>
                    </div>
                </div>

                <div class="umg-sec">
                    <div class="umg-sec-title">
                        <span>🛡️ 防偵測與防封鎖工具</span>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-opt-spoof" class="umg-btn">🕵️ 背景過檢替換</button>
                        <button type="button" id="umg-opt-fp" class="umg-btn">🎭 裝置指紋偽裝</button>
                        <button type="button" class="umg-btn" data-mode="image">🖼️ 暫切人像過檢</button>
                        <button type="button" id="umg-btn-pick-vid" class="umg-btn">🎞️ 改用循環短片</button>
                        <button type="button" id="umg-opt-hidewarn" class="umg-btn">🙈 藏人臉警告框</button>
                        <button type="button" id="umg-btn-reset" class="umg-btn">🧹 深度洗白重置</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        const head = panel.querySelector('#umg-head');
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

        imgInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) handleImageUpload(e.target.files[0]);
            e.target.value = '';
        });
        vidInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) handleVideoUpload(e.target.files[0]);
            e.target.value = '';
        });

        // AI 性別辨識與篩選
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
                const map = {
                    all: '🌐 不限對方性別',
                    female: '♀️ 只看女性：已自動開啟 AI 畫面辨識與自動跳過',
                    male: '♂️ 只看男性：已自動開啟 AI 畫面辨識與自動跳過'
                };
                showToast(map[cfg.targetGender] || '');
            });
        });

        panel.querySelector('#umg-opt-aigender').addEventListener('click', () => {
            cfg.aiGenderDetect = !cfg.aiGenderDetect;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            if (cfg.aiGenderDetect) {
                ensureAiModelsLoaded();
                showToast('🤖 已開啟本地 AI 畫面辨識對方性別');
            } else {
                showToast('已關閉 AI 畫面性別辨識');
            }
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

        // 快捷跳過開關
        panel.querySelector('#umg-opt-quickbtn').addEventListener('click', () => {
            cfg.showQuickSkipBtn = !cfg.showQuickSkipBtn;
            saveCfg();
            syncPanelUI();
        });

        panel.querySelector('#umg-opt-escskip').addEventListener('click', () => {
            cfg.singleEscSkip = !cfg.singleEscSkip;
            saveCfg();
            syncPanelUI();
            showToast(cfg.singleEscSkip ? '⌨️ 已開啟：按一次 Esc 直接跳過' : '已恢復原本按兩次 Esc');
        });

        panel.querySelector('#umg-opt-autonext').addEventListener('click', () => {
            cfg.autoNextOnDisconnect = !cfg.autoNextOnDisconnect;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
        });

        panel.querySelector('#umg-btn-bind-skip').addEventListener('click', () => {
            if (cfg.customSkipSelector) {
                if (confirm(`目前綁定的跳過鈕：${cfg.customSkipSelector}\n\n要清除並重新點擊綁定嗎？`)) {
                    cfg.customSkipSelector = '';
                    saveCfg();
                    syncPanelUI();
                    startBindSkipButton();
                }
            } else {
                startBindSkipButton();
            }
        });

        // 鏡頭與畫面模式
        panel.querySelectorAll('[data-mode]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const nextMode = btn.dataset.mode;
                if (nextMode === 'image' && !faceImgReady) {
                    showToast('💡 請先點上方「🖼️ 選圖」上傳一張正臉人像圖片');
                    imgInput.click();
                    return;
                }
                cfg.mode = nextMode;
                saveCfg();
                syncPanelUI();
                broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
                await applyLiveTrackSwitch(false, false);
            });
        });

        panel.querySelector('#umg-btn-facing').addEventListener('click', async () => {
            cfg.facingMode = cfg.facingMode === 'user' ? 'environment' : 'user';
            cfg.mode = 'real';
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: true, cycleNextCam: false });
            await applyLiveTrackSwitch(true, false);
        });

        panel.querySelector('#umg-btn-cycle-cam').addEventListener('click', async () => {
            cfg.mode = 'real';
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: true, cycleNextCam: true });
            await applyLiveTrackSwitch(true, true);
        });

        panel.querySelector('#umg-opt-spoof').addEventListener('click', () => {
            cfg.spoofFaceCheck = !cfg.spoofFaceCheck;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            showToast(cfg.spoofFaceCheck ? '🕵️ 已開啟背景過檢替換' : '已關閉背景過檢替換');
        });

        panel.querySelector('#umg-opt-fp').addEventListener('click', () => {
            cfg.antiFingerprint = !cfg.antiFingerprint;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            showToast(cfg.antiFingerprint ? '🎭 已開啟裝置指紋偽裝' : '已關閉裝置指紋偽裝');
        });

        panel.querySelector('#umg-opt-hidewarn').addEventListener('click', () => {
            cfg.hideWarningModal = !cfg.hideWarningModal;
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg });
            if (cfg.hideWarningModal) scanWarningsAndBans();
            else restoreHiddenWarnings();
        });

        panel.querySelector('#umg-btn-reset').addEventListener('click', deepResetIdentity);

        syncPanelUI();
    }

    // 鍵盤快捷鍵（單按 Esc 一鍵跳過 / ArrowRight 跳過 / Shift+X 緊急遮臉）
    function installKeyboardShortcuts() {
        window.addEventListener('keydown', (e) => {
            if (isDispatchingSyntheticEsc) return;

            if (learningSkipMode) {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    stopBindSkipButton();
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
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag) || document.activeElement?.isContentEditable) {
                return;
            }

            if (e.key === 'ArrowRight') {
                e.preventDefault();
                performOneTapSkip(true);
            } else if (e.shiftKey && e.key.toLowerCase() === 'x') {
                e.preventDefault();
                triggerPanicShield(false);
            }
        }, true);
    }

    // ==================== 10. 啟動 ====================
    installAntiFingerprintHooks();
    installMediaAndFaceHooks();
    setupFrameBridge();
    installKeyboardShortcuts();

    function boot() {
        if (!document.body) {
            setTimeout(boot, 50);
            return;
        }
        if (IS_TOP) {
            injectStyles();
            createPanel();
        }
        if (cfg.aiGenderDetect) {
            setTimeout(() => ensureAiModelsLoaded(), 1200);
        }
        setInterval(() => {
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
