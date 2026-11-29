// ==UserScript==
// @name         Umingle 鏡頭助手：保留真實鏡頭 / 跳過人臉偵測 / 防封鎖保護
// @namespace    https://umingle.com/
// @version      1.0.0
// @description  針對 umingle.com/video/ 打造：保留使用自己的真實鏡頭，並在背景全通道攔截人臉偵測（含 Canvas / WebGL / VideoFrame / FaceDetector），支援通話中熱切換、緊急遮臉護盾與防追蹤指紋洗白。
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
        mode: 'real', // 預設保留你自己的真實鏡頭：'real' | 'blur' | 'image' | 'video'
        facingMode: 'user', // 'user' (前鏡) | 'environment' (後鏡)
        spoofFaceCheck: true, // 背景攔截人臉偵測抽檢
        antiFingerprint: true, // 裝置指紋微幅擾動（防關聯封鎖）
        fpSeed: 0,
        antiFreezeMotion: true,
        blurPx: 18,
        hideWarningModal: true,
        mirrorOutput: false,
        panelCollapsed: false
    };

    const FACE_WARN_RE = /(?:keep your face|face not detected|show your face|face in view|camera covered|no face|point.*camera.*face|detect.*face|臉部|人臉|人脸|露出臉|對準鏡頭|对准镜头|偵測不到|检测不到)/i;
    const BAN_ALERT_RE = /(?:you have been banned|account is banned|permanently banned|shadowban|violating our rules|已被封鎖|已被封禁|遭到封鎖|封禁中|違反規定)/i;

    const GPU_PROFILES = [
        ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 580 Series Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0)'],
        ['Google Inc. (Apple)', 'ANGLE (Apple, Apple M1, OpenGL 4.1)'],
        ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)']
    ];

    let cfg = loadCfg();
    if (!cfg.fpSeed) {
        cfg.fpSeed = Math.floor(Math.random() * 899999) + 100000;
        saveCfg();
    }
    let savedImageDataUrl = loadSavedImage();

    let origGetUserMedia = null;
    let origDrawImage = null;
    let origCreateImageBitmap = null;

    // 追蹤本機鏡頭軌道與 WebRTC 連線，絕不誤動對方的視訊畫面
    const localVideoTrackIds = new Set();
    const activePeers = new Set();
    let currentRealStream = null;
    let currentVideoConstraints = null;

    // 過檢人像圖與循環短片素材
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

    // 虛擬濾鏡／替身輸出畫布（切換到 霧化 / 人像圖 / 短片 時使用）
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
                }
                return;
            }

            if (data.type === 'SYNC_ALL' || data.type === 'SYNC_CFG') {
                const prevMode = cfg.mode;
                const prevFacing = cfg.facingMode;
                if (data.cfg && typeof data.cfg === 'object') {
                    cfg = Object.assign({}, cfg, data.cfg);
                    saveCfg();
                }
                if (typeof data.imageDataUrl === 'string' && data.imageDataUrl !== savedImageDataUrl) {
                    savedImageDataUrl = data.imageDataUrl;
                    loadFaceImageFromDataUrl(savedImageDataUrl);
                }
                if (data.forceSwitch || prevMode !== cfg.mode || prevFacing !== cfg.facingMode) {
                    applyLiveTrackSwitch(Boolean(data.reopenCam));
                }
                if (!cfg.hideWarningModal) restoreHiddenWarnings();
            } else if (data.type === 'SYNC_VIDEO_BLOB' && data.blob) {
                applyVideoBlobLocally(data.blob);
            } else if (data.type === 'PANIC_NEXT') {
                tryClickNextMatchButton();
            } else if (data.type === 'CLEAR_LOCAL') {
                wipeOriginStorage();
            }
        });

        if (!IS_TOP) {
            notifyTop({ type: 'CHILD_READY' });
            window.addEventListener('DOMContentLoaded', () => notifyTop({ type: 'CHILD_READY' }), { once: true });
        }
    }

    // ==================== 2. 畫布繪製與過檢動態畫面產生器 ====================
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

    function hasActiveCameraInThisFrame() {
        if (activePeers.size > 0) return true;
        if (currentRealStream && currentRealStream.getVideoTracks().some((t) => t.readyState === 'live')) return true;
        if (vcamStream && vcamStream.getVideoTracks().some((t) => t.readyState === 'live')) return true;
        return Array.from(document.querySelectorAll('video')).some((v) => isLocalVideoElement(v));
    }

    // 偽裝虛擬畫布軌道的標籤與設定，避免被網站標記為虛擬攝影機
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

    // ==================== 3. 虛擬濾鏡畫布與通話中熱切換 ====================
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

    async function ensureRealCameraStream(forceReopen = false) {
        if (!forceReopen && currentRealStream && currentRealStream.getVideoTracks().some((t) => t.readyState === 'live')) {
            return currentRealStream;
        }
        if (!origGetUserMedia) return null;

        if (forceReopen && currentRealStream) {
            try {
                currentRealStream.getVideoTracks().forEach((t) => t.stop());
            } catch {}
            currentRealStream = null;
        }

        const videoReq = (currentVideoConstraints && typeof currentVideoConstraints === 'object')
            ? Object.assign({}, currentVideoConstraints, { facingMode: cfg.facingMode })
            : { facingMode: cfg.facingMode, width: { ideal: 640 }, height: { ideal: 480 } };

        try {
            const st = await origGetUserMedia({ video: videoReq, audio: false });
            currentRealStream = st;
            st.getVideoTracks().forEach((t) => localVideoTrackIds.add(t.id));
            return st;
        } catch {
            try {
                const st = await origGetUserMedia({ video: true, audio: false });
                currentRealStream = st;
                st.getVideoTracks().forEach((t) => localVideoTrackIds.add(t.id));
                return st;
            } catch {
                if (IS_TOP) showToast('⚠️ 無法開啟攝影機，請確認瀏覽器已允許相機權限');
                return null;
            }
        }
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
            const raw = await ensureRealCameraStream(false);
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

    async function applyLiveTrackSwitch(forceReopenCamera = false) {
        if (!hasActiveCameraInThisFrame()) return;

        let nextTrack = null;

        if (cfg.mode === 'real') {
            stopVcamLoop();
            const raw = await ensureRealCameraStream(forceReopenCamera);
            nextTrack = raw?.getVideoTracks()[0] || null;
        } else {
            nextTrack = await getProcessedVcamTrack();
        }

        if (!nextTrack) return;
        localVideoTrackIds.add(nextTrack.id);

        activePeers.forEach((pc) => {
            if (!pc || pc.connectionState === 'closed' || pc.signalingState === 'closed') {
                activePeers.delete(pc);
                return;
            }
            try {
                pc.getSenders().forEach((sender) => {
                    if (sender.track && sender.track.kind === 'video') {
                        sender.replaceTrack(nextTrack).catch(() => {});
                    }
                });
            } catch {}
        });

        document.querySelectorAll('video').forEach((v) => {
            if (v.dataset?.umgInternal === '1') return;
            const st = v.srcObject;
            if (!isLocalMediaStream(st)) return;
            try {
                const oldTracks = st.getVideoTracks();
                if (oldTracks.some((t) => t.id === nextTrack.id)) return;
                const audioTracks = st.getAudioTracks();
                const updatedStream = new MediaStream([nextTrack, ...audioTracks]);
                v.srcObject = updatedStream;
                v.play().catch(() => {});
            } catch {}
        });
    }

    // ==================== 4. 緊急遮臉護盾（Shift+X） ====================
    function tryClickNextMatchButton() {
        const candidates = document.querySelectorAll('button, a, [role="button"]');
        for (const el of candidates) {
            if (el.closest('#umg-panel')) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const txt = (el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
            const cls = String(el.className || '').toLowerCase();
            if (
                /^(?:next|skip|stop|really\?|new|下一個|下一个|跳過|跳过|停止)$/i.test(txt) ||
                /\b(?:btn-next|next-btn|skip-btn|disconnectbtn)\b/.test(cls)
            ) {
                el.click();
                return true;
            }
        }
        return false;
    }

    async function triggerPanicShield(alsoNext = false) {
        const safeMode = faceImgReady ? 'image' : 'blur';
        cfg.mode = safeMode;
        saveCfg();
        syncPanelUI();
        broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: false });
        await applyLiveTrackSwitch(false);

        if (alsoNext) {
            const clickedHere = tryClickNextMatchButton();
            if (!clickedHere) broadcastToIframes({ type: 'PANIC_NEXT' });
        }

        if (IS_TOP) {
            showToast(
                alsoNext
                    ? `🚨 緊急護盾已啟動：切換為${safeMode === 'image' ? '安全人像' : '霧化鏡頭'}並跳轉下一位`
                    : `🚨 緊急護盾已啟動：畫面已切換為${safeMode === 'image' ? '安全人像' : '霧化鏡頭'}`,
                2600
            );
        }
    }

    // ==================== 5. 瀏覽器裝置指紋偽裝（防連坐封鎖） ====================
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

    // ==================== 6. 全通道媒體與人臉抽檢攔截 ====================
    function installMediaAndFaceHooks() {
        // A. 追蹤 MediaStreamTrack.clone
        if (window.MediaStreamTrack?.prototype?.clone && !MediaStreamTrack.prototype.__umgCloneHooked) {
            const origClone = MediaStreamTrack.prototype.clone;
            MediaStreamTrack.prototype.clone = function (...args) {
                const cloned = origClone.apply(this, args);
                if (cloned && localVideoTrackIds.has(this.id)) {
                    localVideoTrackIds.add(cloned.id);
                    if (this.__umgMasked) maskVirtualTrackIdentity(cloned);
                }
                return cloned;
            };
            MediaStreamTrack.prototype.__umgCloneHooked = true;
        }

        // B. 追蹤 RTCPeerConnection 供即時替換軌道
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

        // C. 攔截 getUserMedia：預設保留使用你的真實鏡頭
        if (navigator.mediaDevices?.getUserMedia && !navigator.mediaDevices.__umgHooked) {
            origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

            navigator.mediaDevices.getUserMedia = async function (constraints) {
                const wantsVideo = Boolean(constraints && constraints.video);
                const wantsAudio = Boolean(constraints && constraints.audio);

                if (!cfg.enabled || !wantsVideo) {
                    return origGetUserMedia(constraints);
                }

                currentVideoConstraints = constraints.video;

                if (cfg.mode === 'real') {
                    const req = Object.assign({}, constraints);
                    if (cfg.facingMode === 'environment') {
                        req.video = (typeof constraints.video === 'object' && constraints.video !== null)
                            ? Object.assign({}, constraints.video, { facingMode: 'environment' })
                            : { facingMode: 'environment' };
                    }
                    const stream = await origGetUserMedia(req);
                    currentRealStream = stream;
                    stream.getVideoTracks().forEach((t) => localVideoTrackIds.add(t.id));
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

            // 過濾掉暴露虛擬攝影機字眼的裝置名稱（例：OBS Virtual Camera）
            if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
                const origEnum = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
                navigator.mediaDevices.enumerateDevices = async function () {
                    const list = await origEnum();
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

        // D. 攔截 Canvas 2D / OffscreenCanvas drawImage（face-api.js / TensorFlow 2D / 截圖抽檢）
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

        // E. 攔截 WebGL / WebGL2 texImage2D & texSubImage2D（MediaPipe / TensorFlow.js GPU 辨識）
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

        // F. 攔截 createImageBitmap（Worker / MediaPipe Vision Tasks）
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

        // G. 攔截 WebCodecs VideoFrame（新版瀏覽器高速抽幀辨識）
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

        // H. 攔截 ImageCapture.grabFrame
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

        // I. 攔截瀏覽器原生 FaceDetector API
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
            if (el.closest('#umg-panel, #umg-toast')) return;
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
        applyLiveTrackSwitch(false);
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

    // ==================== 9. 懸浮控制面板（僅在最外層主視窗建立 1 個） ====================
    const CSS = `
        #umg-panel, #umg-panel * {
            box-sizing: border-box !important;
        }
        #umg-panel {
            position: fixed !important;
            right: 12px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483645 !important;
            width: min(326px, calc(100vw - 24px));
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
            max-height: min(82vh, 660px);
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

    function showToast(msg, duration = 2800) {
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

        if (cfg.mode === 'real') {
            if (cfg.spoofFaceCheck && faceImgReady) {
                box.className = 'umg-status ok';
                box.textContent = `🟢 正使用你的真實鏡頭（${cfg.facingMode === 'environment' ? '後鏡' : '前鏡'}）＋背景跳過人臉偵測中`;
            } else {
                box.className = 'umg-status warn';
                box.textContent = '📷 正使用你的真實鏡頭 · 請點下方「🖼️ 選圖」存一張正臉圖即可自動過檢';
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

        panel.querySelector('#umg-opt-spoof')?.classList.toggle('on', cfg.spoofFaceCheck);
        panel.querySelector('#umg-opt-fp')?.classList.toggle('on', cfg.antiFingerprint);
        panel.querySelector('#umg-opt-hidewarn')?.classList.toggle('on', cfg.hideWarningModal);

        const facingBtn = panel.querySelector('#umg-btn-facing');
        if (facingBtn) {
            facingBtn.textContent = cfg.facingMode === 'environment' ? '🔄 鏡頭：後鏡' : '🔄 鏡頭：前鏡';
        }

        const miniBadge = panel.querySelector('#umg-mini-mode');
        if (miniBadge) {
            const labels = { real: '📷 真鏡', blur: '🌫️ 霧化', image: '🛡️ 護盾', video: '🎞️ 短片' };
            miniBadge.textContent = labels[cfg.mode] || '📷 真鏡';
        }

        updatePanelStatus();
    }

    function createPanel() {
        if (!IS_TOP || !document.body || document.getElementById('umg-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'umg-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        panel.innerHTML = `
            <div class="umg-head" id="umg-head">
                <span>🛡️ Umingle 人臉過檢助手</span>
                <div style="display:flex;align-items:center;gap:5px;">
                    <button type="button" id="umg-btn-mini-panic" class="umg-btn danger" style="padding:2px 7px;font-size:11px;" title="一鍵緊急遮臉">🚨</button>
                    <span id="umg-mini-mode" class="umg-btn accent" style="padding:2px 7px;font-size:11px;cursor:default;">📷 真鏡</span>
                    <button type="button" id="umg-btn-collapse" class="umg-btn" style="padding:2px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="umg-body">
                <div id="umg-status" class="umg-status">準備就緒</div>

                <div class="umg-grid-2">
                    <button type="button" id="umg-btn-panic" class="umg-btn danger" title="快捷鍵 Shift+X">🚨 緊急遮臉 (Shift+X)</button>
                    <button type="button" id="umg-btn-panic-next" class="umg-btn danger">⏭ 遮臉＋跳下一個</button>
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
                        <span>🎥 畫面切換（通話中不斷線秒切）</span>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" class="umg-btn" data-mode="real">📷 我的真實鏡頭</button>
                        <button type="button" id="umg-btn-facing" class="umg-btn">🔄 鏡頭：前鏡</button>
                        <button type="button" class="umg-btn" data-mode="blur">🌫️ 霧化真實鏡頭</button>
                        <button type="button" class="umg-btn" data-mode="image">🖼️ 暫切人像過檢</button>
                    </div>
                </div>

                <div class="umg-sec">
                    <div class="umg-sec-title">
                        <span>🛡️ 防人臉偵測與防封鎖工具</span>
                    </div>
                    <div class="umg-grid-2">
                        <button type="button" id="umg-opt-spoof" class="umg-btn">🕵️ 背景過檢替換</button>
                        <button type="button" id="umg-opt-fp" class="umg-btn">🎭 裝置指紋偽裝</button>
                        <button type="button" id="umg-opt-hidewarn" class="umg-btn">🙈 藏人臉警告框</button>
                        <button type="button" id="umg-btn-pick-vid" class="umg-btn">🎞️ 改用循環短片</button>
                    </div>
                    <button type="button" id="umg-btn-reset" class="umg-btn">🧹 深度洗白紀錄＋換新裝置指紋</button>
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

        panel.querySelector('#umg-btn-panic').addEventListener('click', () => triggerPanicShield(false));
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
                await applyLiveTrackSwitch(false);
            });
        });

        panel.querySelector('#umg-btn-facing').addEventListener('click', async () => {
            cfg.facingMode = cfg.facingMode === 'user' ? 'environment' : 'user';
            cfg.mode = 'real';
            saveCfg();
            syncPanelUI();
            broadcastToIframes({ type: 'SYNC_CFG', cfg, forceSwitch: true, reopenCam: true });
            await applyLiveTrackSwitch(true);
            showToast(cfg.facingMode === 'environment' ? '🔄 已切換為後置鏡頭' : '🔄 已切換為前置鏡頭');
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
            showToast(cfg.antiFingerprint ? '🎭 已開啟裝置指紋偽裝（防連坐追蹤）' : '已關閉裝置指紋偽裝');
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

        window.addEventListener('keydown', (e) => {
            if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
            if (e.shiftKey && e.key.toLowerCase() === 'x') {
                e.preventDefault();
                triggerPanicShield(false);
            }
        });

        syncPanelUI();
    }

    // ==================== 10. 啟動 ====================
    installAntiFingerprintHooks();
    installMediaAndFaceHooks();
    setupFrameBridge();

    function boot() {
        if (!document.body) {
            setTimeout(boot, 50);
            return;
        }
        if (IS_TOP) {
            injectStyles();
            createPanel();
        }
        setInterval(scanWarningsAndBans, 1200);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
