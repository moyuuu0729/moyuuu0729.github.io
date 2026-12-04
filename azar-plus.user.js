// ==UserScript==
// @name         Azar Web 鏡頭切換 & 跳過解鎖 & 封包探測工具
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  支援 WebRTC 即時切換鏡頭、嘗試解除跳過按鈕冷卻、監聽配對封包中的性別欄位
// @match        https://azarlive.com/*
// @run-at       document-start
// @grant        none
// @updateURL    https://moyuuu0729.github.io/xpink-plus.user.js
// @downloadURL  https://moyuuu0729.github.io/xpink-plus.user.js
// ==/UserScript==

(function () {
    'use strict';

    // ==================== 設定區 ====================
    // 若「強制跳過」抓不到按鈕，請按 F12 檢查「下一個」按鈕的 class 或屬性後填在這裡
    const CUSTOM_SKIP_SELECTOR = '';
    // ===============================================

    const state = {
        selectedDeviceId: localStorage.getItem('azar_helper_cam_id') || '',
        peerConnections: new Set(),
        localStreams: new Set(),
        lastDetectedGender: '尚無封包資料',
        autoUnlockSkip: true
    };

    // ------------------------------------------------
    // 1. 攔截 RTCPeerConnection (用於通話中無縫替換視訊軌)
    // ------------------------------------------------
    const OrigRTCPeerConnection = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (OrigRTCPeerConnection) {
        window.RTCPeerConnection = function (...args) {
            const pc = new OrigRTCPeerConnection(...args);
            state.peerConnections.add(pc);
            pc.addEventListener('connectionstatechange', () => {
                if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
                    state.peerConnections.delete(pc);
                }
            });
            return pc;
        };
        window.RTCPeerConnection.prototype = OrigRTCPeerConnection.prototype;
        Object.setPrototypeOf(window.RTCPeerConnection, OrigRTCPeerConnection);
    }

    // ------------------------------------------------
    // 2. 攔截 getUserMedia (確保配對切換時維持指定鏡頭)
    // ------------------------------------------------
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

        navigator.mediaDevices.getUserMedia = async function (constraints) {
            const modifiedConstraints = constraints ? { ...constraints } : {};
            if (state.selectedDeviceId && modifiedConstraints.video) {
                if (modifiedConstraints.video === true) {
                    modifiedConstraints.video = { deviceId: { exact: state.selectedDeviceId } };
                } else if (typeof modifiedConstraints.video === 'object') {
                    modifiedConstraints.video = {
                        ...modifiedConstraints.video,
                        deviceId: { exact: state.selectedDeviceId }
                    };
                }
            }

            try {
                const stream = await origGetUserMedia(modifiedConstraints);
                if (stream.getVideoTracks().length > 0) {
                    state.localStreams.add(stream);
                }
                return stream;
            } catch (err) {
                // 若指定裝置失效則退回原始設定，避免黑畫面
                console.warn('[AzarHelper] 指定鏡頭啟動失敗，退回預設:', err);
                return origGetUserMedia(constraints);
            }
        };

        // 提供給外部切換鏡頭使用的原始呼叫
        window.__azarOrigGUM = origGetUserMedia;
    }

    async function switchCamera(deviceId) {
        state.selectedDeviceId = deviceId;
        localStorage.setItem('azar_helper_cam_id', deviceId);
        if (!deviceId || !window.__azarOrigGUM) return;

        try {
            const newStream = await window.__azarOrigGUM({
                video: { deviceId: { exact: deviceId } },
                audio: false
            });
            const newVideoTrack = newStream.getVideoTracks()[0];
            if (!newVideoTrack) return;

            // 替換所有進行中 WebRTC 連線的視訊軌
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

            // 同步更新本地預覽畫面
            for (const stream of state.localStreams) {
                const oldTracks = stream.getVideoTracks();
                oldTracks.forEach(t => {
                    stream.removeTrack(t);
                    t.stop();
                });
                stream.addTrack(newVideoTrack.clone());
            }

            updateStatus(`鏡頭已切換 (更新 ${replacedCount} 條通話連線)`);
        } catch (err) {
            console.error('[AzarHelper] 切換鏡頭錯誤:', err);
            updateStatus(`切換失敗: ${err.message}`);
        }
    }

    // ------------------------------------------------
    // 3. 封包探測器 (攔截 WebSocket / Fetch 檢查性別欄位)
    // ------------------------------------------------
    function inspectPayloadForGender(rawText, source) {
        if (!rawText || typeof rawText !== 'string') return;
        // 尋找常見的性別欄位關鍵字
        const match = rawText.match(/"(?:gender|sex|userGender|partnerGender)"\s*:\s*"?([A-Za-z0-9_-]+)"?/i);
        if (match) {
            const val = match[1].toUpperCase();
            let label = val;
            if (['M', 'MALE', '1', 'BOY'].includes(val)) label = '男生 (封包偵測)';
            else if (['F', 'FEMALE', '2', 'GIRL'].includes(val)) label = '女生 (封包偵測)';

            state.lastDetectedGender = `${label} [${source}]`;
            console.log('[AzarHelper] 封包偵測到性別資訊:', match[0]);
            updateGenderUI();
        }
    }

    // Hook WebSocket
    const OrigWebSocket = window.WebSocket;
    if (OrigWebSocket) {
        window.WebSocket = function (...args) {
            const ws = new OrigWebSocket(...args);
            ws.addEventListener('message', (event) => {
                if (typeof event.data === 'string') {
                    inspectPayloadForGender(event.data, 'WS');
                }
            });
            return ws;
        };
        window.WebSocket.prototype = OrigWebSocket.prototype;
        Object.assign(window.WebSocket, {
            CONNECTING: OrigWebSocket.CONNECTING,
            OPEN: OrigWebSocket.OPEN,
            CLOSING: OrigWebSocket.CLOSING,
            CLOSED: OrigWebSocket.CLOSED
        });
    }

    // Hook Fetch
    const origFetch = window.fetch;
    if (origFetch) {
        window.fetch = async function (...args) {
            const res = await origFetch.apply(this, args);
            try {
                const clone = res.clone();
                const ct = clone.headers.get('content-type') || '';
                if (ct.includes('application/json') || ct.includes('text/plain')) {
                    clone.text().then(txt => inspectPayloadForGender(txt, 'API')).catch(() => {});
                }
            } catch (_) {}
            return res;
        };
    }

    // ------------------------------------------------
    // 4. 強制解鎖與觸發「跳過 / 下一個」按鈕
    // ------------------------------------------------
    function findSkipButton() {
        if (CUSTOM_SKIP_SELECTOR) {
            return document.querySelector(CUSTOM_SKIP_SELECTOR);
        }
        // 啟發式搜尋：比對按鈕文字或 aria-label
        const candidates = document.querySelectorAll('button, [role="button"]');
        const keywords = ['next', 'skip', '下一個', '跳過', '下一位'];
        for (const el of candidates) {
            if (el.closest('#azar-helper-panel')) continue;
            const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').toLowerCase();
            if (keywords.some(k => text.includes(k))) {
                return el;
            }
        }
        return null;
    }

    function forceSkip() {
        const btn = findSkipButton();
        if (!btn) {
            updateStatus('找不到跳過按鈕，請用 F12 確認按鈕 Selector');
            return;
        }

        // 移除前端禁用狀態與鎖定樣式
        btn.disabled = false;
        btn.removeAttribute('disabled');
        btn.removeAttribute('aria-disabled');
        btn.style.pointerEvents = 'auto';
        btn.style.opacity = '1';

        // 嘗試直接點擊與觸發 React 綁定的 onClick
        btn.click();
        const reactPropsKey = Object.keys(btn).find(k => k.startsWith('__reactProps$'));
        if (reactPropsKey && typeof btn[reactPropsKey]?.onClick === 'function') {
            try {
                btn[reactPropsKey].onClick(new MouseEvent('click', { bubbles: true }));
            } catch (_) {}
        }

        updateStatus('已嘗試強制觸發跳過 (若無反應代表後端有冷卻限制)');
    }

    // 定期解除按鈕的 disabled 狀態（方便直接滑鼠點擊或按快捷鍵）
    setInterval(() => {
        if (!state.autoUnlockSkip) return;
        const btn = findSkipButton();
        if (btn && (btn.disabled || btn.getAttribute('aria-disabled') === 'true')) {
            btn.disabled = false;
            btn.removeAttribute('disabled');
            btn.removeAttribute('aria-disabled');
            btn.style.pointerEvents = 'auto';
        }
    }, 300);

    // ------------------------------------------------
    // 5. 懸浮控制面板 UI
    // ------------------------------------------------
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

        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter(d => d.kind === 'videoinput');

        select.innerHTML = '';
        if (videoInputs.length === 0) {
            const opt = document.createElement('option');
            opt.textContent = '未偵測到鏡頭 (請先授權權限)';
            select.appendChild(opt);
            return;
        }

        videoInputs.forEach((device, idx) => {
            const opt = document.createElement('option');
            opt.value = device.deviceId;
            opt.textContent = device.label || `攝影機 ${idx + 1}`;
            if (device.deviceId === state.selectedDeviceId) opt.selected = true;
            select.appendChild(opt);
        });
    }

    function initUI() {
        if (document.getElementById('azar-helper-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'azar-helper-panel';
        panel.style.cssText = `
            position: fixed; top: 16px; right: 16px; z-index: 999999;
            width: 260px; padding: 12px; border-radius: 10px;
            background: rgba(20, 20, 24, 0.9); color: #fff;
            font-family: system-ui, -apple-system, sans-serif; font-size: 13px;
            box-shadow: 0 4px 16px rgba(0,0,0,0.4); backdrop-filter: blur(6px);
            border: 1px solid rgba(255,255,255,0.12);
        `;

        panel.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:bold;">
                <span>Azar 控制面板</span>
                <button id="azar-toggle-min" style="background:none;border:none;color:#aaa;cursor:pointer;font-size:14px;">—</button>
            </div>
            <div id="azar-panel-body">
                <div style="margin-bottom:8px;">
                    <label style="display:block;color:#bbb;font-size:11px;margin-bottom:4px;">切換鏡頭：</label>
                    <div style="display:flex;gap:4px;">
                        <select id="azar-cam-select" style="flex:1;padding:4px;border-radius:4px;background:#2c2c34;color:#fff;border:1px solid #444;font-size:12px;"></select>
                        <button id="azar-cam-refresh" title="重新整理清單" style="padding:4px 8px;border-radius:4px;background:#3a3a44;color:#fff;border:none;cursor:pointer;">↻</button>
                    </div>
                </div>

                <div style="margin-bottom:8px;display:flex;gap:6px;">
                    <button id="azar-force-skip" style="flex:1;padding:6px;border-radius:6px;background:#00c853;color:#000;font-weight:bold;border:none;cursor:pointer;">
                        強制跳過 (Alt+S)
                    </button>
                </div>

                <div style="margin-bottom:8px;padding:6px;border-radius:6px;background:rgba(255,255,255,0.06);font-size:12px;">
                    <span style="color:#aaa;">封包性別探測：</span>
                    <strong id="azar-helper-gender" style="color:#ffd54f;">等待配對...</strong>
                </div>

                <div id="azar-helper-status" style="font-size:11px;color:#90caf9;word-break:break-all;">就緒</div>
            </div>
        `;

        document.body.appendChild(panel);

        document.getElementById('azar-cam-select').addEventListener('change', (e) => {
            switchCamera(e.target.value);
        });
        document.getElementById('azar-cam-refresh').addEventListener('click', refreshCameraList);
        document.getElementById('azar-force-skip').addEventListener('click', forceSkip);
        document.getElementById('azar-toggle-min').addEventListener('click', () => {
            const body = document.getElementById('azar-panel-body');
            body.style.display = body.style.display === 'none' ? 'block' : 'none';
        });

        // 快捷鍵 Alt + S 強制跳過
        window.addEventListener('keydown', (e) => {
            if (e.altKey && e.key.toLowerCase() === 's') {
                e.preventDefault();
                forceSkip();
            }
        });

        refreshCameraList();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initUI);
    } else {
        initUI();
    }
})();
