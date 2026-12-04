// ==UserScript==
// @name         Azar 純淨視訊、效能優化與 AI 性別濾男助手
// @namespace    https://azarlive.com/
// @version      1.6.0
// @description  本地 AI 偵測對方頭像與視訊鏡頭判斷性別，是男生自動跳過；設定五大分類分頁、縮小時只顯示功能符號、安全隱藏原介面保留雙方鏡頭並優化網站流暢度
// @match        https://azarlive.com/*
// @run-at       document-start
// @require      https://cdn.jsdelivr.net/npm/@vladmandic/face-api/dist/face-api.js
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      cdn.jsdelivr.net
// @connect      unpkg.com
// @connect      *
// ==/UserScript==

(function () {
    'use strict';

    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    // 保存原生計時與時間 API（腳本自身 UI 與 AI 排程使用原生函式，不受加速影響）
    const origSetTimeout = pageWin.setTimeout.bind(pageWin);
    const origClearTimeout = pageWin.clearTimeout.bind(pageWin);
    const origSetInterval = pageWin.setInterval.bind(pageWin);
    const origClearInterval = pageWin.clearInterval.bind(pageWin);
    const origPerfNow = pageWin.performance.now.bind(pageWin.performance);
    const origDateNow = pageWin.Date.now.bind(pageWin.Date);

    const MODEL_CDN_LIST = [
        'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model',
        'https://unpkg.com/@vladmandic/face-api/model',
    ];

    const STORAGE_KEYS = {
        CAM_ID: 'azar_helper_cam_id',
        FACING: 'azar_helper_facing',
        CAM_QUALITY: 'azar_helper_cam_quality',
        PERF_MODE: 'azar_helper_perf_mode',
        SPEEDUP: 'azar_helper_speedup',
        MULTIPLIER: 'azar_helper_multiplier',
        WARP_DATE: 'azar_helper_warp_date',
        SKIP_SEL: 'azar_helper_skip_selector',
        CANCEL_SEL: 'azar_helper_cancel_selector',
        CLEAN_UI: 'azar_helper_clean_ui',
        CLEAN_VIDEO_ONLY: 'azar_helper_clean_video_only',
        MINIMIZED: 'azar_helper_minimized',
        ACTIVE_TAB: 'azar_helper_active_tab',
        AI_ENABLED: 'azar_helper_ai_enabled',
        AI_VIDEO: 'azar_helper_ai_video',
        AI_AVATAR: 'azar_helper_ai_avatar',
        AI_THRESHOLD: 'azar_helper_ai_threshold',
        AI_STREAK: 'azar_helper_ai_streak',
        AI_INTERVAL: 'azar_helper_ai_interval',
    };

    const VALID_TABS = ['cam', 'ai', 'ui', 'bind', 'cool'];

    const CAM_QUALITY_PRESETS = {
        smooth: { width: { ideal: 640, max: 640 }, height: { ideal: 480, max: 480 }, frameRate: { ideal: 20, max: 20 } },
        balanced: { width: { ideal: 960, max: 1280 }, height: { ideal: 540, max: 720 }, frameRate: { ideal: 24, max: 24 } },
        original: null,
    };

    const savedTab = localStorage.getItem(STORAGE_KEYS.ACTIVE_TAB);

    const state = {
        selectedDeviceId: localStorage.getItem(STORAGE_KEYS.CAM_ID) || '',
        facingMode: localStorage.getItem(STORAGE_KEYS.FACING) || 'user',
        camQuality: localStorage.getItem(STORAGE_KEYS.CAM_QUALITY) || 'balanced',
        perfMode: localStorage.getItem(STORAGE_KEYS.PERF_MODE) !== 'false',
        speedupEnabled: localStorage.getItem(STORAGE_KEYS.SPEEDUP) !== 'false',
        speedMultiplier: Number(localStorage.getItem(STORAGE_KEYS.MULTIPLIER)) || 5,
        warpDateNow: localStorage.getItem(STORAGE_KEYS.WARP_DATE) === 'true',
        skipSelector: localStorage.getItem(STORAGE_KEYS.SKIP_SEL) || '',
        cancelSelector: localStorage.getItem(STORAGE_KEYS.CANCEL_SEL) || '',
        cleanUiEnabled: localStorage.getItem(STORAGE_KEYS.CLEAN_UI) !== 'false',
        cleanOnlyInVideo: localStorage.getItem(STORAGE_KEYS.CLEAN_VIDEO_ONLY) !== 'false',
        minimized: localStorage.getItem(STORAGE_KEYS.MINIMIZED) !== 'false',
        activeTab: VALID_TABS.includes(savedTab) ? savedTab : 'cam',

        // AI 性別偵測設定與狀態
        aiEnabled: localStorage.getItem(STORAGE_KEYS.AI_ENABLED) === 'true',
        aiDetectVideo: localStorage.getItem(STORAGE_KEYS.AI_VIDEO) !== 'false',
        aiDetectAvatar: localStorage.getItem(STORAGE_KEYS.AI_AVATAR) !== 'false',
        aiThreshold: Number(localStorage.getItem(STORAGE_KEYS.AI_THRESHOLD)) || 0.75,
        aiRequiredStreak: Number(localStorage.getItem(STORAGE_KEYS.AI_STREAK)) || 2,
        aiIntervalMs: Number(localStorage.getItem(STORAGE_KEYS.AI_INTERVAL)) || 1000,
        aiModelState: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        aiBusy: false,
        aiMaleStreak: 0,
        aiLastPartnerKey: '',
        aiLastSkipAt: 0,
        aiLastStatusText: '尚未啟動',
        aiLoopTimer: null,
        lobbyImageSrcs: new Set(),
        checkedAvatars: new Map(),

        perfOffsetMs: 0,
        dateOffsetMs: 0,
        peerConnections: new Set(),
        localStreams: new Set(),
        localTrackIds: new Set(),
        remoteTrackIds: new Set(),
        pendingCooldownTimers: new Map(),
        switching: false,
        pickingTarget: null, // 'skip' | 'cancel' | null
        settingsOpen: false,
    };

    // ==================== 1. 低負載冷卻計時器加速 ====================
    pageWin.setTimeout = function (callback, delay, ...args) {
        const ms = Number(delay) || 0;
        const isCooldownRange = ms >= 900 && ms <= 12000 && typeof callback === 'function';
        const effectiveDelay =
            state.speedupEnabled && isCooldownRange
                ? Math.max(120, Math.round(ms / state.speedMultiplier))
                : ms;

        if (!isCooldownRange) {
            return origSetTimeout(callback, effectiveDelay, ...args);
        }

        let timerId;
        const wrapped = () => {
            state.pendingCooldownTimers.delete(timerId);
            callback.apply(pageWin, args);
        };
        timerId = origSetTimeout(wrapped, effectiveDelay);
        state.pendingCooldownTimers.set(timerId, () => {
            origClearTimeout(timerId);
            state.pendingCooldownTimers.delete(timerId);
            try {
                callback.apply(pageWin, args);
            } catch (_) {}
        });
        return timerId;
    };

    pageWin.clearTimeout = function (id) {
        state.pendingCooldownTimers.delete(id);
        return origClearTimeout(id);
    };

    pageWin.setInterval = function (callback, delay, ...args) {
        const ms = Number(delay) || 0;
        const isOneSecTick = ms >= 950 && ms <= 3000;
        const effectiveDelay =
            state.speedupEnabled && isOneSecTick
                ? Math.max(200, Math.round(ms / state.speedMultiplier))
                : ms;
        return origSetInterval(callback, effectiveDelay, ...args);
    };

    pageWin.clearInterval = function (id) {
        return origClearInterval(id);
    };

    pageWin.performance.now = function () {
        return origPerfNow() + state.perfOffsetMs;
    };

    pageWin.Date.now = function () {
        return state.warpDateNow ? origDateNow() + state.dateOffsetMs : origDateNow();
    };

    function unlockElement(el) {
        if (!el) return;
        el.disabled = false;
        el.removeAttribute('disabled');
        el.removeAttribute('aria-disabled');
    }

    function flushCooldown(silent = false) {
        state.perfOffsetMs += 15000;
        if (state.warpDateNow) {
            state.dateOffsetMs += 15000;
        }

        const runners = Array.from(state.pendingCooldownTimers.values());
        runners.forEach((run) => run());

        document.querySelectorAll('button[disabled], [aria-disabled="true"]').forEach((el) => {
            if (!el.closest('#azar-helper-root')) unlockElement(el);
        });

        if (!silent) {
            showToast(`⚡ 已快進 15 秒並清零 ${runners.length} 項倒數`);
        }
    }

    // ==================== 2. 觸發原站「跳過下一個」與「取消配對」 ====================
    function clickElementRobust(btn) {
        if (!btn) return false;
        const rawBtn = btn.wrappedJSObject || btn;
        const wasDisabled = rawBtn.disabled || rawBtn.getAttribute('aria-disabled') === 'true';
        unlockElement(rawBtn);

        try {
            rawBtn.click();
        } catch (_) {}

        if (wasDisabled) {
            const reactPropsKey = Object.keys(rawBtn).find((k) => k.startsWith('__reactProps$'));
            if (reactPropsKey && typeof rawBtn[reactPropsKey]?.onClick === 'function') {
                try {
                    rawBtn[reactPropsKey].onClick(new MouseEvent('click', { bubbles: true }));
                } catch (_) {}
            }
        }
        return true;
    }

    function findButtonBySelectorOrKeywords(customSelector, keywords) {
        if (customSelector) {
            try {
                const bound = document.querySelector(customSelector);
                if (bound && !bound.closest('#azar-helper-root')) return bound;
            } catch (_) {}
        }

        const candidates = document.querySelectorAll('button, [role="button"]');
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            if (el.closest('#azar-helper-root')) continue;
            const text = (
                el.innerText ||
                el.getAttribute('aria-label') ||
                el.getAttribute('title') ||
                el.getAttribute('data-testid') ||
                ''
            ).toLowerCase();
            if (keywords.some((k) => text.includes(k))) {
                return el;
            }
        }
        return null;
    }

    function triggerSkipNext(customToastMsg = '') {
        flushCooldown(true);

        const skipKeywords = ['next', 'skip', '下一個', '下一位', '跳過', '換人', '換下'];
        const btn = findButtonBySelectorOrKeywords(state.skipSelector, skipKeywords);

        if (btn) {
            clickElementRobust(btn);
            showToast(customToastMsg || '⏭️ 已清冷卻並觸發「下一個」');
            return true;
        }

        try {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }));
            pageWin.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }));
        } catch (_) {}

        showToast('⚠️ 找不到跳過鈕，請到 ⚙️ → 🎯 按鈕 綁定', 3000);
        return false;
    }

    function triggerCancelMatch() {
        const cancelKeywords = [
            'cancel', 'stop', 'end', 'leave', 'exit', 'close', 'hangup', 'disconnect',
            '取消', '停止', '結束', '離開', '掛斷', '關閉', '返回', '退出',
        ];
        const btn = findButtonBySelectorOrKeywords(state.cancelSelector, cancelKeywords);

        if (btn) {
            clickElementRobust(btn);
            showToast('🛑 已觸發「取消配對」');
            return;
        }

        showToast('⚠️ 找不到取消鈕，請到 ⚙️ → 🎯 按鈕 綁定', 3000);
    }

    // ==================== 3. 純淨介面（保留雙方視訊）與網站效能優化 ====================
    function hasActiveLocalStream() {
        for (const stream of state.localStreams) {
            if (stream.getTracks().some((t) => t.readyState === 'live')) return true;
            state.localStreams.delete(stream);
        }
        return false;
    }

    function hasActivePeerConnection() {
        for (const pc of state.peerConnections) {
            if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
                state.peerConnections.delete(pc);
            } else {
                return true;
            }
        }
        return false;
    }

    function isInVideoSession() {
        const videos = document.getElementsByTagName('video');
        for (let i = 0; i < videos.length; i++) {
            const v = videos[i];
            if (!v.closest('#azar-helper-root') && v.srcObject) return true;
        }
        return hasActiveLocalStream() || hasActivePeerConnection();
    }

    function applyPerfMode() {
        if (!document.body) return;
        document.body.classList.toggle('azar-perf-mode', state.perfMode);
    }

    function snapshotLobbyImages() {
        const imgs = document.getElementsByTagName('img');
        for (let i = 0; i < imgs.length; i++) {
            const src = imgs[i].currentSrc || imgs[i].src;
            if (src) state.lobbyImageSrcs.add(src);
        }
    }

    function syncCleanUiMode() {
        if (!document.body) return;

        const inVideoSession = isInVideoSession();
        if (!inVideoSession) {
            // 在首頁／大廳時記錄既有圖片，避免 AI 誤掃站內圖示或自己的頭像
            snapshotLobbyImages();
        }

        if (!state.cleanUiEnabled || state.pickingTarget) {
            document.body.classList.remove('azar-clean-active');
            return;
        }

        let hasVisibleMedia = false;

        const videos = document.getElementsByTagName('video');
        for (let i = 0; i < videos.length; i++) {
            const v = videos[i];
            if (v.closest('#azar-helper-root')) continue;
            if (v.srcObject) {
                hasVisibleMedia = true;
            } else {
                const rect = v.getBoundingClientRect();
                if (rect.width >= 30 && rect.height >= 30) {
                    hasVisibleMedia = true;
                }
                if (state.perfMode && !v.paused && v.readyState >= 2) {
                    try {
                        v.pause();
                    } catch (_) {}
                }
            }
        }

        const canvases = document.getElementsByTagName('canvas');
        for (let i = 0; i < canvases.length; i++) {
            const c = canvases[i];
            if (c.closest('#azar-helper-root')) continue;
            const rect = c.getBoundingClientRect();
            const isVideoCanvas =
                (rect.width >= 60 && rect.height >= 60) ||
                (c.width >= 120 && c.height >= 120);

            if (isVideoCanvas) {
                if (!c.classList.contains('azar-keep-visible')) {
                    c.classList.add('azar-keep-visible');
                }
                hasVisibleMedia = true;
            } else if (c.classList.contains('azar-keep-visible')) {
                c.classList.remove('azar-keep-visible');
            }
        }

        const shouldHide =
            hasVisibleMedia && (!state.cleanOnlyInVideo || inVideoSession);

        document.body.classList.toggle('azar-clean-active', shouldHide);
    }

    // ==================== 4. 攔截 WebRTC 與攝影機（追蹤本地／遠端視訊軌） ====================
    const OrigRTCPeerConnection = pageWin.RTCPeerConnection || pageWin.webkitRTCPeerConnection;
    if (OrigRTCPeerConnection) {
        const WrappedPC = function (...args) {
            const pc = new OrigRTCPeerConnection(...args);
            state.peerConnections.add(pc);
            origSetTimeout(syncCleanUiMode, 150);

            pc.addEventListener('track', (ev) => {
                if (ev.track && ev.track.kind === 'video') {
                    const tid = ev.track.id;
                    state.remoteTrackIds.add(tid);
                    ev.track.addEventListener('ended', () => {
                        state.remoteTrackIds.delete(tid);
                    });
                }
            });

            pc.addEventListener('connectionstatechange', () => {
                if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
                    state.peerConnections.delete(pc);
                    origSetTimeout(syncCleanUiMode, 200);
                }
            });
            return pc;
        };
        WrappedPC.prototype = OrigRTCPeerConnection.prototype;
        Object.setPrototypeOf(WrappedPC, OrigRTCPeerConnection);
        pageWin.RTCPeerConnection = WrappedPC;
    }

    function applyQualityConstraint(videoObj) {
        const preset = CAM_QUALITY_PRESETS[state.camQuality];
        if (!preset) return videoObj;
        return {
            ...videoObj,
            width: preset.width,
            height: preset.height,
            frameRate: preset.frameRate,
        };
    }

    function registerLocalStream(stream) {
        if (!stream) return;
        const vTracks = stream.getVideoTracks();
        if (vTracks.length > 0) {
            state.localStreams.add(stream);
            vTracks.forEach((t) => state.localTrackIds.add(t.id));
            origSetTimeout(syncCleanUiMode, 150);
        }
    }

    let origGetUserMedia = null;
    if (pageWin.navigator?.mediaDevices?.getUserMedia) {
        origGetUserMedia = pageWin.navigator.mediaDevices.getUserMedia.bind(pageWin.navigator.mediaDevices);

        pageWin.navigator.mediaDevices.getUserMedia = async function (constraints) {
            const modified = constraints ? { ...constraints } : {};
            if (modified.video) {
                let videoConstraint =
                    typeof modified.video === 'object' ? { ...modified.video } : {};
                videoConstraint = applyQualityConstraint(videoConstraint);

                if (state.selectedDeviceId) {
                    videoConstraint.deviceId = { exact: state.selectedDeviceId };
                    delete videoConstraint.facingMode;
                } else if (state.facingMode && !videoConstraint.deviceId) {
                    videoConstraint.facingMode = { ideal: state.facingMode };
                }
                modified.video = videoConstraint;
            }

            try {
                const stream = await origGetUserMedia(modified);
                registerLocalStream(stream);
                return stream;
            } catch (err) {
                console.warn('[AzarHelper] 自訂鏡頭參數套用失敗，退回預設:', err);
                const fallback = await origGetUserMedia(constraints);
                registerLocalStream(fallback);
                return fallback;
            }
        };
    }

    function stopCurrentLocalVideoTracks() {
        for (const stream of state.localStreams) {
            stream.getVideoTracks().forEach((t) => {
                try {
                    t.stop();
                } catch (_) {}
            });
        }
    }

    async function acquireVideoStream(baseConstraint) {
        const optimized = applyQualityConstraint(baseConstraint);
        try {
            return await origGetUserMedia({ video: optimized, audio: false });
        } catch (_) {
            try {
                return await origGetUserMedia({ video: baseConstraint, audio: false });
            } catch (err2) {
                stopCurrentLocalVideoTracks();
                await new Promise((resolve) => origSetTimeout(resolve, 150));
                return await origGetUserMedia({ video: baseConstraint, audio: false });
            }
        }
    }

    async function applyVideoTrack(newVideoTrack) {
        state.localTrackIds.add(newVideoTrack.id);
        let replacedCount = 0;

        for (const pc of state.peerConnections) {
            const senders = pc.getSenders ? pc.getSenders() : [];
            for (const sender of senders) {
                if (sender.track && sender.track.kind === 'video') {
                    await sender.replaceTrack(newVideoTrack);
                    replacedCount++;
                }
            }
            if (replacedCount === 0 && pc.getTransceivers) {
                for (const t of pc.getTransceivers()) {
                    if (t.sender && t.receiver?.track?.kind === 'video') {
                        await t.sender.replaceTrack(newVideoTrack);
                        replacedCount++;
                    }
                }
            }
        }

        for (const stream of state.localStreams) {
            const oldTracks = stream.getVideoTracks();
            oldTracks.forEach((t) => {
                stream.removeTrack(t);
                if (t !== newVideoTrack) {
                    try {
                        t.stop();
                    } catch (_) {}
                }
            });
            const cloned = newVideoTrack.clone();
            state.localTrackIds.add(cloned.id);
            stream.addTrack(cloned);
        }

        origSetTimeout(syncCleanUiMode, 120);
        return replacedCount;
    }

    async function switchCameraByDeviceId(deviceId, labelHint = '') {
        if (!origGetUserMedia || state.switching) return;
        state.switching = true;
        try {
            const newStream = await acquireVideoStream({ deviceId: { exact: deviceId } });
            const newTrack = newStream.getVideoTracks()[0];
            if (!newTrack) throw new Error('無法取得視訊畫面');

            state.selectedDeviceId = deviceId;
            localStorage.setItem(STORAGE_KEYS.CAM_ID, deviceId);

            await applyVideoTrack(newTrack);
            showToast(`📷 ${labelHint || newTrack.label || '已切換鏡頭'}`);
            syncCameraSelect();
        } catch (err) {
            console.error('[AzarHelper] 切換鏡頭失敗:', err);
            showToast(`⚠️ 切換失敗：${err.message || '請確認鏡頭權限'}`);
        } finally {
            state.switching = false;
        }
    }

    async function cycleNextCamera() {
        if (!origGetUserMedia || !pageWin.navigator?.mediaDevices?.enumerateDevices) {
            showToast('⚠️ 瀏覽器不支援鏡頭切換');
            return;
        }
        if (state.switching) return;

        try {
            const devices = await pageWin.navigator.mediaDevices.enumerateDevices();
            const cams = devices.filter((d) => d.kind === 'videoinput');

            if (cams.length >= 2) {
                let currentId = state.selectedDeviceId;
                if (!currentId) {
                    for (const stream of state.localStreams) {
                        const track = stream.getVideoTracks()[0];
                        const id = track?.getSettings?.().deviceId;
                        if (id) {
                            currentId = id;
                            break;
                        }
                    }
                }
                const curIdx = cams.findIndex((c) => c.deviceId === currentId);
                const nextIdx = (curIdx + 1) % cams.length;
                const nextCam = cams[nextIdx];
                const label = `${nextCam.label || `攝影機 ${nextIdx + 1}`} (${nextIdx + 1}/${cams.length})`;
                await switchCameraByDeviceId(nextCam.deviceId, label);
                return;
            }

            state.switching = true;
            const nextFacing = state.facingMode === 'user' ? 'environment' : 'user';
            const newStream = await acquireVideoStream({ facingMode: { exact: nextFacing } });
            const newTrack = newStream.getVideoTracks()[0];
            if (!newTrack) throw new Error('無法取得視訊畫面');

            state.facingMode = nextFacing;
            state.selectedDeviceId = newTrack.getSettings?.().deviceId || '';
            localStorage.setItem(STORAGE_KEYS.FACING, nextFacing);
            if (state.selectedDeviceId) {
                localStorage.setItem(STORAGE_KEYS.CAM_ID, state.selectedDeviceId);
            }

            await applyVideoTrack(newTrack);
            showToast(nextFacing === 'environment' ? '📷 已切換：後置鏡頭' : '📷 已切換：前置鏡頭');
            syncCameraSelect();
        } catch (err) {
            console.error('[AzarHelper] 輪換鏡頭失敗:', err);
            showToast(`⚠️ 切換失敗：${err.message || '請先進入配對並授權鏡頭'}`);
        } finally {
            state.switching = false;
        }
    }

    // ==================== 5. 本地 AI 性別偵測引擎（視訊鏡頭 ＋ 對方頭像） ====================
    let aiCaptureCanvas = null;
    let aiCaptureCtx = null;

    function getCaptureCanvas(w, h) {
        if (!aiCaptureCanvas) {
            aiCaptureCanvas = document.createElement('canvas');
            aiCaptureCtx = aiCaptureCanvas.getContext('2d', { willReadFrequently: true });
        }
        if (aiCaptureCanvas.width !== w) aiCaptureCanvas.width = w;
        if (aiCaptureCanvas.height !== h) aiCaptureCanvas.height = h;
        return { canvas: aiCaptureCanvas, ctx: aiCaptureCtx };
    }

    // 使用 GM_xmlhttpRequest 包裝成標準 Response，繞過網站 CSP 與 CORS
    function gmFetch(input) {
        const url = typeof input === 'string' ? input : input.url;
        if (typeof GM_xmlhttpRequest !== 'function') {
            return fetch(url);
        }
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                responseType: 'arraybuffer',
                timeout: 20000,
                onload: (res) => {
                    const status = res.status || 200;
                    resolve(
                        new Response(res.response, {
                            status,
                            statusText: res.statusText || '',
                        })
                    );
                },
                onerror: () => reject(new Error('GM_xmlhttpRequest 網路錯誤')),
                ontimeout: () => reject(new Error('模型下載逾時')),
            });
        });
    }

    function loadCrossOriginImageToCanvas(url) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') {
                reject(new Error('缺少 GM_xmlhttpRequest 權限'));
                return;
            }
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                responseType: 'blob',
                timeout: 8000,
                onload: (res) => {
                    if (res.status < 200 || res.status >= 300 || !res.response) {
                        reject(new Error('頭像下載失敗'));
                        return;
                    }
                    const blobUrl = URL.createObjectURL(res.response);
                    const img = new Image();
                    img.onload = () => {
                        const maxDim = 240;
                        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
                        const w = Math.max(32, Math.round((img.naturalWidth || 160) * scale));
                        const h = Math.max(32, Math.round((img.naturalHeight || 160) * scale));
                        const { canvas, ctx } = getCaptureCanvas(w, h);
                        ctx.drawImage(img, 0, 0, w, h);
                        URL.revokeObjectURL(blobUrl);
                        resolve(canvas);
                    };
                    img.onerror = () => {
                        URL.revokeObjectURL(blobUrl);
                        reject(new Error('頭像解碼失敗'));
                    };
                    img.src = blobUrl;
                },
                onerror: () => reject(new Error('頭像抓取失敗')),
                ontimeout: () => reject(new Error('頭像抓取逾時')),
            });
        });
    }

    function updateAiStatusUI(text) {
        state.aiLastStatusText = text;
        const el = document.getElementById('azar-ai-status');
        if (el) el.textContent = text;
    }

    async function ensureAiModelsLoaded(forceRetry = false) {
        if (typeof faceapi === 'undefined') {
            state.aiModelState = 'error';
            updateAiStatusUI('⚠️ face-api.js 未載入（請確認 Tampermonkey 網路權限）');
            return false;
        }
        if (state.aiModelState === 'ready' && !forceRetry) return true;
        if (state.aiModelState === 'loading') return false;

        state.aiModelState = 'loading';
        updateAiStatusUI('⏳ 首次下載輕量 AI 模型中（約 600KB）...');

        try {
            if (faceapi.env && typeof faceapi.env.monkeyPatch === 'function') {
                faceapi.env.monkeyPatch({ fetch: gmFetch });
            }

            let loaded = false;
            let lastErr = null;
            for (const baseUrl of MODEL_CDN_LIST) {
                try {
                    await Promise.all([
                        faceapi.nets.tinyFaceDetector.loadFromUri(baseUrl),
                        faceapi.nets.ageGenderNet.loadFromUri(baseUrl),
                    ]);
                    loaded = true;
                    break;
                } catch (err) {
                    lastErr = err;
                    console.warn('[AzarHelper] 模型來源失敗，嘗試備援 CDN:', baseUrl, err);
                }
            }

            if (!loaded) throw lastErr || new Error('所有模型 CDN 均無法連線');

            state.aiModelState = 'ready';
            updateAiStatusUI('✅ AI 模型就緒，進入配對後自動偵測');
            return true;
        } catch (err) {
            state.aiModelState = 'error';
            console.error('[AzarHelper] AI 模型載入失敗:', err);
            updateAiStatusUI(`⚠️ 模型載入失敗：${err.message || '請點重試'}`);
            return false;
        }
    }

    function isLocalVideoElement(video) {
        const stream = video.srcObject;
        if (!stream || typeof stream.getVideoTracks !== 'function') return false;
        if (state.localStreams.has(stream)) return true;
        const tracks = stream.getVideoTracks();
        return tracks.some((t) => state.localTrackIds.has(t.id));
    }

    function findRemoteVideoElement() {
        const videos = document.getElementsByTagName('video');
        let bestCandidate = null;
        let bestScore = -1;

        for (let i = 0; i < videos.length; i++) {
            const v = videos[i];
            if (v.closest('#azar-helper-root')) continue;
            if (v.readyState < 2 || v.videoWidth < 64 || v.videoHeight < 64) continue;
            if (isLocalVideoElement(v)) continue;

            const stream = v.srcObject;
            const tracks = stream && typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
            const isExplicitRemote = tracks.some((t) => state.remoteTrackIds.has(t.id));
            const rect = v.getBoundingClientRect();
            const area = rect.width * rect.height;

            // 優先選擇明確來自 WebRTC 遠端軌道的視訊，其次依畫面面積最大者判斷
            const score = (isExplicitRemote ? 1e9 : 0) + (stream ? 1e7 : 0) + area;
            if (score > bestScore) {
                bestScore = score;
                bestCandidate = v;
            }
        }
        return bestCandidate;
    }

    function findPartnerAvatarImage() {
        const imgs = document.getElementsByTagName('img');
        let bestImg = null;
        let bestArea = 0;

        for (let i = 0; i < imgs.length; i++) {
            const img = imgs[i];
            if (img.closest('#azar-helper-root')) continue;
            if (!img.complete || img.naturalWidth < 48 || img.naturalHeight < 48) continue;

            const src = img.currentSrc || img.src;
            if (!src || src.startsWith('data:image/svg') || /\.svg(\?|$)/i.test(src)) continue;
            if (state.lobbyImageSrcs.has(src)) continue;
            if (state.checkedAvatars.has(src)) continue;

            const rect = img.getBoundingClientRect();
            if (rect.width < 36 || rect.height < 36 || rect.width > 420 || rect.height > 420) continue;

            // 過濾極度細長的橫幅圖，頭像比例通常接近正方形或直向
            const ratio = rect.width / rect.height;
            if (ratio < 0.5 || ratio > 2.0) continue;

            const area = rect.width * rect.height;
            if (area > bestArea) {
                bestArea = area;
                bestImg = img;
            }
        }
        return bestImg;
    }

    async function runGenderInferenceOnCanvas(canvas) {
        const options = new faceapi.TinyFaceDetectorOptions({
            inputSize: 160,
            scoreThreshold: 0.42,
        });
        const result = await faceapi.detectSingleFace(canvas, options).withAgeAndGender();
        if (!result) return null;
        return {
            gender: result.gender, // 'male' | 'female'
            prob: Number(result.genderProbability || 0),
        };
    }

    function handleAiDetectionResult(res, sourceLabel, isStaticAvatar) {
        const pct = Math.round(res.prob * 100);
        const now = origDateNow();

        if (res.gender === 'female') {
            state.aiMaleStreak = 0;
            updateAiStatusUI(`✅ ${sourceLabel}：女生 (${pct}%) → 保留通話`);
            return;
        }

        if (res.gender === 'male') {
            if (res.prob < state.aiThreshold) {
                updateAiStatusUI(`🤔 ${sourceLabel}：疑似男生 (${pct}% < 門檻 ${Math.round(state.aiThreshold * 100)}%)`);
                return;
            }

            if (isStaticAvatar) {
                updateAiStatusUI(`🚫 ${sourceLabel}：男生 (${pct}%) → 自動跳過`);
                if (now - state.aiLastSkipAt >= 3500) {
                    state.aiLastSkipAt = now;
                    state.aiMaleStreak = 0;
                    triggerSkipNext(`🤖 頭像偵測為男生 (${pct}%) → 自動跳過`);
                }
                return;
            }

            state.aiMaleStreak += 1;
            if (state.aiMaleStreak >= state.aiRequiredStreak) {
                updateAiStatusUI(`🚫 ${sourceLabel}：男生 (${pct}%) → 已自動跳過`);
                if (now - state.aiLastSkipAt >= 3500) {
                    state.aiLastSkipAt = now;
                    state.aiMaleStreak = 0;
                    triggerSkipNext(`🤖 視訊偵測為男生 (${pct}%) → 自動跳過`);
                }
            } else {
                updateAiStatusUI(`⚠️ ${sourceLabel}：男生 (${pct}%) 確認中 (${state.aiMaleStreak}/${state.aiRequiredStreak})`);
            }
        }
    }

    async function runAiScanTick() {
        if (!state.aiEnabled || state.aiBusy || state.pickingTarget) return;
        if (state.aiModelState !== 'ready') return;

        // 剛觸發完自動跳過後冷卻 3.5 秒，避免連續誤跳下一位
        if (origDateNow() - state.aiLastSkipAt < 3500) return;

        if (!isInVideoSession()) {
            state.aiMaleStreak = 0;
            state.aiLastPartnerKey = '';
            return;
        }

        state.aiBusy = true;
        try {
            // 1. 優先偵測對方視訊畫面
            const remoteVideo = state.aiDetectVideo ? findRemoteVideoElement() : null;
            if (remoteVideo) {
                const trackId =
                    remoteVideo.srcObject?.getVideoTracks?.()[0]?.id ||
                    `${remoteVideo.videoWidth}x${remoteVideo.videoHeight}`;

                if (trackId !== state.aiLastPartnerKey) {
                    state.aiLastPartnerKey = trackId;
                    state.aiMaleStreak = 0;
                }

                const maxW = 240;
                const scale = Math.min(1, maxW / remoteVideo.videoWidth);
                const w = Math.max(64, Math.round(remoteVideo.videoWidth * scale));
                const h = Math.max(64, Math.round(remoteVideo.videoHeight * scale));
                const { canvas, ctx } = getCaptureCanvas(w, h);
                ctx.drawImage(remoteVideo, 0, 0, w, h);

                const res = await runGenderInferenceOnCanvas(canvas);
                if (res) {
                    handleAiDetectionResult(res, '視訊', false);
                    return;
                }
                updateAiStatusUI('👀 視訊偵測中（畫面尚未拍到清晰人臉）');
            }

            // 2. 若對方視訊尚未拍到臉或仍在配對，改掃描對方頭像圖片
            if (state.aiDetectAvatar) {
                const avatarImg = findPartnerAvatarImage();
                if (avatarImg) {
                    const src = avatarImg.currentSrc || avatarImg.src;
                    // 避免記憶體累積過大
                    if (state.checkedAvatars.size > 120) state.checkedAvatars.clear();
                    state.checkedAvatars.set(src, 'checked');

                    try {
                        const avatarCanvas = await loadCrossOriginImageToCanvas(src);
                        const res = await runGenderInferenceOnCanvas(avatarCanvas);
                        if (res) {
                            handleAiDetectionResult(res, '頭像', true);
                        }
                    } catch (_) {}
                }
            }
        } catch (err) {
            console.warn('[AzarHelper] AI 掃描異常:', err);
        } finally {
            state.aiBusy = false;
        }
    }

    function restartAiLoop() {
        if (state.aiLoopTimer) {
            origClearInterval(state.aiLoopTimer);
            state.aiLoopTimer = null;
        }
        if (!state.aiEnabled) {
            state.aiMaleStreak = 0;
            updateAiStatusUI('已暫停 AI 偵測');
            return;
        }

        ensureAiModelsLoaded(false).then((ok) => {
            if (ok && state.aiEnabled && !state.aiLoopTimer) {
                state.aiLoopTimer = origSetInterval(runAiScanTick, state.aiIntervalMs);
            }
        });
    }

    // ==================== 6. 點選畫面綁定原站按鈕（跳過／取消配對） ====================
    function buildUniqueSelector(el) {
        if (!el || el.nodeType !== 1) return '';
        if (el.id) return `#${CSS.escape(el.id)}`;

        const attrs = ['data-testid', 'aria-label', 'name', 'title'];
        for (const attr of attrs) {
            const val = el.getAttribute(attr);
            if (val) {
                const sel = `${el.tagName.toLowerCase()}[${attr}="${CSS.escape(val)}"]`;
                if (document.querySelectorAll(sel).length === 1) return sel;
            }
        }

        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
            let part = cur.tagName.toLowerCase();
            if (cur.parentElement) {
                const siblings = Array.from(cur.parentElement.children).filter(
                    (s) => s.tagName === cur.tagName
                );
                if (siblings.length > 1) {
                    part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
                }
            }
            parts.unshift(part);
            const candidate = parts.join(' > ');
            if (document.querySelectorAll(candidate).length === 1) return candidate;
            cur = cur.parentElement;
        }
        return parts.join(' > ');
    }

    function startPickButton(targetType) {
        state.pickingTarget = targetType;
        toggleSettings(false);
        syncCleanUiMode();

        const label = targetType === 'skip' ? '跳過／下一個' : '取消配對／結束';
        showToast(`🎯 已暫時顯示原介面，請點一下「${label}」按鈕`, 4500);

        const onPick = (e) => {
            if (!state.pickingTarget) return;
            if (e.target.closest('#azar-helper-root')) return;

            e.preventDefault();
            e.stopPropagation();
            const currentTarget = state.pickingTarget;
            state.pickingTarget = null;
            window.removeEventListener('click', onPick, true);

            const targetBtn = e.target.closest('button, [role="button"]') || e.target;
            const selector = buildUniqueSelector(targetBtn);

            if (currentTarget === 'skip') {
                state.skipSelector = selector;
                localStorage.setItem(STORAGE_KEYS.SKIP_SEL, selector);
                const input = document.getElementById('azar-skip-sel');
                if (input) input.value = selector;
                showToast('✅ 已綁定「跳過下一個」按鈕');
            } else {
                state.cancelSelector = selector;
                localStorage.setItem(STORAGE_KEYS.CANCEL_SEL, selector);
                const input = document.getElementById('azar-cancel-sel');
                if (input) input.value = selector;
                showToast('✅ 已綁定「取消配對」按鈕');
            }

            syncCleanUiMode();
        };

        window.addEventListener('click', onPick, true);
    }

    // ==================== 7. 工具列與五大分類分頁設定面板 ====================
    let toastTimer = null;
    function showToast(msg, duration = 2200) {
        const el = document.getElementById('azar-toast');
        if (!el) return;
        el.textContent = msg;
        el.classList.add('show');
        origClearTimeout(toastTimer);
        toastTimer = origSetTimeout(() => el.classList.remove('show'), duration);
    }

    async function syncCameraSelect() {
        const select = document.getElementById('azar-cam-select');
        if (!select || !pageWin.navigator?.mediaDevices?.enumerateDevices) return;

        try {
            const devices = await pageWin.navigator.mediaDevices.enumerateDevices();
            const cams = devices.filter((d) => d.kind === 'videoinput');
            select.innerHTML = '';

            if (cams.length === 0) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = '尚未授權鏡頭權限';
                select.appendChild(opt);
                return;
            }

            cams.forEach((cam, idx) => {
                const opt = document.createElement('option');
                opt.value = cam.deviceId;
                opt.textContent = cam.label || `攝影機 ${idx + 1}`;
                if (cam.deviceId === state.selectedDeviceId) opt.selected = true;
                select.appendChild(opt);
            });
        } catch (_) {}
    }

    function clampDockIntoViewport() {
        const dock = document.getElementById('azar-dock');
        if (!dock) return;
        const rect = dock.getBoundingClientRect();
        const margin = 8;
        let left = rect.left;
        let top = rect.top;

        if (left + rect.width > window.innerWidth - margin) {
            left = Math.max(margin, window.innerWidth - rect.width - margin);
        }
        if (left < margin) left = margin;

        if (top + rect.height > window.innerHeight - margin) {
            top = Math.max(margin, window.innerHeight - rect.height - margin);
        }
        if (top < margin) top = margin;

        dock.style.left = `${left}px`;
        dock.style.top = `${top}px`;
        dock.style.right = 'auto';
        dock.style.bottom = 'auto';
    }

    function applyMinimizedUI() {
        const dock = document.getElementById('azar-dock');
        const toggleBtn = document.getElementById('azar-btn-toggle');
        if (!dock || !toggleBtn) return;

        dock.classList.toggle('minimized', state.minimized);
        toggleBtn.title = state.minimized ? '拉開顯示按鈕名稱' : '縮小只顯示符號';
        toggleBtn.textContent = state.minimized ? '»' : '«';

        origSetTimeout(clampDockIntoViewport, 220);
    }

    function updateCleanUiControls() {
        const dockBtn = document.getElementById('azar-btn-clean');
        if (dockBtn) {
            dockBtn.classList.toggle('active', state.cleanUiEnabled);
            dockBtn.title = state.cleanUiEnabled ? '目前隱藏原介面（點擊恢復）' : '點擊隱藏原版視訊介面';
        }
        const checkbox = document.getElementById('azar-clean-toggle');
        if (checkbox) checkbox.checked = state.cleanUiEnabled;
    }

    function updateAiControls() {
        const dockBtn = document.getElementById('azar-btn-ai');
        if (dockBtn) {
            dockBtn.classList.toggle('active', state.aiEnabled);
            dockBtn.title = state.aiEnabled ? 'AI 濾男偵測中（點擊關閉）' : '點擊開啟 AI 偵測（男生自動跳過）';
        }
        const checkbox = document.getElementById('azar-ai-toggle');
        if (checkbox) checkbox.checked = state.aiEnabled;
    }

    function switchSettingsTab(tabKey) {
        const nextTab = VALID_TABS.includes(tabKey) ? tabKey : 'cam';
        state.activeTab = nextTab;
        localStorage.setItem(STORAGE_KEYS.ACTIVE_TAB, nextTab);

        document.querySelectorAll('#azar-settings-panel .az-tab').forEach((btn) => {
            const isActive = btn.dataset.tab === nextTab;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', String(isActive));
        });

        document.querySelectorAll('#azar-settings-panel .az-tab-panel').forEach((pane) => {
            pane.classList.toggle('active', pane.dataset.tabPanel === nextTab);
        });

        if (nextTab === 'cam') {
            syncCameraSelect();
        }
    }

    function toggleSettings(forceState) {
        const panel = document.getElementById('azar-settings-panel');
        if (!panel) return;
        state.settingsOpen = typeof forceState === 'boolean' ? forceState : !state.settingsOpen;
        panel.classList.toggle('open', state.settingsOpen);
        if (state.settingsOpen) {
            switchSettingsTab(state.activeTab);
            const dock = document.getElementById('azar-dock');
            if (dock) {
                const rect = dock.getBoundingClientRect();
                const showAbove = rect.bottom + 320 > window.innerHeight && rect.top > 220;
                panel.style.top = showAbove ? 'auto' : `${Math.min(window.innerHeight - 120, rect.bottom + 8)}px`;
                panel.style.bottom = showAbove ? `${window.innerHeight - rect.top + 8}px` : 'auto';
            }
        }
    }

    function makeDockDraggable(dock) {
        let dragging = false;
        let moved = false;
        let startX = 0;
        let startY = 0;
        let origLeft = 0;
        let origTop = 0;

        const onStart = (clientX, clientY) => {
            dragging = true;
            moved = false;
            const rect = dock.getBoundingClientRect();
            origLeft = rect.left;
            origTop = rect.top;
            startX = clientX;
            startY = clientY;
        };

        const onMove = (clientX, clientY) => {
            if (!dragging) return;
            const dx = clientX - startX;
            const dy = clientY - startY;
            if (Math.hypot(dx, dy) > 7) moved = true;
            if (!moved) return;

            const maxX = Math.max(8, window.innerWidth - dock.offsetWidth - 8);
            const maxY = Math.max(8, window.innerHeight - dock.offsetHeight - 8);
            dock.style.left = `${Math.max(8, Math.min(maxX, origLeft + dx))}px`;
            dock.style.top = `${Math.max(8, Math.min(maxY, origTop + dy))}px`;
            dock.style.right = 'auto';
            dock.style.bottom = 'auto';
        };

        const onEnd = () => {
            if (!dragging) return;
            dragging = false;
            if (moved) {
                dock.dataset.justDragged = '1';
                origSetTimeout(() => {
                    delete dock.dataset.justDragged;
                }, 90);
            }
        };

        dock.addEventListener('mousedown', (e) => onStart(e.clientX, e.clientY));
        window.addEventListener('mousemove', (e) => onMove(e.clientX, e.clientY));
        window.addEventListener('mouseup', onEnd);

        dock.addEventListener('touchstart', (e) => {
            if (e.touches.length === 1) onStart(e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: true });
        dock.addEventListener('touchmove', (e) => {
            if (dragging && e.touches.length === 1) {
                if (moved && e.cancelable) e.preventDefault();
                onMove(e.touches[0].clientX, e.touches[0].clientY);
            }
        }, { passive: false });
        dock.addEventListener('touchend', onEnd, { passive: true });
    }

    function initUI() {
        if (!document.body || document.getElementById('azar-helper-root')) return;

        const style = document.createElement('style');
        style.textContent = `
            /* 純淨視訊模式：隱藏原站介面，所有 video 與大尺寸 canvas 維持可見 */
            body.azar-clean-active {
                background: #000 !important;
            }
            body.azar-clean-active * {
                visibility: hidden !important;
                pointer-events: none !important;
            }
            body.azar-clean-active #azar-helper-root,
            body.azar-clean-active #azar-helper-root *,
            body.azar-clean-active video,
            body.azar-clean-active .azar-keep-visible {
                visibility: visible !important;
                pointer-events: auto !important;
            }
            body.azar-clean-active #azar-helper-root #azar-toast {
                pointer-events: none !important;
            }

            /* 網站效能優化模式 */
            body.azar-perf-mode *:not(#azar-helper-root):not(#azar-helper-root *) {
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
                box-shadow: none !important;
                text-shadow: none !important;
                animation-duration: 0.001ms !important;
                animation-iteration-count: 1 !important;
                transition-duration: 0.001ms !important;
            }
            body.azar-perf-mode video,
            body.azar-perf-mode canvas {
                contain: layout style;
            }

            #azar-helper-root {
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            }
            #azar-dock {
                position: fixed;
                top: 14px;
                right: 14px;
                z-index: 2147483646;
                display: inline-flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 5px;
                padding: 5px;
                max-width: calc(100vw - 16px);
                border-radius: 18px;
                background: rgba(16, 18, 24, 0.92);
                border: 1.5px solid rgba(34, 197, 94, 0.78);
                user-select: none;
                touch-action: none;
            }
            #azar-dock.minimized {
                flex-wrap: nowrap;
                border-radius: 999px;
                padding: 4px;
                gap: 4px;
            }
            #azar-btn-toggle {
                width: 34px;
                height: 34px;
                flex-shrink: 0;
                border-radius: 50%;
                border: 1px solid rgba(34, 197, 94, 0.45);
                background: rgba(34, 197, 94, 0.16);
                color: #4ade80;
                font-size: 16px;
                font-weight: 800;
                line-height: 1;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
            }
            .az-dock-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 34px;
                height: 34px;
                padding: 0 10px;
                border-radius: 999px;
                border: 1px solid transparent;
                font-size: 12px;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
                flex-shrink: 0;
                transition: padding 0.18s ease, transform 0.1s ease;
            }
            #azar-dock.minimized .az-dock-btn {
                padding: 0 6px;
            }
            .az-dock-btn:active {
                transform: scale(0.94);
            }
            .az-ico {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-size: 15px;
                line-height: 1;
            }
            .az-txt {
                display: inline-block;
                overflow: hidden;
                max-width: 72px;
                margin-left: 4px;
                opacity: 1;
                transition: max-width 0.2s ease, opacity 0.16s ease, margin-left 0.18s ease;
            }
            #azar-dock.minimized .az-txt {
                max-width: 0;
                margin-left: 0;
                opacity: 0;
            }

            #azar-btn-cam {
                background: linear-gradient(135deg, #22c55e, #14b8a6);
                color: #052e16;
            }
            #azar-btn-ai {
                background: rgba(255, 255, 255, 0.08);
                color: #d1d5db;
                border-color: rgba(255, 255, 255, 0.16);
            }
            #azar-btn-ai.active {
                background: rgba(168, 85, 247, 0.28);
                color: #e9d5ff;
                border-color: rgba(192, 132, 252, 0.72);
            }
            #azar-btn-skip {
                background: rgba(56, 189, 248, 0.22);
                color: #7dd3fc;
                border-color: rgba(56, 189, 248, 0.48);
            }
            #azar-btn-cancel {
                background: rgba(244, 63, 94, 0.22);
                color: #fda4af;
                border-color: rgba(244, 63, 94, 0.5);
            }
            #azar-btn-clean {
                background: rgba(255, 255, 255, 0.08);
                color: #d1d5db;
                border-color: rgba(255, 255, 255, 0.16);
            }
            #azar-btn-clean.active {
                background: rgba(34, 197, 94, 0.24);
                color: #86efac;
                border-color: rgba(34, 197, 94, 0.6);
            }
            #azar-btn-gear {
                background: rgba(255, 255, 255, 0.1);
                color: #e5e7eb;
                border-color: rgba(255, 255, 255, 0.16);
            }

            /* 五大分類分頁設定面板 */
            #azar-settings-panel {
                position: fixed;
                top: 64px;
                right: 14px;
                z-index: 2147483647;
                width: min(320px, calc(100vw - 20px));
                max-height: calc(100vh - 90px);
                display: none;
                flex-direction: column;
                border-radius: 14px;
                background: rgba(16, 18, 24, 0.96);
                color: #f3f4f6;
                font-size: 12.5px;
                border: 1.5px solid rgba(34, 197, 94, 0.65);
                overflow: hidden;
            }
            #azar-settings-panel.open {
                display: flex;
            }
            .az-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 11px 13px 8px;
                font-size: 13.5px;
                font-weight: 700;
            }
            .az-close {
                width: 26px;
                height: 26px;
                border-radius: 8px;
                border: none;
                background: rgba(255, 255, 255, 0.1);
                color: #d1d5db;
                cursor: pointer;
            }
            .az-tabs {
                display: grid;
                grid-template-columns: repeat(5, 1fr);
                gap: 4px;
                padding: 0 10px 10px;
                border-bottom: 1px solid rgba(255, 255, 255, 0.08);
            }
            .az-tab {
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 2px;
                padding: 5px 2px;
                border-radius: 9px;
                border: 1px solid rgba(255, 255, 255, 0.1);
                background: rgba(255, 255, 255, 0.04);
                color: #9ca3af;
                font-size: 10.5px;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
            }
            .az-tab-ico {
                font-size: 14px;
                line-height: 1.1;
            }
            .az-tab.active {
                background: rgba(34, 197, 94, 0.22);
                border-color: rgba(34, 197, 94, 0.72);
                color: #ffffff;
            }
            .az-tab-body {
                padding: 12px 13px 13px;
                overflow-y: auto;
            }
            .az-tab-panel {
                display: none;
            }
            .az-tab-panel.active {
                display: block;
            }
            .az-field {
                margin-bottom: 10px;
            }
            .az-field:last-child {
                margin-bottom: 0;
            }
            .az-label {
                display: block;
                font-size: 11.5px;
                color: #9ca3af;
                margin-bottom: 5px;
            }
            .az-row {
                display: flex;
                gap: 6px;
                align-items: center;
            }
            .az-select, .az-input {
                flex: 1;
                min-width: 0;
                padding: 6px 8px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(255, 255, 255, 0.07);
                color: #fff;
                font-size: 12px;
            }
            .az-select option {
                background: #14161d;
                color: #fff;
            }
            .az-btn {
                padding: 6px 10px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(255, 255, 255, 0.1);
                color: #fff;
                font-size: 12px;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
            }
            .az-btn-cool {
                width: 100%;
                background: rgba(250, 204, 21, 0.16);
                border-color: rgba(250, 204, 21, 0.45);
                color: #fde047;
            }
            .az-btn-ai {
                width: 100%;
                background: rgba(168, 85, 247, 0.22);
                border-color: rgba(192, 132, 252, 0.55);
                color: #f3e8ff;
            }
            .az-check {
                display: flex;
                align-items: flex-start;
                gap: 7px;
                font-size: 12px;
                color: #e5e7eb;
                cursor: pointer;
                line-height: 1.45;
            }
            .az-hint {
                margin-top: 5px;
                font-size: 11px;
                color: #9ca3af;
                line-height: 1.45;
            }
            .az-status-box {
                padding: 8px 10px;
                border-radius: 9px;
                background: rgba(255, 255, 255, 0.05);
                border: 1px solid rgba(255, 255, 255, 0.1);
                font-size: 11.5px;
                color: #e5e7eb;
                line-height: 1.45;
                word-break: break-word;
            }
            .az-kbd-box {
                padding: 7px 9px;
                border-radius: 8px;
                background: rgba(255, 255, 255, 0.05);
                border: 1px solid rgba(255, 255, 255, 0.08);
                font-size: 11px;
                color: #cbd5e1;
                line-height: 1.5;
            }
            #azar-toast {
                position: fixed;
                left: 50%;
                bottom: 28px;
                transform: translate(-50%, 14px);
                z-index: 2147483647;
                padding: 8px 14px;
                border-radius: 999px;
                background: rgba(16, 18, 24, 0.94);
                border: 1px solid rgba(34, 197, 94, 0.72);
                color: #fff;
                font-size: 12.5px;
                font-weight: 600;
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.16s ease, transform 0.16s ease;
                max-width: calc(100vw - 28px);
                text-align: center;
            }
            #azar-toast.show {
                opacity: 1;
                transform: translate(-50%, 0);
            }
        `;
        document.head.appendChild(style);

        const root = document.createElement('div');
        root.id = 'azar-helper-root';
        root.innerHTML = `
            <div id="azar-dock" title="可拖曳移動位置">
                <button id="azar-btn-toggle" type="button" aria-label="展開按鈕名稱或縮小為符號">»</button>
                <button id="azar-btn-cam" class="az-dock-btn" type="button" title="切換鏡頭">
                    <span class="az-ico">🔄</span><span class="az-txt">切鏡頭</span>
                </button>
                <button id="azar-btn-ai" class="az-dock-btn" type="button" title="AI 偵測性別（男生自動跳過）">
                    <span class="az-ico">🤖</span><span class="az-txt">AI濾男</span>
                </button>
                <button id="azar-btn-skip" class="az-dock-btn" type="button" title="清冷卻並跳過下一個 (Alt+S)">
                    <span class="az-ico">⏭️</span><span class="az-txt">下一個</span>
                </button>
                <button id="azar-btn-cancel" class="az-dock-btn" type="button" title="取消配對 / 結束通話 (Alt+X)">
                    <span class="az-ico">🛑</span><span class="az-txt">取消配對</span>
                </button>
                <button id="azar-btn-clean" class="az-dock-btn" type="button" title="隱藏原版介面（保留雙方鏡頭）">
                    <span class="az-ico">👁️</span><span class="az-txt">隱藏介面</span>
                </button>
                <button id="azar-btn-gear" class="az-dock-btn" type="button" title="開啟分類設定">
                    <span class="az-ico">⚙️</span><span class="az-txt">設定</span>
                </button>
            </div>

            <div id="azar-settings-panel">
                <div class="az-head">
                    <span>Azar 助手設定 v1.6.0</span>
                    <button id="azar-close-settings" class="az-close" type="button">✕</button>
                </div>

                <div class="az-tabs" role="tablist">
                    <button class="az-tab" type="button" role="tab" data-tab="cam"><span class="az-tab-ico">📷</span><span>鏡頭</span></button>
                    <button class="az-tab" type="button" role="tab" data-tab="ai"><span class="az-tab-ico">🤖</span><span>AI</span></button>
                    <button class="az-tab" type="button" role="tab" data-tab="ui"><span class="az-tab-ico">👁️</span><span>介面</span></button>
                    <button class="az-tab" type="button" role="tab" data-tab="bind"><span class="az-tab-ico">🎯</span><span>按鈕</span></button>
                    <button class="az-tab" type="button" role="tab" data-tab="cool"><span class="az-tab-ico">⚡</span><span>冷卻</span></button>
                </div>

                <div class="az-tab-body">
                    <!-- 分頁 1：鏡頭 -->
                    <div class="az-tab-panel" data-tab-panel="cam">
                        <div class="az-field">
                            <label class="az-label" for="azar-cam-select">指定攝影機（平時點工具列 🔄 直接輪換）：</label>
                            <div class="az-row">
                                <select id="azar-cam-select" class="az-select"></select>
                                <button id="azar-cam-refresh" class="az-btn" type="button" title="重新整理清單">↻</button>
                            </div>
                        </div>

                        <div class="az-field">
                            <label class="az-label" for="azar-cam-quality">鏡頭解析度與負載（降低卡頓與發熱）：</label>
                            <select id="azar-cam-quality" class="az-select" style="width:100%;">
                                <option value="smooth" ${state.camQuality === 'smooth' ? 'selected' : ''}>極致流暢（480p / 20fps）</option>
                                <option value="balanced" ${state.camQuality === 'balanced' ? 'selected' : ''}>均衡推薦（720p / 24fps）</option>
                                <option value="original" ${state.camQuality === 'original' ? 'selected' : ''}>原畫質（不限制）</option>
                            </select>
                            <div class="az-hint">更改畫質負載後，點一下 🔄 切鏡頭或重新開始配對即生效。</div>
                        </div>
                    </div>

                    <!-- 分頁 2：AI 性別偵測 -->
                    <div class="az-tab-panel" data-tab-panel="ai">
                        <div class="az-field">
                            <label class="az-check">
                                <input id="azar-ai-toggle" type="checkbox" ${state.aiEnabled ? 'checked' : ''}>
                                <span><strong>啟用 AI 性別偵測（男生自動跳過）</strong></span>
                            </label>
                        </div>

                        <div class="az-field">
                            <label class="az-check" style="margin-bottom:5px;">
                                <input id="azar-ai-video" type="checkbox" ${state.aiDetectVideo ? 'checked' : ''}>
                                <span>偵測對方視訊鏡頭畫面（自動排除自己鏡頭）</span>
                            </label>
                            <label class="az-check">
                                <input id="azar-ai-avatar" type="checkbox" ${state.aiDetectAvatar ? 'checked' : ''}>
                                <span>偵測對方頭像圖片（配對載入時搶先判斷）</span>
                            </label>
                        </div>

                        <div class="az-field">
                            <div class="az-row" style="margin-bottom:6px;">
                                <span style="color:#9ca3af;font-size:11.5px;width:68px;">男生門檻：</span>
                                <select id="azar-ai-threshold" class="az-select">
                                    <option value="0.65" ${state.aiThreshold === 0.65 ? 'selected' : ''}>65%（較敏感）</option>
                                    <option value="0.75" ${state.aiThreshold === 0.75 ? 'selected' : ''}>75%（均衡推薦）</option>
                                    <option value="0.85" ${state.aiThreshold === 0.85 ? 'selected' : ''}>85%（嚴格防誤跳）</option>
                                </select>
                            </div>
                            <div class="az-row" style="margin-bottom:6px;">
                                <span style="color:#9ca3af;font-size:11.5px;width:68px;">連續確認：</span>
                                <select id="azar-ai-streak" class="az-select">
                                    <option value="1" ${state.aiRequiredStreak === 1 ? 'selected' : ''}>1 次（最快跳過）</option>
                                    <option value="2" ${state.aiRequiredStreak === 2 ? 'selected' : ''}>2 次（推薦防誤判）</option>
                                    <option value="3" ${state.aiRequiredStreak === 3 ? 'selected' : ''}>3 次（最穩）</option>
                                </select>
                            </div>
                            <div class="az-row">
                                <span style="color:#9ca3af;font-size:11.5px;width:68px;">掃描頻率：</span>
                                <select id="azar-ai-interval" class="az-select">
                                    <option value="700" ${state.aiIntervalMs === 700 ? 'selected' : ''}>每 0.7 秒（較快）</option>
                                    <option value="1000" ${state.aiIntervalMs === 1000 ? 'selected' : ''}>每 1.0 秒（推薦省電）</option>
                                    <option value="1500" ${state.aiIntervalMs === 1500 ? 'selected' : ''}>每 1.5 秒（最不卡）</option>
                                </select>
                            </div>
                        </div>

                        <div class="az-field">
                            <div class="az-status-box">
                                <span style="color:#9ca3af;">AI 狀態：</span>
                                <span id="azar-ai-status">${state.aiLastStatusText}</span>
                            </div>
                        </div>

                        <div class="az-field">
                            <button id="azar-ai-reload" class="az-btn az-btn-ai" type="button">📥 載入 / 重試 AI 模型</button>
                            <div class="az-hint">提示：需確保 🎯 按鈕 分頁的「跳過下一個」能正常觸發，AI 才能自動幫你換下一位。</div>
                        </div>
                    </div>

                    <!-- 分頁 3：介面與效能 -->
                    <div class="az-tab-panel" data-tab-panel="ui">
                        <div class="az-field">
                            <label class="az-check">
                                <input id="azar-clean-toggle" type="checkbox" ${state.cleanUiEnabled ? 'checked' : ''}>
                                <span>隱藏原版視訊介面與按鈕（保留雙方鏡頭）</span>
                            </label>
                        </div>

                        <div class="az-field">
                            <label class="az-check">
                                <input id="azar-clean-only-video" type="checkbox" ${state.cleanOnlyInVideo ? 'checked' : ''}>
                                <span>僅在進入視訊配對後隱藏（首頁保留原樣）</span>
                            </label>
                        </div>

                        <div class="az-field">
                            <label class="az-check">
                                <input id="azar-perf-toggle" type="checkbox" ${state.perfMode ? 'checked' : ''}>
                                <span>⚡ 網站流暢度優化（關閉毛玻璃／陰影／動畫特效）</span>
                            </label>
                            <div class="az-hint">可減少手機與瀏覽器掉幀，並自動暫停無串流的背景影片。</div>
                        </div>
                    </div>

                    <!-- 分頁 4：按鈕綁定 -->
                    <div class="az-tab-panel" data-tab-panel="bind">
                        <div class="az-field">
                            <label class="az-label">跳過下一個（若點 ⏭️ 或 AI 自動跳過沒反應請先綁定）：</label>
                            <div class="az-row" style="margin-bottom:5px;">
                                <button id="azar-pick-skip" class="az-btn" type="button" style="flex:1;">🎯 點選畫面綁定</button>
                                <button id="azar-clear-skip" class="az-btn" type="button">清除</button>
                            </div>
                            <input id="azar-skip-sel" class="az-input" type="text" readonly placeholder="目前使用自動偵測" value="${state.skipSelector.replace(/"/g, '&quot;')}">
                        </div>

                        <div class="az-field">
                            <label class="az-label">取消配對（若點 🛑 沒反應請點此指定原站按鈕）：</label>
                            <div class="az-row" style="margin-bottom:5px;">
                                <button id="azar-pick-cancel" class="az-btn" type="button" style="flex:1;">🎯 點選畫面綁定</button>
                                <button id="azar-clear-cancel" class="az-btn" type="button">清除</button>
                            </div>
                            <input id="azar-cancel-sel" class="az-input" type="text" readonly placeholder="目前使用自動偵測" value="${state.cancelSelector.replace(/"/g, '&quot;')}">
                        </div>

                        <div class="az-kbd-box">
                            電腦快捷鍵：<strong>Alt + S</strong> 跳過下一個 ／ <strong>Alt + X</strong> 取消配對
                        </div>
                    </div>

                    <!-- 分頁 5：冷卻加速 -->
                    <div class="az-tab-panel" data-tab-panel="cool">
                        <div class="az-field">
                            <label class="az-check">
                                <input id="azar-speedup-toggle" type="checkbox" ${state.speedupEnabled ? 'checked' : ''}>
                                <span>自動加速前端冷卻倒數（低耗能模式）</span>
                            </label>
                        </div>

                        <div class="az-field">
                            <div class="az-row">
                                <span style="color:#9ca3af;font-size:11.5px;">加速倍率：</span>
                                <select id="azar-multiplier" class="az-select">
                                    <option value="3" ${state.speedMultiplier === 3 ? 'selected' : ''}>3x（最穩最省電）</option>
                                    <option value="5" ${state.speedMultiplier === 5 ? 'selected' : ''}>5x（推薦）</option>
                                    <option value="10" ${state.speedMultiplier === 10 ? 'selected' : ''}>10x（快速）</option>
                                </select>
                            </div>
                        </div>

                        <div class="az-field">
                            <label class="az-check">
                                <input id="azar-warp-date" type="checkbox" ${state.warpDateNow ? 'checked' : ''}>
                                <span>進階：同步快進 Date.now()（冷卻仍倒數再開啟）</span>
                            </label>
                        </div>

                        <div class="az-field">
                            <button id="azar-manual-cool" class="az-btn az-btn-cool" type="button">⚡ 手動快進 15 秒清零冷卻</button>
                            <div class="az-hint">若後端伺服器強制驗證最短通話秒數，純前端加速將無法提前放行。</div>
                        </div>
                    </div>
                </div>
            </div>

            <div id="azar-toast"></div>
        `;
        document.body.appendChild(root);

        const dock = document.getElementById('azar-dock');
        makeDockDraggable(dock);

        const guardClick = (fn) => () => {
            if (dock.dataset.justDragged) return;
            fn();
        };

        document.getElementById('azar-btn-toggle').addEventListener('click', guardClick(() => {
            state.minimized = !state.minimized;
            localStorage.setItem(STORAGE_KEYS.MINIMIZED, String(state.minimized));
            applyMinimizedUI();
        }));

        document.getElementById('azar-btn-cam').addEventListener('click', guardClick(cycleNextCamera));
        document.getElementById('azar-btn-skip').addEventListener('click', guardClick(() => triggerSkipNext()));
        document.getElementById('azar-btn-cancel').addEventListener('click', guardClick(triggerCancelMatch));

        const toggleAiEnabled = (nextVal) => {
            state.aiEnabled = typeof nextVal === 'boolean' ? nextVal : !state.aiEnabled;
            localStorage.setItem(STORAGE_KEYS.AI_ENABLED, String(state.aiEnabled));
            updateAiControls();
            restartAiLoop();
            showToast(state.aiEnabled ? '🤖 已開啟 AI 性別偵測（男生自動跳過）' : '🤖 已關閉 AI 性別偵測');
        };

        document.getElementById('azar-btn-ai').addEventListener('click', guardClick(() => toggleAiEnabled()));
        document.getElementById('azar-ai-toggle').addEventListener('change', (e) => toggleAiEnabled(e.target.checked));

        document.getElementById('azar-ai-video').addEventListener('change', (e) => {
            state.aiDetectVideo = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.AI_VIDEO, String(state.aiDetectVideo));
        });
        document.getElementById('azar-ai-avatar').addEventListener('change', (e) => {
            state.aiDetectAvatar = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.AI_AVATAR, String(state.aiDetectAvatar));
        });
        document.getElementById('azar-ai-threshold').addEventListener('change', (e) => {
            state.aiThreshold = Number(e.target.value) || 0.75;
            localStorage.setItem(STORAGE_KEYS.AI_THRESHOLD, String(state.aiThreshold));
        });
        document.getElementById('azar-ai-streak').addEventListener('change', (e) => {
            state.aiRequiredStreak = Number(e.target.value) || 2;
            localStorage.setItem(STORAGE_KEYS.AI_STREAK, String(state.aiRequiredStreak));
        });
        document.getElementById('azar-ai-interval').addEventListener('change', (e) => {
            state.aiIntervalMs = Number(e.target.value) || 1000;
            localStorage.setItem(STORAGE_KEYS.AI_INTERVAL, String(state.aiIntervalMs));
            if (state.aiEnabled) restartAiLoop();
        });
        document.getElementById('azar-ai-reload').addEventListener('click', () => {
            ensureAiModelsLoaded(true).then((ok) => {
                if (ok && state.aiEnabled && !state.aiLoopTimer) {
                    state.aiLoopTimer = origSetInterval(runAiScanTick, state.aiIntervalMs);
                }
            });
        });

        const toggleCleanUi = (nextVal) => {
            state.cleanUiEnabled = typeof nextVal === 'boolean' ? nextVal : !state.cleanUiEnabled;
            localStorage.setItem(STORAGE_KEYS.CLEAN_UI, String(state.cleanUiEnabled));
            updateCleanUiControls();
            syncCleanUiMode();
            showToast(state.cleanUiEnabled ? '👁️ 已隱藏原介面（保留雙方鏡頭）' : '👁️ 已恢復顯示原版介面');
        };

        document.getElementById('azar-btn-clean').addEventListener('click', guardClick(() => toggleCleanUi()));
        document.getElementById('azar-clean-toggle').addEventListener('change', (e) => toggleCleanUi(e.target.checked));

        document.getElementById('azar-btn-gear').addEventListener('click', guardClick(() => toggleSettings()));
        document.getElementById('azar-close-settings').addEventListener('click', () => toggleSettings(false));

        document.querySelectorAll('#azar-settings-panel .az-tab').forEach((tabBtn) => {
            tabBtn.addEventListener('click', () => switchSettingsTab(tabBtn.dataset.tab));
        });

        document.getElementById('azar-perf-toggle').addEventListener('change', (e) => {
            state.perfMode = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.PERF_MODE, String(state.perfMode));
            applyPerfMode();
            showToast(state.perfMode ? '⚡ 已開啟網站流暢度優化' : '已關閉流暢度優化');
        });

        document.getElementById('azar-cam-quality').addEventListener('change', (e) => {
            state.camQuality = e.target.value;
            localStorage.setItem(STORAGE_KEYS.CAM_QUALITY, state.camQuality);
            showToast('📷 已更新鏡頭負載設定，切換鏡頭或重配後生效');
        });

        document.getElementById('azar-cam-select').addEventListener('change', (e) => {
            const val = e.target.value;
            if (val) {
                const label = e.target.options[e.target.selectedIndex]?.textContent || '';
                switchCameraByDeviceId(val, label);
            }
        });
        document.getElementById('azar-cam-refresh').addEventListener('click', syncCameraSelect);

        document.getElementById('azar-clean-only-video').addEventListener('change', (e) => {
            state.cleanOnlyInVideo = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.CLEAN_VIDEO_ONLY, String(state.cleanOnlyInVideo));
            syncCleanUiMode();
        });

        document.getElementById('azar-pick-skip').addEventListener('click', () => startPickButton('skip'));
        document.getElementById('azar-clear-skip').addEventListener('click', () => {
            state.skipSelector = '';
            localStorage.removeItem(STORAGE_KEYS.SKIP_SEL);
            const input = document.getElementById('azar-skip-sel');
            if (input) input.value = '';
            showToast('已清除「跳過下一個」綁定');
        });

        document.getElementById('azar-pick-cancel').addEventListener('click', () => startPickButton('cancel'));
        document.getElementById('azar-clear-cancel').addEventListener('click', () => {
            state.cancelSelector = '';
            localStorage.removeItem(STORAGE_KEYS.CANCEL_SEL);
            const input = document.getElementById('azar-cancel-sel');
            if (input) input.value = '';
            showToast('已清除「取消配對」綁定');
        });

        document.getElementById('azar-speedup-toggle').addEventListener('change', (e) => {
            state.speedupEnabled = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.SPEEDUP, String(state.speedupEnabled));
            showToast(state.speedupEnabled ? '⚡ 已開啟低耗能冷卻加速' : '已關閉冷卻加速');
        });

        document.getElementById('azar-multiplier').addEventListener('change', (e) => {
            state.speedMultiplier = Number(e.target.value) || 5;
            localStorage.setItem(STORAGE_KEYS.MULTIPLIER, String(state.speedMultiplier));
            showToast(`已將倒數加速設為 ${state.speedMultiplier}x`);
        });

        document.getElementById('azar-warp-date').addEventListener('change', (e) => {
            state.warpDateNow = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.WARP_DATE, String(state.warpDateNow));
            showToast(state.warpDateNow ? '⚡ 已開啟 Date.now() 同步快進' : '已關閉 Date.now() 快進');
        });

        document.getElementById('azar-manual-cool').addEventListener('click', () => flushCooldown(false));

        window.addEventListener('keydown', (e) => {
            if (!e.altKey) return;
            const k = e.key.toLowerCase();
            if (k === 's') {
                e.preventDefault();
                triggerSkipNext();
            } else if (k === 'x') {
                e.preventDefault();
                triggerCancelMatch();
            }
        });

        window.addEventListener('resize', clampDockIntoViewport);

        document.addEventListener('play', syncCleanUiMode, true);
        document.addEventListener('loadedmetadata', syncCleanUiMode, true);
        origSetInterval(syncCleanUiMode, 800);

        applyPerfMode();
        applyMinimizedUI();
        updateCleanUiControls();
        updateAiControls();
        switchSettingsTab(state.activeTab);
        syncCleanUiMode();

        if (state.aiEnabled) {
            restartAiLoop();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initUI);
    } else {
        initUI();
    }
})();
