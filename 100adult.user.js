// ==UserScript==
// @name         100Adults 遠端寸止：女性房間自動監控搶進（秒點下指令）
// @namespace    https://100adults.com/
// @version      1.0.0
// @description  自動監控 100adults.com 遠端寸止房間列表，偵測到女性招募且可進入的新房間時，立刻自動點擊「下指令」進入並發出提示音。
// @match        *://100adults.com/*/sundome/remote*
// @match        *://*.100adults.com/*/sundome/remote*
// @match        *://100adults.com/sundome/remote*
// @match        *://*.100adults.com/sundome/remote*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @updateURL    https://moyuuu0729.github.io/100adults-remote.user.js
// @downloadURL  https://moyuuu0729.github.io/100adults-remote.user.js
// ==/UserScript==

(function () {
    'use strict';

    const CFG_KEY = 'a100_remote_autojoin_cfg_v1';
    const STATE_KEY = 'a100_remote_autojoin_state_v1';

    const DEFAULT_CFG = {
        monitoring: false,
        refreshSec: 4, // 0 = 不自動重整（僅監聽動態變動）
        preferSoftRefresh: true,
        onlyNewRooms: false, // true = 忽略開始監控當下已存在的房間，只搶新出現的
        skipPasswordRooms: true,
        autoPauseOnEnter: true,
        soundAlert: true,
        actionKeywords: ['下指令', '給予指令', '發出指令', '開始指令', '控制', '進入', '參加', '開始', '指示', '命令', 'Command', 'Join'],
        blockedStatusKeywords: ['滿員', '已滿', '進行中', '遊玩中', '控制中', '結束', '已結束', '關閉', 'full', 'playing', 'closed', 'ended'],
        customFemaleSelector: '', // 透過「學習女性標記」綁定的精準選擇器
        panelCollapsed: false
    };

    const DEFAULT_STATE = {
        baselineKeys: [], // 開啟「只搶新房」時的既有房間清單
        lastClickedKey: '',
        lastClickedTs: 0,
        lastEnterMsg: ''
    };

    let cfg = loadJson(CFG_KEY, DEFAULT_CFG);
    let state = loadJson(STATE_KEY, DEFAULT_STATE);

    let countdownTimer = null;
    let countdownLeft = 0;
    let scanTimer = null;
    let audioCtx = null;
    let toastTimer = null;
    let learningMode = false;

    function loadJson(key, fallback) {
        try {
            const raw = typeof GM_getValue === 'function' ? GM_getValue(key, null) : localStorage.getItem(key);
            const parsed = !raw ? {} : (typeof raw === 'string' ? JSON.parse(raw) : raw);
            return Object.assign({}, fallback, parsed);
        } catch {
            return Object.assign({}, fallback);
        }
    }

    function saveCfg() {
        try {
            if (typeof GM_setValue === 'function') GM_setValue(CFG_KEY, cfg);
            else localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
        } catch {}
    }

    function saveState() {
        try {
            if (typeof GM_setValue === 'function') GM_setValue(STATE_KEY, state);
            else localStorage.setItem(STATE_KEY, JSON.stringify(state));
        } catch {}
    }

    function isListPage() {
        return /\/sundome\/remote\/list(?:\/|$)/i.test(location.pathname);
    }

    // ==================== 1. 樣式注入 ====================
    const CSS = `
        #a100-panel, #a100-panel * {
            box-sizing: border-box !important;
        }
        #a100-panel {
            position: fixed;
            right: 12px;
            bottom: calc(16px + env(safe-area-inset-bottom, 0px));
            z-index: 2147483645;
            width: min(332px, calc(100vw - 24px));
            border-radius: 16px;
            background: rgba(18, 18, 26, 0.96);
            border: 1.5px solid rgba(236, 72, 153, 0.65);
            box-shadow: 0 12px 34px rgba(0, 0, 0, 0.72);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            color: #f3f4f6;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
            font-size: 12.5px;
            overflow: hidden;
            user-select: none;
        }
        #a100-panel.monitoring {
            border-color: rgba(34, 197, 94, 0.9);
            box-shadow: 0 0 0 1px rgba(34, 197, 94, 0.3), 0 12px 34px rgba(0, 0, 0, 0.75);
        }
        #a100-panel.collapsed {
            width: auto;
            border-radius: 999px;
        }
        #a100-panel.collapsed .a100-body {
            display: none;
        }
        .a100-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 12px;
            background: linear-gradient(135deg, rgba(236, 72, 153, 0.25), rgba(139, 92, 246, 0.2));
            cursor: grab;
            touch-action: none;
            font-weight: 800;
            font-size: 12.5px;
        }
        #a100-panel.monitoring .a100-head {
            background: linear-gradient(135deg, rgba(34, 197, 94, 0.3), rgba(16, 185, 129, 0.2));
        }
        .a100-body {
            padding: 10px 12px 12px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            max-height: min(78vh, 620px);
            overflow-y: auto;
        }
        .a100-status-box {
            padding: 7px 10px;
            border-radius: 10px;
            background: rgba(255, 255, 255, 0.05);
            border: 1px solid rgba(255, 255, 255, 0.1);
            font-size: 12px;
            font-weight: 700;
            color: #e5e7eb;
            line-height: 1.45;
            font-variant-numeric: tabular-nums;
        }
        .a100-status-box.active {
            background: rgba(34, 197, 94, 0.14);
            border-color: rgba(34, 197, 94, 0.45);
            color: #bbf7d0;
        }
        .a100-section {
            display: flex;
            flex-direction: column;
            gap: 5px;
            padding-top: 7px;
            border-top: 1px solid rgba(255, 255, 255, 0.08);
        }
        .a100-sec-title {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 11.5px;
            font-weight: 700;
            color: #cbd5e1;
        }
        .a100-grid-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 5px;
        }
        .a100-grid-5 {
            display: grid;
            grid-template-columns: repeat(5, 1fr);
            gap: 4px;
        }
        .a100-btn {
            padding: 6px 8px;
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.15);
            background: rgba(255, 255, 255, 0.06);
            color: #d1d5db;
            font-size: 11.5px;
            font-weight: 700;
            text-align: center;
            cursor: pointer;
            line-height: 1.25;
            transition: background 0.15s, border-color 0.15s, transform 0.1s;
        }
        .a100-btn:active {
            transform: scale(0.96);
        }
        .a100-btn.primary {
            background: linear-gradient(135deg, #ec4899, #8b5cf6);
            border-color: transparent;
            color: #fff;
            padding: 9px 10px;
            font-size: 13px;
        }
        .a100-btn.stop {
            background: linear-gradient(135deg, #ef4444, #f97316);
            border-color: transparent;
            color: #fff;
            padding: 9px 10px;
            font-size: 13px;
        }
        .a100-btn.on {
            background: rgba(236, 72, 153, 0.28);
            border-color: rgba(244, 114, 182, 0.85);
            color: #fff;
        }
        .a100-diag-box {
            display: none;
            flex-direction: column;
            gap: 4px;
            max-height: 150px;
            overflow-y: auto;
            padding: 6px;
            border-radius: 8px;
            background: rgba(0, 0, 0, 0.38);
            border: 1px solid rgba(255, 255, 255, 0.1);
            font-size: 11px;
            line-height: 1.4;
        }
        .a100-diag-box.open {
            display: flex;
        }
        .a100-diag-row {
            padding: 4px 6px;
            border-radius: 6px;
            background: rgba(255, 255, 255, 0.05);
            word-break: break-word;
        }
        .a100-diag-row.match {
            background: rgba(34, 197, 94, 0.18);
            border: 1px solid rgba(34, 197, 94, 0.45);
            color: #dcfce7;
        }
        .a100-card-highlight {
            outline: 2.5px solid #22c55e !important;
            outline-offset: 2px !important;
        }
        #a100-learn-banner {
            position: fixed;
            top: calc(12px + env(safe-area-inset-top, 0px));
            left: 50%;
            transform: translateX(-50%);
            z-index: 2147483647;
            padding: 10px 14px;
            border-radius: 12px;
            background: rgba(18, 18, 26, 0.96);
            border: 1.5px solid #ec4899;
            color: #fff;
            font-size: 12.5px;
            font-weight: 700;
            box-shadow: 0 8px 26px rgba(0, 0, 0, 0.7);
            display: none;
            align-items: center;
            gap: 10px;
            max-width: calc(100vw - 24px);
        }
        #a100-learn-banner.open {
            display: flex;
        }
        #a100-toast {
            position: fixed;
            left: 50%;
            bottom: calc(28px + env(safe-area-inset-bottom, 0px));
            transform: translateX(-50%);
            z-index: 2147483647;
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(18, 18, 26, 0.96);
            border: 1px solid rgba(236, 72, 153, 0.75);
            color: #fff;
            font-size: 13px;
            font-weight: 700;
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.18s ease;
            max-width: calc(100vw - 32px);
            text-align: center;
        }
        #a100-toast.show {
            opacity: 1;
        }
    `;

    function injectStyles() {
        if (typeof GM_addStyle === 'function') {
            GM_addStyle(CSS);
        } else {
            const st = document.createElement('style');
            st.textContent = CSS;
            (document.head || document.documentElement).appendChild(st);
        }
    }

    function showToast(msg, duration = 2600) {
        if (!document.body) return;
        let el = document.getElementById('a100-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'a100-toast';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), duration);
    }

    // ==================== 2. 音效提醒 ====================
    function unlockAudio() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        } catch {}
    }

    function playSuccessChime() {
        if (!cfg.soundAlert) return;
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});

            const now = audioCtx.currentTime;
            [880, 1174.66, 1567.98].forEach((freq, i) => {
                const osc = audioCtx.createOscillator();
                const gain = audioCtx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, now + i * 0.08);
                gain.gain.setValueAtTime(0.001, now + i * 0.08);
                gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.08 + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.22);
                osc.connect(gain);
                gain.connect(audioCtx.destination);
                osc.start(now + i * 0.08);
                osc.stop(now + i * 0.08 + 0.24);
            });
        } catch {}
    }

    // ==================== 3. 房間卡片與女性辨識核心 ====================
    function isElementVisible(el) {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05;
    }

    function isControlDisabled(el) {
        if (!el) return true;
        if (el.disabled || el.getAttribute('disabled') !== null) return true;
        if (el.getAttribute('aria-disabled') === 'true') return true;
        const cls = String(el.className || '').toLowerCase();
        if (/\b(?:disabled|is-disabled|btn-disabled|inactive)\b/.test(cls)) return true;
        const cs = getComputedStyle(el);
        if (cs.pointerEvents === 'none') return true;
        return false;
    }

    function isActionControl(el) {
        if (!el || el.closest('#a100-panel, #a100-learn-banner, header, nav, footer')) return false;
        if (!isElementVisible(el)) return false;

        const txt = (el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        const href = el.tagName === 'A' ? (el.getAttribute('href') || '') : '';

        // 排除明顯非進入房間的連結（建立房間、重新整理、分頁、說明等）
        if (href && /\/(?:list|create|new|add|make|help|about|login|register|signup)(?:\/|\?|$)/i.test(href)) {
            return false;
        }
        if (/^(?:建立|創建|新增|招募|開設|重新整理|刷新|更新|登入|註冊|返回|上一頁|下一頁|篩選|搜尋)$/i.test(txt)) {
            return false;
        }

        const kwMatched = cfg.actionKeywords.some((kw) => kw && txt.toLowerCase().includes(kw.toLowerCase()));
        if (kwMatched && txt.length <= 32) {
            return true;
        }

        // 若連結直接指向某個遠端寸止房間 ID（例如 /zh-hant/sundome/remote/12345 或 /room/xxxx）
        if (href && /\/sundome\/remote\/(?!list\b|create\b|new\b)[a-z0-9_-]{2,}/i.test(href)) {
            return true;
        }

        return false;
    }

    function findEnclosingCard(actionEl, allActions) {
        let cur = actionEl.parentElement;
        let best = actionEl.parentElement || actionEl;

        for (let depth = 0; depth < 8 && cur && cur !== document.body && cur !== document.documentElement; depth++) {
            const tag = cur.tagName;
            if (tag === 'MAIN' || tag === 'BODY' || tag === 'HTML') break;

            // 統計此容器內包含幾個動作按鈕，最多只能包含 1 個（代表單一房間卡片）
            let actionCount = 0;
            for (const act of allActions) {
                if (cur.contains(act)) {
                    actionCount++;
                    if (actionCount > 1) break;
                }
            }
            if (actionCount > 1) break;

            best = cur;
            // 若命中語意化的列或卡片標籤，可直接視為房間容器
            if (tag === 'TR' || tag === 'LI' || tag === 'ARTICLE') {
                break;
            }
            const cls = String(cur.className || '').toLowerCase();
            if (/\b(?:card|room|item|row|box|panel|entry)\b/.test(cls) && (cur.textContent || '').trim().length >= 8) {
                best = cur;
            }
            cur = cur.parentElement;
        }

        return best;
    }

    function detectGender(card) {
        // 1. 優先使用使用者透過「🎯 學習女性標記」綁定的精準選擇器
        if (cfg.customFemaleSelector) {
            try {
                if (card.matches(cfg.customFemaleSelector) || card.querySelector(cfg.customFemaleSelector)) {
                    return { gender: 'female', reason: '自訂女標' };
                }
            } catch {}
        }

        let femaleScore = 0;
        let maleScore = 0;
        let reason = '';

        // 2. 檢查所有元素的 class / attr / src / alt / title（最準確，不會被房間描述詞干擾）
        const nodes = [card, ...Array.from(card.querySelectorAll('*'))];
        for (const el of nodes) {
            const cls = typeof el.className === 'string' ? el.className : (el.className?.baseVal || '');
            const attrStr = [
                cls,
                el.getAttribute('alt'),
                el.getAttribute('title'),
                el.getAttribute('aria-label'),
                el.getAttribute('data-gender'),
                el.getAttribute('data-sex'),
                el.getAttribute('src')
            ].filter(Boolean).join(' ');

            if (attrStr) {
                if (/\b(?:female|woman|girl|venus|fa-venus|gender-f|gender_f|sex-f|icon-female|is-female)\b/i.test(attrStr) || /女性|女方|女生/.test(attrStr)) {
                    femaleScore += 10;
                    reason = reason || '屬性/圖示(女)';
                }
                if (/\b(?:male|man|boy|mars|fa-mars|gender-m|gender_m|sex-m|icon-male|is-male)\b/i.test(attrStr) || /男性|男方|男生/.test(attrStr)) {
                    maleScore += 10;
                    reason = reason || '屬性/圖示(男)';
                }
            }

            // 檢查短標籤葉節點（例如 <span>女性</span>、<span>♀</span>、<span>女</span>）
            if (el.children.length === 0) {
                const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
                if (t && t.length <= 12) {
                    if (/^(?:♀|女性|女|女生|女子|女方|female|woman|girl)$/i.test(t) || t.includes('♀')) {
                        femaleScore += 8;
                        reason = reason || `標籤「${t}」`;
                    } else if (/^(?:♂|男性|男|男生|男子|男方|male|man|boy)$/i.test(t) || t.includes('♂')) {
                        maleScore += 8;
                        reason = reason || `標籤「${t}」`;
                    }
                }
            }
        }

        if (femaleScore > maleScore && femaleScore > 0) {
            return { gender: 'female', reason: reason || '女性標記' };
        }
        if (maleScore > femaleScore && maleScore > 0) {
            return { gender: 'male', reason: reason || '男性標記' };
        }

        // 3. 退回全文比對（刻意排除「招募女性／限女性／希望女性」等對方條件詞）
        const fullText = (card.innerText || card.textContent || '').replace(/\s+/g, ' ').trim();
        const cleanedText = fullText
            .replace(/(?:招募|募集|徵求|尋找|希望|想要|限|徵|求)[\s：:]*[男女]性?/g, '')
            .replace(/男女/g, '');

        const hasF = /(?:♀|女性|女方|女生|女子|\bfemale\b)/i.test(cleanedText);
        const hasM = /(?:♂|男性|男方|男生|男子|\bmale\b)/i.test(cleanedText);

        if (hasF && !hasM) return { gender: 'female', reason: '內文(女性)' };
        if (hasM && !hasF) return { gender: 'male', reason: '內文(男性)' };
        return { gender: 'unknown', reason: '未偵測到性別' };
    }

    function hasPasswordLock(card) {
        const text = (card.innerText || card.textContent || '');
        if (/🔒|🔐|密碼|密码|パスワード|password|private/i.test(text)) return true;
        return Boolean(card.querySelector('[class*="lock" i], [alt*="lock" i], [title*="密碼"], [title*="lock" i]'));
    }

    function extractRoomKey(card, actionEl) {
        if (actionEl.tagName === 'A' && actionEl.getAttribute('href')) {
            return actionEl.getAttribute('href').trim();
        }
        const innerLink = card.querySelector('a[href*="/sundome/remote/"]');
        if (innerLink && innerLink.getAttribute('href')) {
            return innerLink.getAttribute('href').trim();
        }
        const idAttr = card.getAttribute('data-id') || card.getAttribute('data-room-id') || card.id;
        if (idAttr) return `id:${idAttr}`;

        // 去除容易變動的相對時間與數字秒數，作為穩定房號指紋
        const raw = (card.innerText || card.textContent || '')
            .replace(/\d+\s*(?:秒|分|分鐘|小時|天|sec|min|hr)[前內]?/gi, '')
            .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80);
        return `txt:${raw}`;
    }

    function scanRooms() {
        const rawCandidates = Array.from(document.querySelectorAll('a, button, [role="button"], input[type="button"], input[type="submit"]'))
            .filter(isActionControl);

        const seenCards = new Set();
        const results = [];

        rawCandidates.forEach((actionEl) => {
            const card = findEnclosingCard(actionEl, rawCandidates);
            if (!card || seenCards.has(card)) return;
            seenCards.add(card);

            const key = extractRoomKey(card, actionEl);
            const actionText = (actionEl.textContent || actionEl.value || '').replace(/\s+/g, ' ').trim() || '進入';
            const cardText = (card.innerText || card.textContent || '').replace(/\s+/g, ' ').trim();
            const disabled = isControlDisabled(actionEl);
            const locked = hasPasswordLock(card);
            const genderInfo = detectGender(card);

            const hitBlockedStatus = cfg.blockedStatusKeywords.some((kw) => kw && cardText.toLowerCase().includes(kw.toLowerCase()));
            const isBaseline = cfg.onlyNewRooms && state.baselineKeys.includes(key);
            const inCooldown = state.lastClickedKey === key && (Date.now() - state.lastClickedTs < 15000);

            let eligible = true;
            let skipReason = '';

            if (genderInfo.gender !== 'female') {
                eligible = false;
                skipReason = genderInfo.gender === 'male' ? '男性房' : '非女性/未識別';
            } else if (disabled) {
                eligible = false;
                skipReason = '按鈕停用';
            } else if (hitBlockedStatus) {
                eligible = false;
                skipReason = '滿員/進行中';
            } else if (cfg.skipPasswordRooms && locked) {
                eligible = false;
                skipReason = '密碼房';
            } else if (isBaseline) {
                eligible = false;
                skipReason = '啟動前既有房';
            } else if (inCooldown) {
                eligible = false;
                skipReason = '剛點擊冷卻中';
            }

            results.push({
                key,
                card,
                actionEl,
                actionText,
                snippet: cardText.slice(0, 48),
                gender: genderInfo.gender,
                genderReason: genderInfo.reason,
                eligible,
                skipReason
            });
        });

        return results;
    }

    function executeEnterRoom(room) {
        if (!room || !room.actionEl) return;

        state.lastClickedKey = room.key;
        state.lastClickedTs = Date.now();
        state.lastEnterMsg = `✅ 已於 ${new Date().toLocaleTimeString()} 搶進：${room.snippet}`;
        saveState();

        if (cfg.autoPauseOnEnter) {
            cfg.monitoring = false;
            saveCfg();
            stopCountdown();
        }

        room.card.classList.add('a100-card-highlight');
        playSuccessChime();
        showToast(`🎯 偵測到女性房間，立刻點擊「${room.actionText}」！`, 3500);
        updatePanelUI();

        try {
            room.actionEl.focus();
            room.actionEl.click();
        } catch {}

        // 若點擊的是 <a> 連結且 350ms 後尚未跳轉，直接導向該網址確保進房
        if (room.actionEl.tagName === 'A' && room.actionEl.href && !room.actionEl.href.startsWith('javascript:')) {
            const targetHref = room.actionEl.href;
            const beforeHref = location.href;
            setTimeout(() => {
                if (location.href === beforeHref) {
                    location.href = targetHref;
                }
            }, 350);
        }
    }

    function checkAndAutoJoin() {
        if (!cfg.monitoring || !isListPage() || learningMode) return false;
        const rooms = scanRooms();
        updateCountsSummary(rooms);

        const target = rooms.find((r) => r.eligible);
        if (target) {
            executeEnterRoom(target);
            return true;
        }
        return false;
    }

    // ==================== 4. 自動刷新控制 ====================
    function trySoftRefresh() {
        if (!cfg.preferSoftRefresh) return false;
        const btns = document.querySelectorAll('button, a, [role="button"]');
        for (const btn of btns) {
            if (btn.closest('#a100-panel, #a100-learn-banner')) continue;
            if (!isElementVisible(btn) || isControlDisabled(btn)) continue;
            const txt = (btn.textContent || btn.getAttribute('aria-label') || btn.getAttribute('title') || '').trim();
            const cls = String(btn.className || '');
            if (
                /^(?:重新整理|刷新|更新|更新列表|Reload|Refresh|更新する|再読み込み)$/i.test(txt) ||
                /\b(?:refresh|reload|btn-refresh)\b/i.test(cls)
            ) {
                btn.click();
                return true;
            }
        }
        return false;
    }

    function stopCountdown() {
        if (countdownTimer) {
            clearInterval(countdownTimer);
            countdownTimer = null;
        }
    }

    function startCountdown() {
        stopCountdown();
        if (!cfg.monitoring || !isListPage() || cfg.refreshSec <= 0) {
            updateStatusText();
            return;
        }
        countdownLeft = cfg.refreshSec;
        updateStatusText();

        countdownTimer = setInterval(() => {
            if (!cfg.monitoring || !isListPage()) {
                stopCountdown();
                updateStatusText();
                return;
            }
            if (learningMode) return;

            countdownLeft--;
            updateStatusText();

            if (countdownLeft <= 0) {
                // 刷新前再檢查一次
                if (checkAndAutoJoin()) return;

                if (trySoftRefresh()) {
                    countdownLeft = cfg.refreshSec;
                    setTimeout(() => checkAndAutoJoin(), 500);
                } else {
                    stopCountdown();
                    location.reload();
                }
            }
        }, 1000);
    }

    // ==================== 5. 學習女性標記工具 ====================
    function buildRelativeSelector(el) {
        if (!el || el === document.body) return '';
        const tag = el.tagName.toLowerCase();

        if (tag === 'img' && el.getAttribute('src')) {
            const fileName = el.getAttribute('src').split('/').pop().split('?')[0];
            if (fileName && fileName.length >= 3) {
                return `img[src*="${CSS.escape(fileName)}"]`;
            }
        }
        const classes = Array.from(el.classList || []).filter((c) => c && !c.startsWith('a100-') && !/hover|active|focus/i.test(c));
        if (classes.length > 0) {
            return `${tag}.${classes.slice(0, 2).map((c) => CSS.escape(c)).join('.')}`;
        }
        const title = el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('aria-label');
        if (title) {
            return `${tag}[title="${CSS.escape(title)}"]`;
        }
        return '';
    }

    function startLearnFemaleMarker() {
        if (learningMode) return;
        learningMode = true;

        let banner = document.getElementById('a100-learn-banner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'a100-learn-banner';
            banner.innerHTML = `
                <span>🎯 請點擊頁面上任一個「女性房間」的性別圖示或「女」標籤</span>
                <button type="button" id="a100-learn-cancel" class="a100-btn">取消</button>
            `;
            document.body.appendChild(banner);
            banner.querySelector('#a100-learn-cancel').addEventListener('click', stopLearnFemaleMarker);
        }
        banner.classList.add('open');

        window.__a100LearnClick = (e) => {
            if (!learningMode) return;
            if (e.target.closest('#a100-panel, #a100-learn-banner')) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            const sel = buildRelativeSelector(e.target) || buildRelativeSelector(e.target.parentElement);
            stopLearnFemaleMarker();

            if (!sel) {
                showToast('⚠️ 該元素沒有可供辨識的 class 或圖片檔名，請點擊性別圖示本身再試一次', 3200);
                return;
            }
            cfg.customFemaleSelector = sel;
            saveCfg();
            updatePanelUI();
            showToast(`✅ 已學習女性標記：${sel}`, 3200);
            renderDiagnostics();
        };

        document.addEventListener('click', window.__a100LearnClick, true);
    }

    function stopLearnFemaleMarker() {
        learningMode = false;
        if (window.__a100LearnClick) {
            document.removeEventListener('click', window.__a100LearnClick, true);
        }
        document.getElementById('a100-learn-banner')?.classList.remove('open');
    }

    // ==================== 6. 懸浮控制面板 ====================
    function updateStatusText() {
        const box = document.getElementById('a100-status');
        if (!box) return;

        if (!isListPage()) {
            box.className = 'a100-status-box';
            box.textContent = state.lastEnterMsg || '📍 目前不在列表頁（已自動待機）';
            return;
        }

        if (cfg.monitoring) {
            box.className = 'a100-status-box active';
            const refreshHint = cfg.refreshSec > 0 ? ` · ${countdownLeft} 秒後自動刷新` : ' · 即時監聽模式';
            box.textContent = `🟢 正在監控女性新房間${refreshHint}`;
        } else {
            box.className = 'a100-status-box';
            box.textContent = state.lastEnterMsg || '⏸ 已暫停監控 · 點上方按鈕開始自動搶房';
        }
    }

    function updateCountsSummary(rooms) {
        const el = document.getElementById('a100-summary');
        if (!el) return;
        const total = rooms.length;
        const femaleAll = rooms.filter((r) => r.gender === 'female').length;
        const femaleOk = rooms.filter((r) => r.eligible).length;
        el.textContent = `本頁偵測：共 ${total} 房 · 女性 ${femaleAll} 房（可進 ${femaleOk}）`;
    }

    function renderDiagnostics() {
        const diag = document.getElementById('a100-diag');
        if (!diag) return;
        document.querySelectorAll('.a100-card-highlight').forEach((el) => el.classList.remove('a100-card-highlight'));

        const rooms = scanRooms();
        updateCountsSummary(rooms);
        diag.innerHTML = '';
        diag.classList.add('open');

        if (rooms.length === 0) {
            diag.innerHTML = `<div class="a100-diag-row">目前未偵測到房間按鈕（若按鈕文字特殊，請點「⚙️ 關鍵字」加入按鈕文字）。</div>`;
            return;
        }

        rooms.forEach((r, idx) => {
            if (r.eligible) r.card.classList.add('a100-card-highlight');
            const row = document.createElement('div');
            row.className = `a100-diag-row ${r.eligible ? 'match' : ''}`;
            const gLabel = r.gender === 'female' ? '♀女性' : (r.gender === 'male' ? '♂男性' : '❓未知');
            const status = r.eligible ? `✅ 可立刻點「${r.actionText}」` : `⏭ 略過(${r.skipReason})`;
            row.textContent = `#${idx + 1} [${gLabel}/${r.genderReason}] ${status}｜${r.snippet}`;
            diag.appendChild(row);
        });
    }

    function updatePanelUI() {
        const panel = document.getElementById('a100-panel');
        if (!panel) return;

        panel.classList.toggle('monitoring', Boolean(cfg.monitoring && isListPage()));

        const toggleBtn = panel.querySelector('#a100-btn-start');
        if (toggleBtn) {
            toggleBtn.className = `a100-btn ${cfg.monitoring ? 'stop' : 'primary'}`;
            toggleBtn.textContent = cfg.monitoring ? '⏹ 停止自動搶房監控' : '🚀 開始監控女性新房（自動搶進）';
        }

        const miniBtn = panel.querySelector('#a100-btn-mini-run');
        if (miniBtn) {
            miniBtn.className = `a100-btn ${cfg.monitoring ? 'stop' : 'primary'}`;
            miniBtn.style.padding = '2px 8px';
            miniBtn.style.fontSize = '11px';
            miniBtn.textContent = cfg.monitoring ? '🟢 監控中' : '▶ 搶房';
        }

        panel.querySelectorAll('[data-ref]').forEach((btn) => {
            btn.classList.toggle('on', Number(btn.dataset.ref) === cfg.refreshSec);
        });

        panel.querySelector('#a100-opt-onlynew')?.classList.toggle('on', cfg.onlyNewRooms);
        panel.querySelector('#a100-opt-pwd')?.classList.toggle('on', cfg.skipPasswordRooms);
        panel.querySelector('#a100-opt-sound')?.classList.toggle('on', cfg.soundAlert);
        panel.querySelector('#a100-opt-pause')?.classList.toggle('on', cfg.autoPauseOnEnter);

        const learnBtn = panel.querySelector('#a100-btn-learn');
        if (learnBtn) {
            learnBtn.classList.toggle('on', Boolean(cfg.customFemaleSelector));
            learnBtn.textContent = cfg.customFemaleSelector ? '🎯 已綁定女標(重設)' : '🎯 學習女性標記';
        }

        updateStatusText();
    }

    function toggleMonitoring() {
        unlockAudio();
        if (!isListPage()) {
            showToast('💡 請先回到房間列表頁 (/sundome/remote/list) 再啟動監控');
            return;
        }

        cfg.monitoring = !cfg.monitoring;
        saveCfg();

        if (cfg.monitoring) {
            state.lastEnterMsg = '';
            if (cfg.onlyNewRooms) {
                state.baselineKeys = scanRooms().map((r) => r.key);
            } else {
                state.baselineKeys = [];
            }
            saveState();
            updatePanelUI();
            showToast(cfg.onlyNewRooms ? '🟢 已記錄現有房間，只會秒搶「新出現」的女性房' : '🟢 開始監控：有可進女性房將立刻點「下指令」');

            if (!checkAndAutoJoin()) {
                startCountdown();
            }
        } else {
            stopCountdown();
            updatePanelUI();
            showToast('⏸ 已停止自動搶房監控');
        }
    }

    function createPanel() {
        if (!document.body || document.getElementById('a100-panel')) return;

        const panel = document.createElement('div');
        panel.id = 'a100-panel';
        if (cfg.panelCollapsed) panel.classList.add('collapsed');

        panel.innerHTML = `
            <div class="a100-head" id="a100-head">
                <span>⚡ 遠端寸止自動搶房</span>
                <div style="display:flex;align-items:center;gap:5px;">
                    <button type="button" id="a100-btn-mini-run" class="a100-btn">▶ 搶房</button>
                    <button type="button" id="a100-btn-collapse" class="a100-btn" style="padding:2px 8px;font-size:11px;">${cfg.panelCollapsed ? '展開' : '收合'}</button>
                </div>
            </div>
            <div class="a100-body">
                <button type="button" id="a100-btn-start" class="a100-btn primary">🚀 開始監控女性新房（自動搶進）</button>
                <div id="a100-status" class="a100-status-box">準備就緒</div>

                <div class="a100-section">
                    <div class="a100-sec-title">
                        <span>🔄 自動刷新間隔</span>
                        <span style="color:#9ca3af;font-weight:600;">防錯過新房</span>
                    </div>
                    <div class="a100-grid-5">
                        <button type="button" class="a100-btn" data-ref="2">2秒</button>
                        <button type="button" class="a100-btn" data-ref="4">4秒</button>
                        <button type="button" class="a100-btn" data-ref="6">6秒</button>
                        <button type="button" class="a100-btn" data-ref="10">10秒</button>
                        <button type="button" class="a100-btn" data-ref="0">僅監聽</button>
                    </div>
                </div>

                <div class="a100-section">
                    <div class="a100-grid-2">
                        <button type="button" id="a100-opt-onlynew" class="a100-btn" title="開啟後會略過按開始前已存在的舊房間，只搶新出現的">🆕 只搶新出現房</button>
                        <button type="button" id="a100-opt-pwd" class="a100-btn">🔓 跳過密碼房</button>
                        <button type="button" id="a100-opt-sound" class="a100-btn">🔔 進房音效</button>
                        <button type="button" id="a100-opt-pause" class="a100-btn">⏹ 進房後暫停</button>
                    </div>
                </div>

                <div class="a100-section">
                    <div class="a100-sec-title">
                        <span>🛠️ 精準調校（抓不到時用）</span>
                    </div>
                    <div class="a100-grid-2">
                        <button type="button" id="a100-btn-test" class="a100-btn">🧪 測試掃描</button>
                        <button type="button" id="a100-btn-learn" class="a100-btn">🎯 學習女性標記</button>
                    </div>
                    <button type="button" id="a100-btn-kw" class="a100-btn">⚙️ 設定「下指令」按鈕關鍵字</button>
                    <div id="a100-diag" class="a100-diag-box"></div>
                </div>

                <div id="a100-summary" style="font-size:11px;color:#9ca3af;text-align:center;">正在讀取頁面房間...</div>
            </div>
        `;
        document.body.appendChild(panel);

        // 可拖曳移動面板
        const head = panel.querySelector('#a100-head');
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

        panel.querySelector('#a100-btn-start').addEventListener('click', toggleMonitoring);
        panel.querySelector('#a100-btn-mini-run').addEventListener('click', toggleMonitoring);

        panel.querySelector('#a100-btn-collapse').addEventListener('click', () => {
            cfg.panelCollapsed = !cfg.panelCollapsed;
            saveCfg();
            panel.classList.toggle('collapsed', cfg.panelCollapsed);
            panel.querySelector('#a100-btn-collapse').textContent = cfg.panelCollapsed ? '展開' : '收合';
        });

        panel.querySelectorAll('[data-ref]').forEach((btn) => {
            btn.addEventListener('click', () => {
                cfg.refreshSec = Number(btn.dataset.ref) || 0;
                saveCfg();
                updatePanelUI();
                if (cfg.monitoring) startCountdown();
                showToast(cfg.refreshSec > 0 ? `🔄 自動刷新間隔：每 ${cfg.refreshSec} 秒` : '👁️ 已切換為不重整（僅監聽即時動態）');
            });
        });

        panel.querySelector('#a100-opt-onlynew').addEventListener('click', () => {
            cfg.onlyNewRooms = !cfg.onlyNewRooms;
            saveCfg();
            if (cfg.onlyNewRooms && cfg.monitoring) {
                state.baselineKeys = scanRooms().map((r) => r.key);
                saveState();
            }
            updatePanelUI();
            showToast(cfg.onlyNewRooms ? '🆕 已開啟：只搶啟動後「新出現」的房間' : '⚡ 已關閉：現有可進女性房也會立刻搶');
        });

        panel.querySelector('#a100-opt-pwd').addEventListener('click', () => {
            cfg.skipPasswordRooms = !cfg.skipPasswordRooms;
            saveCfg();
            updatePanelUI();
        });

        panel.querySelector('#a100-opt-sound').addEventListener('click', () => {
            cfg.soundAlert = !cfg.soundAlert;
            saveCfg();
            updatePanelUI();
            if (cfg.soundAlert) {
                unlockAudio();
                playSuccessChime();
            }
        });

        panel.querySelector('#a100-opt-pause').addEventListener('click', () => {
            cfg.autoPauseOnEnter = !cfg.autoPauseOnEnter;
            saveCfg();
            updatePanelUI();
        });

        panel.querySelector('#a100-btn-test').addEventListener('click', () => {
            renderDiagnostics();
            showToast('🧪 已於下方顯示目前頁面偵測結果（綠框為符合搶進條件）');
        });

        panel.querySelector('#a100-btn-learn').addEventListener('click', () => {
            if (cfg.customFemaleSelector) {
                if (confirm(`目前綁定的女性標記選擇器：\n${cfg.customFemaleSelector}\n\n要清除並重新學習嗎？`)) {
                    cfg.customFemaleSelector = '';
                    saveCfg();
                    updatePanelUI();
                    startLearnFemaleMarker();
                }
            } else {
                startLearnFemaleMarker();
            }
        });

        panel.querySelector('#a100-btn-kw').addEventListener('click', () => {
            const cur = cfg.actionKeywords.join(', ');
            const input = prompt('輸入要自動點擊的按鈕關鍵字（以逗號分隔）：', cur);
            if (input === null) return;
            const list = input.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
            if (list.length > 0) {
                cfg.actionKeywords = list;
                saveCfg();
                showToast(`✅ 已更新 ${list.length} 個按鈕關鍵字`);
                renderDiagnostics();
            }
        });

        updatePanelUI();
    }

    // ==================== 7. 啟動與監聽 ====================
    injectStyles();

    function boot() {
        createPanel();
        const initialRooms = scanRooms();
        updateCountsSummary(initialRooms);

        // 若正處於列表頁且重整前是監控中狀態，立刻檢查並接續倒數
        if (isListPage() && cfg.monitoring) {
            if (!checkAndAutoJoin()) {
                startCountdown();
            }
        }

        // 監聽頁面動態載入的新房間（毫秒級反應）
        const obs = new MutationObserver((mutations) => {
            if (!isListPage() || learningMode) return;
            const relevant = mutations.some((m) => {
                const el = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
                return el && !el.closest('#a100-panel, #a100-learn-banner, #a100-toast');
            });
            if (!relevant) return;

            clearTimeout(scanTimer);
            scanTimer = setTimeout(() => {
                if (cfg.monitoring) {
                    checkAndAutoJoin();
                } else {
                    updateCountsSummary(scanRooms());
                }
            }, 120);
        });
        obs.observe(document.body, { childList: true, subtree: true });

        // 監聽 SPA 網址切換
        let lastHref = location.href;
        setInterval(() => {
            if (location.href !== lastHref) {
                lastHref = location.href;
                if (!isListPage()) {
                    stopCountdown();
                } else if (cfg.monitoring) {
                    if (!checkAndAutoJoin()) startCountdown();
                }
                updatePanelUI();
            }
        }, 600);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
