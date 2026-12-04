// ==UserScript==
// @name         Azar 鏡頭切換與跳過助手
// @namespace    https://azarlive.com/
// @version      1.0.0
// @description  支援 WebRTC 通話中無縫切換鏡頭並記憶裝置、嘗試解除跳過按鈕前端冷卻、監聽配對封包性別欄位（手機與電腦通用）
// @match        https://azarlive.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const STORAGE_KEYS = {
        CAM_ID: 'azar_helper_cam_id',
        SKIP_SEL: 'azar_helper_skip_selector',
        AUTO_UNLOCK: 'azar_helper_auto_unlock',
    };

    const state = {
        selectedDeviceId: localStorage.getItem(STORAGE_KEYS.CAM_ID) || '',
        customSkipSelector: localStorage.getItem(STORAGE_KEYS.SKIP_SEL) || '',
        autoUnlockSkip: localStorage.getItem(STORAGE_KEYS.AUTO_UNLOCK) !== 'false',
        peerConnections: new Set(),
        localStreams: new Set(),
        lastDetectedGender: '等待配對...',
        panelOpen: false,
    };

    // ==================== 1. 攔截 RTCPeerConnection ====================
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

    // ==================== 2. 攔截 getUserMedia ====================
    let origGetUserMedia = null;
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

        navigator.mediaDevices.getUserMedia = async function (constraints) {
            const modified = constraints ? { ...constraints } : {};
            if (state.selectedDeviceId && modified.video) {
                if (modified.video === true) {
                    modified.video = { deviceId: { exact: state.selectedDeviceId } };
                } else if (typeof modified.video === 'object') {
                    modified.video = {
                        ...modified.video,
                        deviceId: { exact: state.selectedDeviceId },
                    };
                }
            }

            try {
                const stream = await origGetUserMedia(modified);
                if (stream.getVideoTracks().length > 0) {
                    state.localStreams.add(stream);
                }
                return stream;
            } catch (err) {
                console.warn('[AzarHelper] 指定鏡頭啟動失敗，退回預設裝置:', err);
                const fallbackStream = await origGetUserMedia(constraints);
                if (fallbackStream.getVideoTracks().length > 0) {
                    state.localStreams.add(fallbackStream);
                }
                return fallbackStream;
            }
        };
    }

    async function switchCamera(deviceId) {
        state.selectedDeviceId = deviceId;
        localStorage.setItem(STORAGE_KEYS.CAM_ID, deviceId);
        if (!deviceId || !origGetUserMedia) return;

        try {
            const newStream = await origGetUserMedia({
                video: { deviceId: { exact: deviceId } },
                audio: false,
            });
            const newVideoTrack = newStream.getVideoTracks()[0];
            if (!newVideoTrack) return;

            let replacedCount = 0;
            for (const pc of state.peerConnections) {
                const senders = pc.getSenders ? pc.getSenders() : [];
                for (const sender of senders) {
                    if (sender.track && sender.track.kind === 'video') {
                        await sender.replaceTrack(newVideoTrack);
                        replacedCount++;
                    }
                }
            }

            for (const stream of state.localStreams) {
                const oldTracks = stream.getVideoTracks();
                oldTracks.forEach((t) => {
                    stream.removeTrack(t);
                    if (t !== newVideoTrack) t.stop();
                });
                stream.addTrack(newVideoTrack.clone());
            }

            updateStatus(`鏡頭已切換（同步 ${replacedCount} 條連線）`);
        } catch (err) {
            console.error('[AzarHelper] 切換鏡頭失敗:', err);
            updateStatus(`切換失敗：${err.message}`);
        }
    }

    // ==================== 3. WebSocket / Fetch 性別欄位探測 ====================
    function inspectPayloadForGender(rawText, source) {
        if (!rawText || typeof rawText !== 'string') return;
        const match = rawText.match(/"(?:gender|sex|userGender|partnerGender)"\s*:\s*"?([A-Za-z0-9_-]+)"?/i);
        if (!match) return;

        const val = match[1].toUpperCase();
        let label = val;
        if (['M', 'MALE', '1', 'BOY'].includes(val)) label = '男生';
        else if (['F', 'FEMALE', '2', 'GIRL'].includes(val)) label = '女生';

        state.lastDetectedGender = `${label}（${source} 封包）`;
        console.log('[AzarHelper] 封包偵測到性別欄位:', match[0]);
        updateGenderUI();
    }

    const OrigWebSocket = window.WebSocket;
    if (OrigWebSocket) {
        const WrappedWS = function (...args) {
            const ws = new OrigWebSocket(...args);
            ws.addEventListener('message', (event) => {
                if (typeof event.data === 'string') {
                    inspectPayloadForGender(event.data, 'WS');
                }
            });
            return ws;
        };
        WrappedWS.prototype = OrigWebSocket.prototype;
        Object.assign(WrappedWS, {
            CONNECTING: OrigWebSocket.CONNECTING,
            OPEN: OrigWebSocket.OPEN,
            CLOSING: OrigWebSocket.CLOSING,
            CLOSED: OrigWebSocket.CLOSED,
        });
        window.WebSocket = WrappedWS;
    }

    const origFetch = window.fetch;
    if (origFetch) {
        window.fetch = async function (...args) {
            const res = await origFetch.apply(this, args);
            try {
                const clone = res.clone();
                const ct = clone.headers.get('content-type') || '';
                if (ct.includes('application/json') || ct.includes('text/plain')) {
                    clone.text().then((txt) => inspectPayloadForGender(txt, 'API')).catch(() => {});
                }
            } catch (_) {}
            return res;
        };
    }

    // ==================== 4. 強制解鎖與觸發跳過按鈕 ====================
    function findSkipButton() {
        if (state.customSkipSelector) {
            try {
                const el = document.querySelector(state.customSkipSelector);
                if (el) return el;
            } catch (_) {}
        }

        const candidates = document.querySelectorAll('button, [role="button"]');
        const keywords = ['next', 'skip', '下一個', '跳過', '下一位'];
        for (const el of candidates) {
            if (el.closest('#azar-helper-root')) continue;
            const label = (
                el.innerText ||
                el.getAttribute('aria-label') ||
                el.getAttribute('title') ||
                ''
            ).toLowerCase();
            if (keywords.some((k) => label.includes(k))) {
                return el;
            }
        }
        return null;
    }

    function unlockButtonElement(btn) {
        if (!btn) return;
        btn.disabled = false;
        btn.removeAttribute('disabled');
        btn.removeAttribute('aria-disabled');
        btn.style.pointerEvents = 'auto';
        btn.style.opacity = '1';
    }

    function forceSkip() {
        const btn = findSkipButton();
        if (!btn) {
            updateStatus('找不到跳過按鈕，請於下方填入自訂 Selector');
            return;
        }

        unlockButtonElement(btn);
        btn.click();

        const reactPropsKey = Object.keys(btn).find((k) => k.startsWith('__reactProps$'));
        if (reactPropsKey && typeof btn[reactPropsKey]?.onClick === 'function') {
            try {
                btn[reactPropsKey].onClick(new MouseEvent('click', { bubbles: true }));
            } catch (_) {}
        }

        updateStatus('已強制觸發跳過（若無反應代表後端有冷卻限制）');
    }

    setInterval(() => {
        if (!state.autoUnlockSkip) return;
        const btn = findSkipButton();
        if (btn && (btn.disabled || btn.getAttribute('aria-disabled') === 'true')) {
            unlockButtonElement(btn);
        }
    }, 300);

    // ==================== 5. 懸浮控制面板（手機 / 電腦通用） ====================
    function updateStatus(msg) {
        const el = document.getElementById('azar-helper-status');
        if (el) el.textContent = msg;
    }

    function updateGenderUI() {
        const el = document.getElementById('azar-helper-gender');
        if (el) el.textContent = state.lastDetectedGender;
    }

    async function refreshCameraList() {
        const select = document.getElementById('azar-cam-select');
        if (!select || !navigator.mediaDevices?.enumerateDevices) return;

        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const videoInputs = devices.filter((d) => d.kind === 'videoinput');

            select.innerHTML = '';
            if (videoInputs.length === 0) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = '未偵測到鏡頭（請先授權權限）';
                select.appendChild(opt);
                return;
            }

            const defaultOpt = document.createElement('option');
            defaultOpt.value = '';
            defaultOpt.textContent = '跟隨網站預設鏡頭';
            select.appendChild(defaultOpt);

            videoInputs.forEach((device, idx) => {
                const opt = document.createElement('option');
                opt.value = device.deviceId;
                opt.textContent = device.label || `攝影機 ${idx + 1}`;
                if (device.deviceId === state.selectedDeviceId) opt.selected = true;
                select.appendChild(opt);
            });
            updateStatus(`已偵測到 ${videoInputs.length} 個鏡頭`);
        } catch (err) {
            updateStatus(`讀取鏡頭清單失敗：${err.message}`);
        }
    }

    function makeDraggable(el, onTap) {
        let startX = 0;
        let startY = 0;
        let origLeft = 0;
        let origTop = 0;
        let moved = false;
        let dragging = false;

        const onStart = (clientX, clientY) => {
            dragging = true;
            moved = false;
            const rect = el.getBoundingClientRect();
            origLeft = rect.left;
            origTop = rect.top;
            startX = clientX;
            startY = clientY;
        };

        const onMove = (clientX, clientY) => {
            if (!dragging) return;
            const dx = clientX - startX;
            const dy = clientY - startY;
            if (Math.hypot(dx, dy) > 6) moved = true;
            if (!moved) return;

            const maxX = window.innerWidth - el.offsetWidth - 8;
            const maxY = window.innerHeight - el.offsetHeight - 8;
            const nextLeft = Math.max(8, Math.min(maxX, origLeft + dx));
            const nextTop = Math.max(8, Math.min(maxY, origTop + dy));
            el.style.left = `${nextLeft}px`;
            el.style.top = `${nextTop}px`;
            el.style.right = 'auto';
            el.style.bottom = 'auto';
        };

        const onEnd = () => {
            if (!dragging) return;
            dragging = false;
            if (!moved && typeof onTap === 'function') onTap();
        };

        el.addEventListener('mousedown', (e) => onStart(e.clientX, e.clientY));
        window.addEventListener('mousemove', (e) => onMove(e.clientX, e.clientY));
        window.addEventListener('mouseup', onEnd);

        el.addEventListener('touchstart', (e) => {
            if (e.touches.length === 1) onStart(e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: true });
        el.addEventListener('touchmove', (e) => {
            if (dragging && e.touches.length === 1) {
                if (moved && e.cancelable) e.preventDefault();
                onMove(e.touches[0].clientX, e.touches[0].clientY);
            }
        }, { passive: false });
        el.addEventListener('touchend', onEnd, { passive: true });
    }

    function initUI() {
        if (!document.body || document.getElementById('azar-helper-root')) return;

        const style = document.createElement('style');
        style.textContent = `
            #azar-helper-root {
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            }
            #azar-fab {
                position: fixed;
                top: 16px;
                right: 16px;
                z-index: 2147483646;
                width: 46px;
                height: 46px;
                border-radius: 50%;
                border: 2px solid rgba(34, 197, 94, 0.85);
                background: rgba(18, 20, 26, 0.92);
                color: #4ade80;
                font-size: 20px;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: grab;
                box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45), 0 0 14px rgba(34, 197, 94, 0.35);
                user-select: none;
                touch-action: none;
            }
            #azar-helper-panel {
                position: fixed;
                top: 70px;
                right: 16px;
                z-index: 2147483647;
                width: min(290px, calc(100vw - 24px));
                padding: 14px;
                border-radius: 14px;
                background: rgba(18, 20, 26, 0.94);
                color: #f3f4f6;
                font-size: 13px;
                border: 1.5px solid rgba(34, 197, 94, 0.65);
                box-shadow: 0 10px 30px rgba(0, 0, 0, 0.55);
                backdrop-filter: blur(10px);
                -webkit-backdrop-filter: blur(10px);
                display: none;
            }
            #azar-helper-panel.open {
                display: block;
            }
            .az-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                margin-bottom: 10px;
                font-weight: 700;
                font-size: 14px;
                color: #fff;
            }
            .az-close {
                background: rgba(255, 255, 255, 0.1);
                border: none;
                color: #d1d5db;
                width: 26px;
                height: 26px;
                border-radius: 8px;
                cursor: pointer;
                font-size: 13px;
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
                background: #181a20;
                color: #fff;
            }
            .az-btn {
                padding: 7px 10px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.08);
                color: #fff;
                font-size: 12.5px;
                font-weight: 700;
                cursor: pointer;
            }
            .az-btn-primary {
                width: 100%;
                background: linear-gradient(135deg, #22c55e, #14b8a6);
                border: none;
                color: #062214;
                padding: 9px 12px;
            }
            .az-box {
                padding: 8px 10px;
                border-radius: 8px;
                background: rgba(255, 255, 255, 0.05);
                border: 1px solid rgba(255, 255, 255, 0.08);
                font-size: 12px;
            }
            .az-check {
                display: flex;
                align-items: center;
                gap: 6px;
                font-size: 12px;
                color: #d1d5db;
                cursor: pointer;
            }
            #azar-helper-status {
                margin-top: 8px;
                font-size: 11.5px;
                color: #86efac;
                word-break: break-all;
            }
        `;
        document.head.appendChild(style);

        const root = document.createElement('div');
        root.id = 'azar-helper-root';
        root.innerHTML = `
            <div id="azar-fab" title="Azar 助手（可拖曳）">📷</div>
            <div id="azar-helper-panel">
                <div class="az-head">
                    <span>Azar 控制面板 v1.0.0</span>
                    <button id="azar-close-btn" class="az-close" type="button">✕</button>
                </div>

                <div class="az-group">
                    <label class="az-label" for="azar-cam-select">切換鏡頭（通話中即時套用）：</label>
                    <div class="az-row">
                        <select id="azar-cam-select" class="az-select"></select>
                        <button id="azar-cam-refresh" class="az-btn" type="button" title="重新整理鏡頭清單">↻</button>
                    </div>
                </div>

                <div class="az-group">
                    <button id="azar-force-skip" class="az-btn az-btn-primary" type="button">
                        ⏭️ 強制跳過 / 下一位（Alt+S）
                    </button>
                </div>

                <div class="az-group">
                    <label class="az-check">
                        <input id="azar-auto-unlock" type="checkbox" ${state.autoUnlockSkip ? 'checked' : ''}>
                        <span>自動解除跳過按鈕前端冷卻鎖定</span>
                    </label>
                </div>

                <div class="az-group">
                    <label class="az-label" for="azar-skip-sel">自訂跳過按鈕 Selector（抓不到時選填）：</label>
                    <div class="az-row">
                        <input id="azar-skip-sel" class="az-input" type="text" placeholder='例如 button[data-testid="next"]' value="${state.customSkipSelector.replace(/"/g, '&quot;')}">
                        <button id="azar-save-sel" class="az-btn" type="button">儲存</button>
                    </div>
                </div>

                <div class="az-box">
                    <span style="color:#9ca3af;">封包性別探測：</span>
                    <strong id="azar-helper-gender" style="color:#fde047;">${state.lastDetectedGender}</strong>
                </div>

                <div id="azar-helper-status">就緒</div>
            </div>
        `;
        document.body.appendChild(root);

        const fab = document.getElementById('azar-fab');
        const panel = document.getElementById('azar-helper-panel');

        const togglePanel = () => {
            state.panelOpen = !state.panelOpen;
            panel.classList.toggle('open', state.panelOpen);
            if (state.panelOpen) refreshCameraList();
        };

        makeDraggable(fab, togglePanel);
        document.getElementById('azar-close-btn').addEventListener('click', togglePanel);

        document.getElementById('azar-cam-select').addEventListener('change', (e) => {
            const val = e.target.value;
            if (!val) {
                state.selectedDeviceId = '';
                localStorage.removeItem(STORAGE_KEYS.CAM_ID);
                updateStatus('已恢復跟隨網站預設鏡頭');
                return;
            }
            switchCamera(val);
        });

        document.getElementById('azar-cam-refresh').addEventListener('click', refreshCameraList);
        document.getElementById('azar-force-skip').addEventListener('click', forceSkip);

        document.getElementById('azar-auto-unlock').addEventListener('change', (e) => {
            state.autoUnlockSkip = e.target.checked;
            localStorage.setItem(STORAGE_KEYS.AUTO_UNLOCK, String(state.autoUnlockSkip));
            updateStatus(state.autoUnlockSkip ? '已開啟自動解除按鈕鎖定' : '已關閉自動解除按鈕鎖定');
        });

        document.getElementById('azar-save-sel').addEventListener('click', () => {
            const val = document.getElementById('azar-skip-sel').value.trim();
            state.customSkipSelector = val;
            localStorage.setItem(STORAGE_KEYS.SKIP_SEL, val);
            updateStatus(val ? `已儲存自訂 Selector：${val}` : '已清除自訂 Selector，改回自動搜尋');
        });

        window.addEventListener('keydown', (e) => {
            if (e.altKey && e.key.toLowerCase() === 's') {
                e.preventDefault();
                forceSkip();
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initUI);
    } else {
        initUI();
    }
})();
