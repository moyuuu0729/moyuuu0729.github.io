// ==UserScript==
// @name         Azar 鏡頭切換與冷卻加速助手
// @namespace    https://azarlive.com/
// @version      1.1.0
// @description  一鍵懸浮按鈕即時切換前後／虛擬鏡頭，並透過計時器加速與時間快進嘗試解除跳過冷卻（手機與電腦通用）
// @match        https://azarlive.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // 保存原生計時與時間 API（腳本自身 UI 使用原生函式，避免受加速影響）
    const origSetTimeout = window.setTimeout.bind(window);
    const origClearTimeout = window.clearTimeout.bind(window);
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    const origPerfNow = performance.now.bind(performance);
    const origDateNow = Date.now.bind(Date);

    const STORAGE_KEYS = {
        CAM_ID: 'azar_helper_cam_id',
        FACING: 'azar_helper_facing',
        SPEEDUP: 'azar_helper_speedup',
        MULTIPLIER: 'azar_helper_multiplier',
        WARP_DATE: 'azar_helper_warp_date',
        SKIP_SEL: 'azar_helper_skip_selector',
        AUTO_CLICK: 'azar_helper_auto_click_skip',
    };

    const state = {
        selectedDeviceId: localStorage.getItem(STORAGE_KEYS.CAM_ID) || '',
        facingMode: localStorage.getItem(STORAGE_KEYS.FACING) || 'user',
        speedupEnabled: localStorage.getItem(STORAGE_KEYS.SPEEDUP) !== 'false',
        speedMultiplier: Number(localStorage.getItem(STORAGE_KEYS.MULTIPLIER)) || 12,
        warpDateNow: localStorage.getItem(STORAGE_KEYS.WARP_DATE) === 'true',
        skipSelector: localStorage.getItem(STORAGE_KEYS.SKIP_SEL) || '',
        autoClickSkip: localStorage.getItem(STORAGE_KEYS.AUTO_CLICK) !== 'false',
        perfOffsetMs: 0,
        dateOffsetMs: 0,
        peerConnections: new Set(),
        localStreams: new Set(),
        pendingCooldownTimers: new Map(),
        switching: false,
        pickingSkipBtn: false,
        settingsOpen: false,
    };

    // ==================== 1. 冷卻計時器加速與時間快進 ====================
    // 僅針對常見 UI 冷卻倒數區間 (300ms ~ 12000ms) 進行加速，避開長週期連線心跳
    function shouldAccelerate(ms) {
        return state.speedupEnabled && ms >= 300 && ms <= 12000;
    }

    window.setTimeout = function (callback, delay, ...args) {
        const ms = Number(delay) || 0;
        const isCooldownRange = ms >= 600 && ms <= 15000 && typeof callback === 'function';
        const effectiveDelay = shouldAccelerate(ms)
            ? Math.max(30, Math.round(ms / state.speedMultiplier))
            : ms;

        if (!isCooldownRange) {
            return origSetTimeout(callback, effectiveDelay, ...args);
        }

        let timerId;
        const wrapped = () => {
            state.pendingCooldownTimers.delete(timerId);
            callback.apply(window, args);
        };
        timerId = origSetTimeout(wrapped, effectiveDelay);
        state.pendingCooldownTimers.set(timerId, () => {
            origClearTimeout(timerId);
            state.pendingCooldownTimers.delete(timerId);
            try {
                callback.apply(window, args);
            } catch (_) {}
        });
        return timerId;
    };

    window.clearTimeout = function (id) {
        state.pendingCooldownTimers.delete(id);
        return origClearTimeout(id);
    };

    window.setInterval = function (callback, delay, ...args) {
        const ms = Number(delay) || 0;
        const effectiveDelay = shouldAccelerate(ms)
            ? Math.max(40, Math.round(ms / state.speedMultiplier))
            : ms;
        return origSetInterval(callback, effectiveDelay, ...args);
    };

    window.clearInterval = function (id) {
        return origClearInterval(id);
    };

    performance.now = function () {
        return origPerfNow() + state.perfOffsetMs;
    };

    Date.now = function () {
        return state.warpDateNow ? origDateNow() + state.dateOffsetMs : origDateNow();
    };

    function unlockElement(el) {
        if (!el) return;
        el.disabled = false;
        el.removeAttribute('disabled');
        el.removeAttribute('aria-disabled');
        el.style.pointerEvents = 'auto';
        el.style.opacity = '1';
    }

    function triggerBoundSkipButton() {
        if (!state.skipSelector) return false;
        let btn = null;
        try {
            btn = document.querySelector(state.skipSelector);
        } catch (_) {
            return false;
        }
        if (!btn) return false;

        unlockElement(btn);
        btn.click();

        const reactPropsKey = Object.keys(btn).find((k) => k.startsWith('__reactProps$'));
        if (reactPropsKey && typeof btn[reactPropsKey]?.onClick === 'function') {
            try {
                btn[reactPropsKey].onClick(new MouseEvent('click', { bubbles: true }));
            } catch (_) {}
        }
        return true;
    }

    function flushCooldown() {
        // 1. 快進前端時鐘 15 秒
        state.perfOffsetMs += 15000;
        if (state.warpDateNow) {
            state.dateOffsetMs += 15000;
        }

        // 2. 立即觸發所有待命中的倒數 setTimeout
        const runners = Array.from(state.pendingCooldownTimers.values());
        runners.forEach((run) => run());

        // 3. 解除頁面上所有 disabled 按鈕（排除自身面板）
        document.querySelectorAll('button[disabled], [aria-disabled="true"]').forEach((el) => {
            if (!el.closest('#azar-helper-root')) unlockElement(el);
        });

        // 4. 若已綁定跳過按鈕且開啟自動點擊，順便觸發跳過
        let clicked = false;
        if (state.autoClickSkip && state.skipSelector) {
            clicked = triggerBoundSkipButton();
        }

        showToast(
            clicked
                ? `⚡ 已清零倒數（${runners.length} 項）並觸發跳過`
                : `⚡ 已快進 15 秒並清零 ${runners.length} 項倒數`
        );
    }

    // ==================== 2. 攔截 WebRTC 與攝影機串流 ====================
    const OrigRTCPeerConnection = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (OrigRTCPeerConnection) {
        const WrappedPC = function (...args) {
            const pc = new OrigRTCPeerConnection(...args);
            state.peerConnections.add(pc);
            pc.addEventListener('connectionstatechange', () => {
                if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
                    state.peerConnections.delete(pc);
                }
            });
            return pc;
        };
        WrappedPC.prototype = OrigRTCPeerConnection.prototype;
        Object.setPrototypeOf(WrappedPC, OrigRTCPeerConnection);
        window.RTCPeerConnection = WrappedPC;
    }

    let origGetUserMedia = null;
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

        navigator.mediaDevices.getUserMedia = async function (constraints) {
            const modified = constraints ? { ...constraints } : {};
            if (modified.video) {
                const videoConstraint =
                    typeof modified.video === 'object' ? { ...modified.video } : {};
                if (state.selectedDeviceId) {
                    videoConstraint.deviceId = { exact: state.selectedDeviceId };
                    delete videoConstraint.facingMode;
                    modified.video = videoConstraint;
                } else if (state.facingMode && !videoConstraint.deviceId) {
                    videoConstraint.facingMode = { ideal: state.facingMode };
                    modified.video = videoConstraint;
                }
            }

            try {
                const stream = await origGetUserMedia(modified);
                if (stream.getVideoTracks().length > 0) {
                    state.localStreams.add(stream);
                }
                return stream;
            } catch (err) {
                console.warn('[AzarHelper] 指定鏡頭失敗，退回預設:', err);
                const fallback = await origGetUserMedia(constraints);
                if (fallback.getVideoTracks().length > 0) {
                    state.localStreams.add(fallback);
                }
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

    async function acquireVideoStream(videoConstraint) {
        try {
            return await origGetUserMedia({ video: videoConstraint, audio: false });
        } catch (err) {
            // 手機裝置常不允許同時開啟前後鏡頭，先釋放舊視訊軌後重試
            stopCurrentLocalVideoTracks();
            await new Promise((resolve) => origSetTimeout(resolve, 150));
            return await origGetUserMedia({ video: videoConstraint, audio: false });
        }
    }

    async function applyVideoTrack(newVideoTrack) {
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
            stream.addTrack(newVideoTrack.clone());
        }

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
            const name = labelHint || newTrack.label || '已切換鏡頭';
            showToast(`📷 ${name}`);
            syncCameraSelect();
        } catch (err) {
            console.error('[AzarHelper] 切換鏡頭失敗:', err);
            showToast(`⚠️ 切換失敗：${err.message || '請確認鏡頭權限'}`);
        } finally {
            state.switching = false;
        }
    }

    async function cycleNextCamera() {
        if (!origGetUserMedia || !navigator.mediaDevices?.enumerateDevices) {
            showToast('⚠️ 瀏覽器不支援鏡頭切換');
            return;
        }
        if (state.switching) return;

        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const cams = devices.filter((d) => d.kind === 'videoinput');

            // 多顆實體／虛擬鏡頭：依序輪換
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

            // 手機瀏覽器若只回報 0~1 個裝置，直接切換前／後鏡頭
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

    // ==================== 3. 點選綁定畫面跳過按鈕 ====================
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
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 5) {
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

    function startPickSkipButton() {
        state.pickingSkipBtn = true;
        toggleSettings(false);
        showToast('🎯 請直接點一下畫面上的「跳過／下一個」按鈕', 4000);

        const onPick = (e) => {
            if (!state.pickingSkipBtn) return;
            if (e.target.closest('#azar-helper-root')) return;

            e.preventDefault();
            e.stopPropagation();
            state.pickingSkipBtn = false;
            window.removeEventListener('click', onPick, true);

            const targetBtn = e.target.closest('button, [role="button"]') || e.target;
            const selector = buildUniqueSelector(targetBtn);
            state.skipSelector = selector;
            localStorage.setItem(STORAGE_KEYS.SKIP_SEL, selector);

            const input = document.getElementById('azar-skip-sel');
            if (input) input.value = selector;
            showToast('✅ 已綁定跳過按鈕');
        };

        window.addEventListener('click', onPick, true);
    }

    // ==================== 4. 懸浮直按按鈕列與設定面板 ====================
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
        if (!select || !navigator.mediaDevices?.enumerateDevices) return;

        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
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

    function toggleSettings(forceState) {
        const panel = document.getElementById('azar-settings-panel');
        if (!panel) return;
        state.settingsOpen = typeof forceState === 'boolean' ? forceState : !state.settingsOpen;
        panel.classList.toggle('open', state.settingsOpen);
        if (state.settingsOpen) syncCameraSelect();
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
            if (Math.hypot(dx, dy) > 8) moved = true;
            if (!moved) return;

            const maxX = window.innerWidth - dock.offsetWidth - 8;
            const maxY = window.innerHeight - dock.offsetHeight - 8;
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
                }, 80);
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
                gap: 6px;
                padding: 5px 6px;
                border-radius: 999px;
                background: rgba(16, 18, 24, 0.88);
                border: 1.5px solid rgba(34, 197, 94, 0.72);
                box-shadow: 0 6px 22px rgba(0, 0, 0, 0.48), 0 0 14px rgba(34, 197, 94, 0.25);
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                user-select: none;
                touch-action: none;
            }
            .az-dock-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 4px;
                height: 34px;
                padding: 0 11px;
                border-radius: 999px;
                border: none;
                font-size: 12.5px;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
                transition: transform 0.1s ease, opacity 0.15s ease;
            }
            .az-dock-btn:active {
                transform: scale(0.94);
            }
            #azar-btn-cam {
                background: linear-gradient(135deg, #22c55e, #14b8a6);
                color: #052e16;
            }
            #azar-btn-cool {
                background: rgba(250, 204, 21, 0.18);
                color: #fde047;
                border: 1px solid rgba(250, 204, 21, 0.45);
            }
            #azar-btn-gear {
                width: 34px;
                padding: 0;
                background: rgba(255, 255, 255, 0.1);
                color: #e5e7eb;
                font-size: 15px;
            }
            #azar-settings-panel {
                position: fixed;
                top: 64px;
                right: 14px;
                z-index: 2147483647;
                width: min(295px, calc(100vw - 24px));
                padding: 14px;
                border-radius: 14px;
                background: rgba(16, 18, 24, 0.95);
                color: #f3f4f6;
                font-size: 12.5px;
                border: 1.5px solid rgba(34, 197, 94, 0.6);
                box-shadow: 0 12px 32px rgba(0, 0, 0, 0.58);
                backdrop-filter: blur(12px);
                -webkit-backdrop-filter: blur(12px);
                display: none;
            }
            #azar-settings-panel.open {
                display: block;
            }
            .az-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                margin-bottom: 10px;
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
            .az-group {
                margin-bottom: 10px;
            }
            .az-label {
                display: block;
                font-size: 11.5px;
                color: #9ca3af;
                margin-bottom: 4px;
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
            .az-check {
                display: flex;
                align-items: flex-start;
                gap: 7px;
                font-size: 12px;
                color: #d1d5db;
                cursor: pointer;
                line-height: 1.45;
            }
            .az-hint {
                margin-top: 4px;
                font-size: 11px;
                color: #9ca3af;
                line-height: 1.4;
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
                border: 1px solid rgba(34, 197, 94, 0.7);
                color: #fff;
                font-size: 12.5px;
                font-weight: 600;
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.18s ease, transform 0.18s ease;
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
                <button id="azar-btn-cam" class="az-dock-btn" type="button">🔄 切鏡頭</button>
                <button id="azar-btn-cool" class="az-dock-btn" type="button" title="快進冷卻倒數 (Alt+S)">⚡ 清冷卻</button>
                <button id="azar-btn-gear" class="az-dock-btn" type="button" title="進階設定">⚙️</button>
            </div>

            <div id="azar-settings-panel">
                <div class="az-head">
                    <span>Azar 助手設定 v1.1.0</span>
                    <button id="azar-close-settings" class="az-close" type="button">✕</button>
                </div>

                <div class="az-group">
                    <label class="az-label" for="azar-cam-select">指定攝影機（平時直接按「🔄 切鏡頭」即可輪換）：</label>
                    <div class="az-row">
                        <select id="azar-cam-select" class="az-select"></select>
                        <button id="azar-cam-refresh" class="az-btn" type="button">↻</button>
                    </div>
                </div>

                <div class="az-group">
                    <label class="az-check">
                        <input id="azar-speedup-toggle" type="checkbox" ${state.speedupEnabled ? 'checked' : ''}>
                        <span>自動加速前端冷卻倒數計時器</span>
                    </label>
                    <div class="az-row" style="margin-top:6px;">
                        <span style="color:#9ca3af;font-size:11.5px;">加速倍率：</span>
                        <select id="azar-multiplier" class="az-select">
                            <option value="6" ${state.speedMultiplier === 6 ? 'selected' : ''}>6x（溫和）</option>
                            <option value="12" ${state.speedMultiplier === 12 ? 'selected' : ''}>12x（推薦）</option>
                            <option value="25" ${state.speedMultiplier === 25 ? 'selected' : ''}>25x（極速）</option>
                        </select>
                    </div>
                </div>

                <div class="az-group">
                    <label class="az-check">
                        <input id="azar-warp-date" type="checkbox" ${state.warpDateNow ? 'checked' : ''}>
                        <span>進階：同步快進 Date.now()（若冷卻仍倒數再開啟）</span>
                    </label>
                    <div class="az-hint">注意：若開啟後出現配對異常或斷線，請關閉並重新整理頁面。</div>
                </div>

                <div class="az-group" style="margin-bottom:0;">
                    <label class="az-label">綁定畫面「跳過」按鈕（選用）：</label>
                    <div class="az-row" style="margin-bottom:6px;">
                        <button id="azar-pick-skip" class="az-btn" type="button" style="flex:1;">🎯 點選畫面上的跳過鈕</button>
                        <button id="azar-clear-skip" class="az-btn" type="button">清除</button>
                    </div>
                    <input id="azar-skip-sel" class="az-input" type="text" readonly placeholder="尚未綁定" value="${state.skipSelector.replace(/"/g, '&quot;')}">
                    <label class="az-check" style="margin-top:6px;">
                        <input id="azar-auto-click" type="checkbox" ${state.autoClickSkip ? 'checked' : ''}>
                        <span>按「⚡ 清冷卻」時自動順便點擊跳過鈕</span>
                    </label>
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

        document.getElementById('azar-btn-cam').addEventListener('click', guardClick(cycleNextCamera));
        document.getElementById('azar-btn-cool').addEventListener('click', guardClick(flushCooldown));
        document.getElementById('azar-btn-gear').addEventListener('click', guardClick(() => toggleSettings()));
        document.getElementById('azar-close-settings').addEventListener('click', () => toggleSettings(false));

        document.getElementById('azar-cam-select').addEventListener('change', (e) => {
            const val = e.target.value;
            if (val) {
                const label = e.target.options[e.target.selectedIndex]?.textContent || '';
                switchCameraByDeviceId(val, label);
            }
        });
        document.getElementById('azar-cam-refresh').addEventListener('click', syncCameraSelect);

        document.getElementById('azar-speedup-toggle').addEventListener('change', (e) => {
            state.speedupEnabled = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.SPEEDUP, String(state.speedupEnabled));
            showToast(state.speedupEnabled ? '⚡ 已開啟冷卻計時器加速' : '已關閉冷卻計時器加速');
        });

        document.getElementById('azar-multiplier').addEventListener('change', (e) => {
            state.speedMultiplier = Number(e.target.value) || 12;
            localStorage.setItem(STORAGE_KEYS.MULTIPLIER, String(state.speedMultiplier));
            showToast(`已將倒數加速設為 ${state.speedMultiplier}x`);
        });

        document.getElementById('azar-warp-date').addEventListener('change', (e) => {
            state.warpDateNow = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.WARP_DATE, String(state.warpDateNow));
            showToast(state.warpDateNow ? '⚡ 已開啟 Date.now() 同步快進' : '已關閉 Date.now() 快進');
        });

        document.getElementById('azar-pick-skip').addEventListener('click', startPickSkipButton);
        document.getElementById('azar-clear-skip').addEventListener('click', () => {
            state.skipSelector = '';
            localStorage.removeItem(STORAGE_KEYS.SKIP_SEL);
            const input = document.getElementById('azar-skip-sel');
            if (input) input.value = '';
            showToast('已清除跳過按鈕綁定');
        });

        document.getElementById('azar-auto-click').addEventListener('change', (e) => {
            state.autoClickSkip = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.AUTO_CLICK, String(state.autoClickSkip));
        });

        window.addEventListener('keydown', (e) => {
            if (e.altKey && e.key.toLowerCase() === 's') {
                e.preventDefault();
                flushCooldown();
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initUI);
    } else {
        initUI();
    }
})();
