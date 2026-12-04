// ==UserScript==
// @name         Azar 純淨視訊與效能優化助手
// @namespace    https://azarlive.com/
// @version      1.5.0
// @description  縮小時僅顯示各功能符號、拉開顯示按鈕名稱；設定面板採四大分類分頁，安全隱藏原版介面並保留雙方鏡頭，內建網站流暢度優化、一鍵切鏡頭、跳過下一個與取消配對
// @match        https://azarlive.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // 保存原生計時與時間 API（腳本自身 UI 使用原生函式）
    const origSetTimeout = window.setTimeout.bind(window);
    const origClearTimeout = window.clearTimeout.bind(window);
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    const origPerfNow = performance.now.bind(performance);
    const origDateNow = Date.now.bind(Date);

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
    };

    const VALID_TABS = ['cam', 'ui', 'bind', 'cool'];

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
        perfOffsetMs: 0,
        dateOffsetMs: 0,
        peerConnections: new Set(),
        localStreams: new Set(),
        pendingCooldownTimers: new Map(),
        switching: false,
        pickingTarget: null, // 'skip' | 'cancel' | null
        settingsOpen: false,
    };

    // ==================== 1. 低負載冷卻計時器加速 ====================
    window.setTimeout = function (callback, delay, ...args) {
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
        const isOneSecTick = ms >= 950 && ms <= 3000;
        const effectiveDelay =
            state.speedupEnabled && isOneSecTick
                ? Math.max(200, Math.round(ms / state.speedMultiplier))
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
        const wasDisabled = btn.disabled || btn.getAttribute('aria-disabled') === 'true';
        unlockElement(btn);

        try {
            btn.click();
        } catch (_) {}

        if (wasDisabled) {
            const reactPropsKey = Object.keys(btn).find((k) => k.startsWith('__reactProps$'));
            if (reactPropsKey && typeof btn[reactPropsKey]?.onClick === 'function') {
                try {
                    btn[reactPropsKey].onClick(new MouseEvent('click', { bubbles: true }));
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

    function triggerSkipNext() {
        flushCooldown(true);

        const skipKeywords = ['next', 'skip', '下一個', '下一位', '跳過', '換人', '換下'];
        const btn = findButtonBySelectorOrKeywords(state.skipSelector, skipKeywords);

        if (btn) {
            clickElementRobust(btn);
            showToast('⏭️ 已清冷卻並觸發「下一個」');
            return;
        }

        try {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }));
        } catch (_) {}

        showToast('⚠️ 找不到跳過鈕，請到 ⚙️ → 🎯 按鈕 綁定', 3000);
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

    // ==================== 3. 零卡頓純淨介面（保留雙方視訊）與網站效能優化 ====================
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

    function applyPerfMode() {
        if (!document.body) return;
        document.body.classList.toggle('azar-perf-mode', state.perfMode);
    }

    function syncCleanUiMode() {
        if (!document.body) return;

        if (!state.cleanUiEnabled || state.pickingTarget) {
            document.body.classList.remove('azar-clean-active');
            return;
        }

        let hasLiveStreamVideo = false;
        let hasVisibleMedia = false;

        const videos = document.getElementsByTagName('video');
        for (let i = 0; i < videos.length; i++) {
            const v = videos[i];
            if (v.closest('#azar-helper-root')) continue;
            if (v.srcObject) {
                hasLiveStreamVideo = true;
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

        const inVideoSession =
            hasLiveStreamVideo ||
            hasActiveLocalStream() ||
            hasActivePeerConnection();

        const shouldHide =
            hasVisibleMedia && (!state.cleanOnlyInVideo || inVideoSession);

        document.body.classList.toggle('azar-clean-active', shouldHide);
    }

    // ==================== 4. 攔截 WebRTC 與攝影機（含畫質節流優化） ====================
    const OrigRTCPeerConnection = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (OrigRTCPeerConnection) {
        const WrappedPC = function (...args) {
            const pc = new OrigRTCPeerConnection(...args);
            state.peerConnections.add(pc);
            origSetTimeout(syncCleanUiMode, 150);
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
        window.RTCPeerConnection = WrappedPC;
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

    let origGetUserMedia = null;
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

        navigator.mediaDevices.getUserMedia = async function (constraints) {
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
                if (stream.getVideoTracks().length > 0) {
                    state.localStreams.add(stream);
                    origSetTimeout(syncCleanUiMode, 150);
                }
                return stream;
            } catch (err) {
                console.warn('[AzarHelper] 自訂鏡頭參數套用失敗，退回預設:', err);
                const fallback = await origGetUserMedia(constraints);
                if (fallback.getVideoTracks().length > 0) {
                    state.localStreams.add(fallback);
                    origSetTimeout(syncCleanUiMode, 150);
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
        if (!origGetUserMedia || !navigator.mediaDevices?.enumerateDevices) {
            showToast('⚠️ 瀏覽器不支援鏡頭切換');
            return;
        }
        if (state.switching) return;

        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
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

    // ==================== 5. 點選畫面綁定原站按鈕（跳過／取消配對） ====================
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

    // ==================== 6. 工具列與分類分頁設定面板 ====================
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
        if (checkbox) {
            checkbox.checked = state.cleanUiEnabled;
        }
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
                const showAbove = rect.bottom + 300 > window.innerHeight && rect.top > 220;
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
                padding: 0 7px;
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

            /* 分類分頁設定面板 */
            #azar-settings-panel {
                position: fixed;
                top: 64px;
                right: 14px;
                z-index: 2147483647;
                width: min(312px, calc(100vw - 20px));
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
                grid-template-columns: repeat(4, 1fr);
                gap: 4px;
                padding: 0 10px 10px;
                border-bottom: 1px solid rgba(255, 255, 255, 0.08);
            }
            .az-tab {
                padding: 6px 4px;
                border-radius: 9px;
                border: 1px solid rgba(255, 255, 255, 0.1);
                background: rgba(255, 255, 255, 0.04);
                color: #9ca3af;
                font-size: 11.5px;
                font-weight: 700;
                cursor: pointer;
                text-align: center;
                white-space: nowrap;
                transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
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
                    <span>Azar 助手設定 v1.5.0</span>
                    <button id="azar-close-settings" class="az-close" type="button">✕</button>
                </div>

                <div class="az-tabs" role="tablist">
                    <button class="az-tab" type="button" role="tab" data-tab="cam">📷 鏡頭</button>
                    <button class="az-tab" type="button" role="tab" data-tab="ui">👁️ 介面</button>
                    <button class="az-tab" type="button" role="tab" data-tab="bind">🎯 按鈕</button>
                    <button class="az-tab" type="button" role="tab" data-tab="cool">⚡ 冷卻</button>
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

                    <!-- 分頁 2：介面與效能 -->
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
                            <div class="az-hint">可顯著減少手機與瀏覽器的渲染掉幀，並自動暫停無串流的背景影片。</div>
                        </div>
                    </div>

                    <!-- 分頁 3：按鈕綁定 -->
                    <div class="az-tab-panel" data-tab-panel="bind">
                        <div class="az-field">
                            <label class="az-label">跳過下一個（若點 ⏭️ 沒反應請點此指定原站按鈕）：</label>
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

                    <!-- 分頁 4：冷卻加速 -->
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
        document.getElementById('azar-btn-skip').addEventListener('click', guardClick(triggerSkipNext));
        document.getElementById('azar-btn-cancel').addEventListener('click', guardClick(triggerCancelMatch));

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

        // 綁定四個設定分類分頁按鈕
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
        switchSettingsTab(state.activeTab);
        syncCleanUiMode();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initUI);
    } else {
        initUI();
    }
})();
