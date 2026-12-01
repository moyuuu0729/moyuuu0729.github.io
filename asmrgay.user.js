// ==UserScript==
// @name         Asmrgay 自訂強化播放器 (進退5秒 + 大標題列表 + 子資料夾斷點續掃 + 自動分類與管理後台)
// @namespace    https://www.asmrgay.com/
// @version      2.6.0
// @description  為 asmrgay.com 打造手機與電腦皆適用的自訂音訊播放器，支援列表抽屜雙分頁、標題自動偵測五大分類、小分類管理後台（改名/合併/搬移/置頂/多選刪除/回收桶/備份）、子資料夾斷點續掃與搜尋相關度連播。
// @match        https://www.asmrgay.com/*
// @match        https://asmrgay.com/*
// @run-at       document-start
// @grant        none
// @updateURL    https://moyuuu0729.github.io/asmrgay.user.js
// @downloadURL  https://moyuuu0729.github.io/asmrgay.user.js
// ==/UserScript==

(function () {
    'use strict';

    const STORAGE_KEY = 'asmrgay_custom_player_cfg_v2';
    const DEEP_LIST_STORAGE_KEY = 'asmrgay_deep_playlist_v1';
    const SCAN_STATE_STORAGE_KEY = 'asmrgay_scan_checkpoint_v1';
    const CAT_CUSTOM_STORAGE_KEY = 'asmrgay_cat_custom_v1';

    const DEFAULT_CFG = {
        minimized: false,
        hideOriginal: false,
        loopMode: 'list', // 'list' | 'single' | 'none'
        playbackRate: 1.0,
        customListSelector: '',
        listMode: 'page', // 'page' | 'deep'
        drawerTopTab: 'player' // 'player' | 'library'
    };

    const DEFAULT_CAT_CUSTOM = {
        deleted: [],     // [{ key, term, displayLabel, groupId, deletedAt, isCustom?, customData? }]
        moves: {},       // { [termLower]: targetGroupId }
        renames: {},     // { [sourceTermLower]: targetDisplayLabel }
        pinned: [],      // ['groupId::displayLabelLower']
        customItems: []  // [{ id, groupId, label, keywords: string[] }]
    };

    const AUDIO_EXT_RE = /\.(mp3|wav|flac|m4a|ogg|aac|opus|webm)(\?.*)?$/i;
    const SKIP_EXT_RE = /\.(jpg|jpeg|png|gif|webp|bmp|svg|ico|txt|lrc|vtt|srt|pdf|zip|rar|7z|tar|gz|css|js|json|xml|mp4|mkv|avi|mov)(\?.*)?$/i;

    const SCAN_MAX_DEPTH = 6;
    const SCAN_BATCH_FOLDERS = 300;

    let cfg = loadConfig();
    let catCustom = loadCatCustom();
    let catCustomRevision = 0;
    let currentMedia = null;

    let pagePlaylist = [];
    let deepPlaylist = [];
    let deepIdSet = new Set();

    let scanState = null;

    let listMode = cfg.listMode === 'deep' ? 'deep' : 'page';
    let drawerTopTab = cfg.drawerTopTab === 'library' ? 'library' : 'player';
    let playingSource = 'page';
    let currentTrackId = '';
    let searchPlayQueue = null;

    // 標題自動分類狀態
    let selectedCatGroup = '';
    let selectedCatSub = '';
    let autoCatCache = { key: '', groups: [] };

    // 管理後台狀態
    let mgrTab = 'list'; // 'list' | 'add' | 'trash' | 'backup'
    let mgrGroupFilter = '';
    let mgrSearchKw = '';
    let mgrSelectedKeys = new Set(); // Set of `${groupId}::${mergeKey}`

    let isSeeking = false;
    let isPickingMode = false;
    let isScanning = false;
    let scanAbortCtrl = null;
    let lastSaveTs = 0;
    let sleepTimerId = null;
    let sleepEndTime = 0;
    let lastUrl = location.href;
    let ui = {};

    function loadConfig() {
        try {
            return Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'));
        } catch {
            return Object.assign({}, DEFAULT_CFG);
        }
    }

    function saveConfig() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
        } catch {}
    }

    function normalizeCatCustom(raw) {
        const obj = raw && typeof raw === 'object' ? raw : {};
        return {
            deleted: Array.isArray(obj.deleted) ? obj.deleted.filter(d => d && d.key) : [],
            moves: obj.moves && typeof obj.moves === 'object' && !Array.isArray(obj.moves) ? Object.assign({}, obj.moves) : {},
            renames: obj.renames && typeof obj.renames === 'object' && !Array.isArray(obj.renames) ? Object.assign({}, obj.renames) : {},
            pinned: Array.isArray(obj.pinned) ? obj.pinned.filter(p => typeof p === 'string') : [],
            customItems: Array.isArray(obj.customItems)
                ? obj.customItems.filter(c => c && c.id && c.groupId && c.label).map(c => ({
                    id: String(c.id),
                    groupId: String(c.groupId),
                    label: String(c.label),
                    keywords: Array.isArray(c.keywords) && c.keywords.length ? c.keywords.map(String) : [String(c.label)]
                }))
                : []
        };
    }

    function loadCatCustom() {
        try {
            return normalizeCatCustom(JSON.parse(localStorage.getItem(CAT_CUSTOM_STORAGE_KEY) || 'null'));
        } catch {
            return normalizeCatCustom(null);
        }
    }

    function saveCatCustom() {
        catCustomRevision++;
        try {
            localStorage.setItem(CAT_CUSTOM_STORAGE_KEY, JSON.stringify(catCustom));
        } catch {
            showToast('⚠️ 分類設定儲存失敗（瀏覽器空間不足）');
        }
    }

    function makeTrackId(item, fallbackIdx = 0) {
        if (item.type === 'alist' && item.path) return `alist:${item.path}`;
        if (item.type === 'url' && item.url) return `url:${item.url}`;
        const href = item.el && item.el.href ? item.el.href : '';
        return `page:${item.type || 'click'}:${href || item.title || fallbackIdx}:${fallbackIdx}`;
    }

    function loadDeepStorage() {
        try {
            const rawList = JSON.parse(localStorage.getItem(DEEP_LIST_STORAGE_KEY) || 'null');
            if (rawList && Array.isArray(rawList.items)) {
                deepPlaylist = rawList.items
                    .filter(it => it && it.title && (it.path || it.url))
                    .map((it, idx) => ({
                        id: it.id || makeTrackId(it, idx),
                        title: it.title,
                        folder: it.folder || '',
                        path: it.path || '',
                        sign: it.sign || '',
                        url: it.url || '',
                        type: it.type || (it.path ? 'alist' : 'url')
                    }));
                deepIdSet = new Set(deepPlaylist.map(it => it.id));
            }
        } catch {
            deepPlaylist = [];
            deepIdSet = new Set();
        }

        try {
            const rawState = JSON.parse(localStorage.getItem(SCAN_STATE_STORAGE_KEY) || 'null');
            if (rawState && typeof rawState === 'object' && rawState.rootPath) {
                scanState = {
                    rootPath: rawState.rootPath,
                    engine: rawState.engine || 'pending',
                    queue: Array.isArray(rawState.queue) ? rawState.queue : [],
                    visited: Array.isArray(rawState.visited) ? rawState.visited : [],
                    scannedFolders: Number(rawState.scannedFolders) || 0,
                    completed: Boolean(rawState.completed),
                    updatedAt: Number(rawState.updatedAt) || Date.now()
                };
            }
        } catch {
            scanState = null;
        }
    }

    function saveDeepStorage(force = false) {
        const now = Date.now();
        if (!force && now - lastSaveTs < 700) return;
        lastSaveTs = now;

        try {
            const compactItems = deepPlaylist.map(it => ({
                id: it.id,
                title: it.title,
                folder: it.folder || '',
                path: it.path || '',
                sign: it.sign || '',
                url: it.url || '',
                type: it.type
            }));
            localStorage.setItem(DEEP_LIST_STORAGE_KEY, JSON.stringify({
                rootPath: scanState ? scanState.rootPath : '',
                updatedAt: now,
                items: compactItems
            }));
        } catch {
            if (force) showToast('⚠️ 子資料夾列表過大，瀏覽器儲存空間不足');
        }

        try {
            if (scanState) {
                scanState.updatedAt = now;
                localStorage.setItem(SCAN_STATE_STORAGE_KEY, JSON.stringify(scanState));
            } else {
                localStorage.removeItem(SCAN_STATE_STORAGE_KEY);
            }
        } catch {}
    }

    function hasPendingCheckpoint() {
        return Boolean(scanState && !scanState.completed && Array.isArray(scanState.queue) && scanState.queue.length > 0);
    }

    function getListBySource(source) {
        return source === 'deep' ? deepPlaylist : pagePlaylist;
    }

    function getActiveList() {
        return getListBySource(listMode);
    }

    function findTrackById(id, preferredSource) {
        if (!id) return null;
        const first = getListBySource(preferredSource || playingSource);
        let found = first.find(it => it.id === id);
        if (found) return { track: found, source: preferredSource || playingSource };
        const otherSource = (preferredSource || playingSource) === 'deep' ? 'page' : 'deep';
        found = getListBySource(otherSource).find(it => it.id === id);
        return found ? { track: found, source: otherSource } : null;
    }

    function getCurrentTrack() {
        const res = findTrackById(currentTrackId, playingSource);
        return res ? res.track : null;
    }

    loadDeepStorage();

    const flushOnLeave = () => {
        if (isScanning || deepPlaylist.length > 0 || scanState) {
            saveDeepStorage(true);
        }
    };
    window.addEventListener('beforeunload', flushOnLeave);
    window.addEventListener('pagehide', flushOnLeave);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushOnLeave();
    });

    // ==========================================
    // 1. 音訊引擎
    // ==========================================
    const OrigAudio = window.Audio;
    const origPlay = HTMLMediaElement.prototype.play;

    const customAudio = new OrigAudio();
    customAudio.preload = 'metadata';

    HTMLMediaElement.prototype.play = function (...args) {
        if (this !== customAudio && (this.tagName === 'AUDIO' || this.tagName === 'VIDEO')) {
            if (!customAudio.paused) customAudio.pause();
            bindMedia(this);
        }
        return origPlay.apply(this, args);
    };

    if (typeof OrigAudio === 'function') {
        window.Audio = function (...args) {
            const instance = new OrigAudio(...args);
            bindMedia(instance);
            return instance;
        };
        window.Audio.prototype = OrigAudio.prototype;
    }

    function bindMedia(media) {
        if (!media || media === currentMedia) return;

        if (currentMedia) {
            unbindMediaEvents(currentMedia);
        }

        currentMedia = media;
        currentMedia.playbackRate = cfg.playbackRate || 1.0;

        currentMedia.addEventListener('timeupdate', onMediaUpdate);
        currentMedia.addEventListener('loadedmetadata', onMediaUpdate);
        currentMedia.addEventListener('durationchange', onMediaUpdate);
        currentMedia.addEventListener('play', onMediaPlayState);
        currentMedia.addEventListener('pause', onMediaPlayState);
        currentMedia.addEventListener('ended', onMediaEnded);
        currentMedia.addEventListener('volumechange', onVolumeUpdate);

        onMediaUpdate();
        onMediaPlayState();
        onVolumeUpdate();
        syncCurrentTrackHighlight();
        applyHideOriginal();
    }

    function unbindMediaEvents(media) {
        media.removeEventListener('timeupdate', onMediaUpdate);
        media.removeEventListener('loadedmetadata', onMediaUpdate);
        media.removeEventListener('durationchange', onMediaUpdate);
        media.removeEventListener('play', onMediaPlayState);
        media.removeEventListener('pause', onMediaPlayState);
        media.removeEventListener('ended', onMediaEnded);
        media.removeEventListener('volumechange', onVolumeUpdate);
    }

    function findExistingMedia() {
        if (currentMedia === customAudio && !customAudio.paused) return;
        const medias = Array.from(document.querySelectorAll('audio, video'));
        if (!medias.length) return;
        const playing = medias.find(m => !m.paused && m.currentTime > 0);
        const withSrc = medias.find(m => m.currentSrc || m.src);
        const target = playing || withSrc || medias[0];
        if (target && target !== currentMedia) {
            bindMedia(target);
        }
    }

    function updateMediaSession() {
        if (!('mediaSession' in navigator)) return;
        const item = getCurrentTrack();
        const title = item ? item.title : getFallbackTitle();
        const artist = (item && item.folder) ? item.folder : 'ASMRgay 自訂播放器';
        try {
            navigator.mediaSession.metadata = new MediaMetadata({
                title,
                artist,
                album: searchPlayQueue ? `篩選連播：${searchPlayQueue.keyword}` : 'ASMR 播放清單'
            });
            navigator.mediaSession.setActionHandler('play', () => togglePlay());
            navigator.mediaSession.setActionHandler('pause', () => togglePlay());
            navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-5));
            navigator.mediaSession.setActionHandler('seekforward', () => seekBy(5));
            navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
            navigator.mediaSession.setActionHandler('nexttrack', () => playNext());
        } catch {}
    }

    // ==========================================
    // 2. 搜尋相關度排序 & 標題自動分類引擎（含後台自訂規則）
    // ==========================================
    const GRAMMAR_STOP_RE = /^(?:的|了|是|在|我|你|他|她|它|和|與|与|之|也|都|就|很|會|会|被|把|讓|让|給|给|到|從|从|對|对|為|为|一個|一个|這個|这个|那個|那个|什麼|什么|怎麼|怎么|自己|我們|我们|你們|你们|他們|他们|mp3|wav|flac|m4a|ogg|aac|opus|webm|asmr|audio|track|part|vol|cd|disc|ver|full|fix|new|cv|up|by|聲優|声优|作者|出品|漢化|汉化|翻譯|翻译|字幕|無損|无损|完整版|合集|音声|音頻|音频|rj\d+|bj\d+|vj\d+|\d+)$/i;

    const CATEGORY_RULES = [
        {
            id: 'place',
            label: '📍 地點',
            matchRe: /(?:浴室|洗澡|淋浴|泡澡|澡堂|校园|校園|教室|学校|學校|图书馆|圖書館|保健室|宿舍|合租|寝室|寢室|办公室|辦公室|公司|职场|職場|会议室|會議室|医院|醫院|诊所|診所|病房|旅馆|旅館|酒店|宾馆|賓館|电车|電車|地铁|地鐵|公交|公车|公車|车上|車上|卧室|臥室|床上|被窝|被窩|房间|房間|温泉|溫泉|野外|户外|戶外|森林|公园|公園|电影院|電影院|KTV|包厢|包廂|厕所|廁所|洗手间|洗手間|更衣室|健身房|酒吧|咖啡厅|咖啡廳|网吧|網吧|厨房|廚房|客厅|客廳|阳台|陽台|天台|楼道|樓道|电梯|電梯)$|[\u4e00-\u9fa5]{1,3}(?:室|房|店|馆|館|院|场|場|站|园|園|堂|厅|廳|车|車)$/i
        },
        {
            id: 'action',
            label: '💋 行為',
            matchRe: /(?:舔耳|吃耳|掏耳|采耳|採耳|洗耳|耳语|耳語|耳边|耳邊|悄悄话|悄悄話|哄睡|助眠|催眠|睡前|晚安|早安|亲吻|親吻|接吻|舌吻|口腔音|口水音|喘息|娇喘|嬌喘|低喘|按摩|推油|精油|情话|情話|告白|撒娇|撒嬌|安慰|治愈|治癒|吃醋|宠溺|寵溺|调教|調教|强制|強制|捆绑|捆綁|惩罚|懲罰|监禁|監禁|支配|心跳|呼吸|挠痒|撓癢|足交|手交|口交|深喉|后入|後入|骑乘|騎乘|自慰|高潮|潮吹|射精|内射|內射|舔|咬|蹭|揉|摸|抱|吻|喘|叫床|诱惑|誘惑|挑逗|服侍|伺候|榨精|寸止|控射|耳骚|耳騷)/i
        },
        {
            id: 'relation',
            label: '💞 關係',
            matchRe: /(?:男友|女友|恋人|戀人|情侣|情侶|老公|老婆|夫妻|未婚夫|未婚妻|学长|學長|学弟|學弟|学姐|學姐|学妹|學妹|前辈|前輩|后辈|後輩|师生|師生|老师|老師|教授|学生|學生|同学|同學|兄弟|哥哥|弟弟|姐弟|姐姐|妹妹|兄妹|父子|母子|叔侄|上司|下属|下屬|总裁|總裁|霸总|霸總|老板|老闆|秘书|秘書|同事|医生|醫生|护士|護士|病人|患者|主人|仆人|僕人|执事|執事|女仆|女僕|管家|室友|邻居|鄰居|竹马|竹馬|青梅|发小|發小|前任|前男友|前女友|陌生人|痴汉|癡漢|网友|網友|炮友|金主|奴隶|奴隸|宠物|寵物|师兄|師兄|师弟|師弟|师父|師父|徒弟|继兄|繼兄|继弟|繼弟|义兄|義兄|暗恋|暗戀|人夫|人妻)/i
        },
        {
            id: 'persona',
            label: '🎭 人設/屬性',
            matchRe: /(?:病娇|病嬌|偏执|偏執|独占|獨佔|傲娇|傲嬌|腹黑|温柔|溫柔|甜宠|甜寵|忠犬|小奶狗|小狼狗|年下|年上|大叔|正太|体育生|體育生|肌肉|壮熊|壯熊|黑皮|白袜|白襪|西装|西裝|制服|吸血鬼|恶魔|惡魔|魅魔|兽耳|獸耳|猫耳|貓耳|狐狸|狼人|天使|精灵|精靈|触手|觸手|强势|強勢|反差|直男|伪娘|偽娘|抖S|抖M|攻|受|总攻|總攻|弱受|强攻|強攻|骚货|騷貨|浪荡|浪蕩|纯情|純情|害羞|笨蛋|高冷|禁欲|禁慾|斯文败类|斯文敗類|渣男|绿茶|綠茶|黑化|失忆|失憶|发情|發情|醉酒|喝醉|醉|生病|发烧|發燒)/i
        },
        {
            id: 'style',
            label: '🎧 類型/語種',
            matchRe: /(?:剧情|劇情|剧本|劇本|角色扮演|\bRP\b|双人|雙人|多人|双声道|雙聲道|环绕|環繞|3D|立体声|立體聲|人头麦|人頭麥|特典|番外|彩蛋|福利|中文|国语|國語|普通话|普通話|粤语|粵語|台语|台語|台湾|台灣|日文|日语|日語|韩语|韓語|英文|英语|英語|雨声|雨聲|白噪音|无人声|無人聲|纯享|純享|实录|實錄|直播|录播|錄播|古风|古風|现代|現代|民国|民國|末世|科幻|校园风|校園風|甜文|虐恋|虐戀|搞笑|日常)/i
        }
    ];

    function segmentTitleWords(text) {
        const words = [];
        if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
            const seg = new Intl.Segmenter('zh', { granularity: 'word' });
            for (const part of seg.segment(text)) {
                if (part.isWordLike) words.push(part.segment.trim());
            }
        } else {
            text.split(/[\s_\-—–·•/｜|、,，!！?？【】\[\]「」『』（）()]+/).forEach((w) => {
                if (w.trim()) words.push(w.trim());
            });
        }
        return words;
    }

    function buildAutoCategorizedIndex(list) {
        const cacheKey = `${listMode}:${catCustomRevision}:${list.length}:${list[0]?.id || ''}:${list[list.length - 1]?.id || ''}`;
        if (autoCatCache.key === cacheKey) return autoCatCache.groups;

        const folderExclude = new Set();
        for (const item of list) {
            if (item.folder && item.folder !== '目前資料夾') {
                item.folder.split('/').forEach((seg) => {
                    const s = seg.trim().toLowerCase();
                    if (s.length >= 2) folderExclude.add(s);
                });
            }
        }

        const deletedSet = new Set(catCustom.deleted.map(d => d.key.toLowerCase()));
        const pinnedSet = new Set(catCustom.pinned.map(p => p.toLowerCase()));

        const bucketMap = new Map();
        const buckets = CATEGORY_RULES.map((rule) => {
            const b = {
                id: rule.id,
                label: rule.label,
                matchRe: rule.matchRe,
                trackSet: new Set(),
                subMap: new Map() // mergeKeyLower -> { term, mergeKey, set: Set, sourceTerms: Set, customIds: Set, isPinned }
            };
            bucketMap.set(rule.id, b);
            return b;
        });

        const cleanWord = (raw) => {
            const w = (raw || '').replace(/^[\s\-_—–·•|｜/\\.,!?！？:：]+|[\s\-_—–·•|｜/\\.,!?！？:：]+$/g, '').trim();
            if (!w || w.length < 2 || w.length > 8) return '';
            const lower = w.toLowerCase();
            if (/^\d+$/.test(w) || GRAMMAR_STOP_RE.test(w) || /^(?:cv|by|up主)[:：\s]/i.test(w)) return '';
            if (folderExclude.has(lower)) return '';
            return w;
        };

        const addToBucket = (bucket, rawTerm, trackIdx, customId = '') => {
            const rawLower = rawTerm.toLowerCase();
            if (!customId && deletedSet.has(rawLower)) return;

            const displayLabel = catCustom.renames[rawLower] || rawTerm;
            const mergeKey = displayLabel.toLowerCase();
            if (!customId && deletedSet.has(mergeKey)) return;

            if (typeof trackIdx === 'number') {
                bucket.trackSet.add(trackIdx);
            }

            if (!bucket.subMap.has(mergeKey)) {
                bucket.subMap.set(mergeKey, {
                    term: displayLabel,
                    mergeKey,
                    set: new Set(),
                    sourceTerms: new Set(),
                    customIds: new Set(),
                    isPinned: pinnedSet.has(`${bucket.id}::${mergeKey}`)
                });
            }
            const entry = bucket.subMap.get(mergeKey);
            if (typeof trackIdx === 'number') entry.set.add(trackIdx);
            entry.sourceTerms.add(rawTerm);
            if (customId) entry.customIds.add(customId);
        };

        const assignCandidateToBuckets = (word, defaultRuleIds, trackIdx) => {
            const wLower = word.toLowerCase();
            if (deletedSet.has(wLower)) return;

            const movedGroup = catCustom.moves[wLower];
            if (movedGroup && bucketMap.has(movedGroup)) {
                addToBucket(bucketMap.get(movedGroup), word, trackIdx);
                return;
            }
            for (const gid of defaultRuleIds) {
                const b = bucketMap.get(gid);
                if (b) addToBucket(b, word, trackIdx);
            }
        };

        // 1. 掃描全部音檔標題
        for (let i = 0; i < list.length; i++) {
            const rawTitle = (list[i].title || '')
                .replace(AUDIO_EXT_RE, '')
                .replace(/\b(?:RJ|BJ|VJ)\d+\b/gi, ' ');
            const cleanTitle = rawTitle.replace(/[【\[「『（(]\s*(?:cv|聲優|声优|作者|up主)[^】\]」』）)]*[】\]」』）)]/gi, ' ');

            const candidates = new Set();

            const bracketRe = /[【\[「『（(]([^】\]」』）)]{2,12})[】\]」』）)]/g;
            let m;
            while ((m = bracketRe.exec(rawTitle)) !== null) {
                if (/^(?:cv|聲優|声优|作者|up主)/i.test(m[1].trim())) continue;
                m[1].split(/[\s、,，/｜|・]+/).forEach((part) => {
                    const w = cleanWord(part);
                    if (w) candidates.add(w);
                });
            }

            for (const tok of segmentTitleWords(cleanTitle)) {
                const w = cleanWord(tok);
                if (w) candidates.add(w);
            }

            for (const word of candidates) {
                const matchedRuleIds = [];
                for (const bucket of buckets) {
                    if (bucket.matchRe.test(word)) {
                        matchedRuleIds.push(bucket.id);
                    }
                }
                if (matchedRuleIds.length > 0 || catCustom.moves[word.toLowerCase()]) {
                    assignCandidateToBuckets(word, matchedRuleIds, i);
                }
            }

            for (const bucket of buckets) {
                const globalRe = new RegExp(bucket.matchRe.source, 'gi');
                let hit;
                while ((hit = globalRe.exec(cleanTitle)) !== null) {
                    const w = cleanWord(hit[0]);
                    if (w) assignCandidateToBuckets(w, [bucket.id], i);
                }
            }
        }

        // 2. 加入手動新增的自訂小分類
        for (const cItem of catCustom.customItems) {
            const targetGroup = catCustom.moves[cItem.label.toLowerCase()] || cItem.groupId;
            const bucket = bucketMap.get(targetGroup);
            if (!bucket) continue;

            const kws = (cItem.keywords && cItem.keywords.length ? cItem.keywords : [cItem.label])
                .map(k => k.trim().toLowerCase())
                .filter(Boolean);

            let matchedAny = false;
            for (let i = 0; i < list.length; i++) {
                const tLower = (list[i].title || '').toLowerCase();
                if (kws.some(k => tLower.includes(k))) {
                    addToBucket(bucket, cItem.label, i, cItem.id);
                    matchedAny = true;
                }
            }
            // 即使目前列表尚未命中，也保留自訂小分類讓使用者看得到與可管理
            if (!matchedAny) {
                addToBucket(bucket, cItem.label, null, cItem.id);
            }
        }

        const groups = buckets
            .map((b) => {
                const subs = Array.from(b.subMap.values())
                    .map((s) => ({
                        groupId: b.id,
                        groupLabel: b.label,
                        term: s.term,
                        mergeKey: s.mergeKey,
                        compositeKey: `${b.id}::${s.mergeKey}`,
                        count: s.set.size,
                        set: s.set,
                        sourceTerms: Array.from(s.sourceTerms),
                        customIds: Array.from(s.customIds),
                        isCustom: s.customIds.size > 0,
                        isPinned: s.isPinned
                    }))
                    .filter((s) => s.count >= 1 || s.isCustom)
                    .sort((a, b2) => {
                        if (a.isPinned !== b2.isPinned) return a.isPinned ? -1 : 1;
                        if (b2.count !== a.count) return b2.count - a.count;
                        return a.term.localeCompare(b2.term, 'zh-Hant');
                    });

                return {
                    id: b.id,
                    label: b.label,
                    count: b.trackSet.size,
                    trackSet: b.trackSet,
                    subs
                };
            })
            .filter((g) => g.count >= 1 || g.subs.length > 0);

        autoCatCache = { key: cacheKey, groups };
        return groups;
    }

    function filterListByCategory(list) {
        if (!selectedCatGroup) return list;
        const groups = buildAutoCategorizedIndex(list);
        const curGroup = groups.find((g) => g.id === selectedCatGroup);
        if (!curGroup) return list;

        if (selectedCatSub) {
            const subObj = curGroup.subs.find((s) => s.term === selectedCatSub);
            if (subObj) {
                return list.filter((_, idx) => subObj.set.has(idx));
            }
            const kw = selectedCatSub.toLowerCase();
            return list.filter((item) => (item.title || '').toLowerCase().includes(kw));
        }

        return list.filter((_, idx) => curGroup.trackSet.has(idx));
    }

    function renderCategorySelects() {
        if (!ui.catGroupSelect || !ui.catSubSelect) return;
        const activeList = getActiveList();
        const groups = buildAutoCategorizedIndex(activeList);

        if (selectedCatGroup && !groups.some((g) => g.id === selectedCatGroup)) {
            selectedCatGroup = '';
            selectedCatSub = '';
        }

        const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

        ui.catGroupSelect.innerHTML = `<option value="">📂 全部分類 (${activeList.length})</option>` +
            groups.map((g) => `<option value="${esc(g.id)}">${esc(g.label)} (${g.count})</option>`).join('');
        ui.catGroupSelect.value = selectedCatGroup;

        const curGroup = groups.find((g) => g.id === selectedCatGroup);
        if (!curGroup) {
            selectedCatSub = '';
            ui.catSubSelect.innerHTML = '<option value="">🏷️ 請先選大分類</option>';
            ui.catSubSelect.disabled = true;
            return;
        }

        if (selectedCatSub && !curGroup.subs.some((s) => s.term === selectedCatSub)) {
            const renamed = catCustom.renames[selectedCatSub.toLowerCase()];
            if (renamed && curGroup.subs.some((s) => s.term === renamed)) {
                selectedCatSub = renamed;
            } else {
                selectedCatSub = '';
            }
        }

        ui.catSubSelect.disabled = false;
        ui.catSubSelect.innerHTML =
            `<option value="">全部 ${esc(curGroup.label)} (${curGroup.count})</option>` +
            curGroup.subs.map((s) => {
                const pinMark = s.isPinned ? '📌 ' : '';
                return `<option value="${esc(s.term)}">${pinMark}${esc(s.term)} (${s.count})</option>`;
            }).join('');
        ui.catSubSelect.value = selectedCatSub;
    }

    // ==========================================
    // 2.5 小分類管理後台（改名 / 合併 / 搬移 / 置頂 / 多選刪除 / 回收桶 / 備份）
    // ==========================================
    function getAllFlatSubEntries() {
        const groups = buildAutoCategorizedIndex(getActiveList());
        const flat = [];
        for (const g of groups) {
            for (const s of g.subs) {
                flat.push(s);
            }
        }
        return flat;
    }

    function openCategoryManager(initialTab = 'list') {
        if (!ui.catMgrBackdrop) return;
        mgrTab = initialTab;
        if (selectedCatGroup && !mgrGroupFilter) {
            mgrGroupFilter = selectedCatGroup;
        }
        ui.catMgrBackdrop.classList.add('open');
        renderCategoryManager();
    }

    function closeCategoryManager() {
        if (!ui.catMgrBackdrop) return;
        ui.catMgrBackdrop.classList.remove('open');
        renderPlaylistUI();
    }

    function togglePinSub(subEntry) {
        const key = `${subEntry.groupId}::${subEntry.mergeKey}`;
        const idx = catCustom.pinned.findIndex(p => p.toLowerCase() === key.toLowerCase());
        if (idx >= 0) {
            catCustom.pinned.splice(idx, 1);
            showToast(`已取消置頂「${subEntry.term}」`);
        } else {
            catCustom.pinned.push(key);
            showToast(`📌 已置頂「${subEntry.term}」`);
        }
        saveCatCustom();
        renderCategoryManager();
    }

    function renameSubEntry(subEntry) {
        const nextRaw = prompt(`修改小分類名稱（輸入已存在的名稱可自動合併）：`, subEntry.term);
        if (nextRaw === null) return;
        const nextName = nextRaw.trim();
        if (!nextName || nextName === subEntry.term) return;

        // 從回收桶移除新名稱（避免改名後被舊刪除規則擋住）
        catCustom.deleted = catCustom.deleted.filter(d => d.key.toLowerCase() !== nextName.toLowerCase());

        // 更新自訂項目標籤
        if (subEntry.customIds && subEntry.customIds.length > 0) {
            for (const cid of subEntry.customIds) {
                const cObj = catCustom.customItems.find(c => c.id === cid);
                if (cObj) {
                    if (!cObj.keywords.some(k => k.toLowerCase() === cObj.label.toLowerCase())) {
                        cObj.keywords.push(cObj.label);
                    }
                    cObj.label = nextName;
                }
            }
        }

        // 更新自動偵測詞的改名對照
        const allKeys = new Set([subEntry.term, ...subEntry.sourceTerms].map(s => s.toLowerCase()));
        for (const k of allKeys) {
            catCustom.renames[k] = nextName;
        }
        // 也更新過去已經指向舊名稱的別名鏈
        for (const [k, v] of Object.entries(catCustom.renames)) {
            if (v.toLowerCase() === subEntry.mergeKey) {
                catCustom.renames[k] = nextName;
            }
        }

        // 若原本有置頂，同步遷移置頂鍵值
        const oldPinKey = `${subEntry.groupId}::${subEntry.mergeKey}`;
        const newPinKey = `${subEntry.groupId}::${nextName.toLowerCase()}`;
        const pinIdx = catCustom.pinned.findIndex(p => p.toLowerCase() === oldPinKey);
        if (pinIdx >= 0) {
            catCustom.pinned[pinIdx] = newPinKey;
        }

        if (selectedCatSub === subEntry.term) {
            selectedCatSub = nextName;
        }

        mgrSelectedKeys.delete(subEntry.compositeKey);
        saveCatCustom();
        renderCategoryManager();
        showToast(`✅ 已改名為「${nextName}」`);
    }

    function moveSubEntries(entries, targetGroupId) {
        if (!entries.length || !targetGroupId) return;
        const targetRule = CATEGORY_RULES.find(r => r.id === targetGroupId);
        if (!targetRule) return;

        for (const sub of entries) {
            if (sub.groupId === targetGroupId) continue;

            if (sub.customIds && sub.customIds.length > 0) {
                for (const cid of sub.customIds) {
                    const cObj = catCustom.customItems.find(c => c.id === cid);
                    if (cObj) cObj.groupId = targetGroupId;
                }
            }

            const allKeys = new Set([sub.term, ...sub.sourceTerms].map(s => s.toLowerCase()));
            for (const k of allKeys) {
                catCustom.moves[k] = targetGroupId;
            }

            const oldPin = `${sub.groupId}::${sub.mergeKey}`;
            const pinIdx = catCustom.pinned.findIndex(p => p.toLowerCase() === oldPin);
            if (pinIdx >= 0) {
                catCustom.pinned[pinIdx] = `${targetGroupId}::${sub.mergeKey}`;
            }
        }

        mgrSelectedKeys.clear();
        saveCatCustom();
        renderCategoryManager();
        showToast(`↪️ 已移動至「${targetRule.label}」`);
    }

    function deleteSubEntries(entries) {
        if (!entries.length) return;
        const now = Date.now();
        const existingDelKeys = new Set(catCustom.deleted.map(d => d.key.toLowerCase()));

        for (const sub of entries) {
            // 處理手動自訂項目
            if (sub.customIds && sub.customIds.length > 0) {
                for (const cid of sub.customIds) {
                    const idx = catCustom.customItems.findIndex(c => c.id === cid);
                    if (idx >= 0) {
                        const [removedCustom] = catCustom.customItems.splice(idx, 1);
                        const delKey = `custom:${removedCustom.id}`;
                        if (!existingDelKeys.has(delKey)) {
                            existingDelKeys.add(delKey);
                            catCustom.deleted.unshift({
                                key: delKey,
                                term: removedCustom.label,
                                displayLabel: removedCustom.label,
                                groupId: removedCustom.groupId,
                                deletedAt: now,
                                isCustom: true,
                                customData: removedCustom
                            });
                        }
                    }
                }
            }

            // 處理自動偵測詞（包含合併後的來源詞）
            const rawTerms = sub.sourceTerms && sub.sourceTerms.length ? sub.sourceTerms : [sub.term];
            for (const raw of rawTerms) {
                const k = raw.toLowerCase();
                if (sub.isCustom && k === sub.mergeKey && sub.sourceTerms.length === 1) continue;
                if (!existingDelKeys.has(k)) {
                    existingDelKeys.add(k);
                    catCustom.deleted.unshift({
                        key: k,
                        term: raw,
                        displayLabel: sub.term,
                        groupId: sub.groupId,
                        deletedAt: now
                    });
                }
            }

            // 清除置頂狀態
            const pinKey = `${sub.groupId}::${sub.mergeKey}`;
            catCustom.pinned = catCustom.pinned.filter(p => p.toLowerCase() !== pinKey);

            if (selectedCatSub === sub.term) {
                selectedCatSub = '';
            }
        }

        mgrSelectedKeys.clear();
        saveCatCustom();
        renderCategoryManager();
        showToast(`🗑 已刪除 ${entries.length} 個小分類（可至回收桶還原）`);
    }

    function mergeSelectedSubEntries(entries) {
        if (entries.length < 2) {
            showToast('請至少勾選 2 個小分類再合併');
            return;
        }
        const defaultName = entries[0].term;
        const targetGroupId = entries[0].groupId;
        const input = prompt(`將已勾選的 ${entries.length} 個小分類合併為同一個名稱：`, defaultName);
        if (input === null) return;
        const mergedName = input.trim();
        if (!mergedName) return;

        catCustom.deleted = catCustom.deleted.filter(d => d.key.toLowerCase() !== mergedName.toLowerCase());

        const collectedCustomKeywords = new Set();
        const customIdsToRemove = new Set();

        for (const sub of entries) {
            if (sub.customIds && sub.customIds.length > 0) {
                for (const cid of sub.customIds) {
                    const cObj = catCustom.customItems.find(c => c.id === cid);
                    if (cObj) {
                        cObj.keywords.forEach(k => collectedCustomKeywords.add(k));
                        collectedCustomKeywords.add(cObj.label);
                        customIdsToRemove.add(cid);
                    }
                }
            }

            const allTerms = new Set([sub.term, ...sub.sourceTerms]);
            for (const raw of allTerms) {
                const k = raw.toLowerCase();
                catCustom.renames[k] = mergedName;
                if (sub.groupId !== targetGroupId) {
                    catCustom.moves[k] = targetGroupId;
                }
            }
        }

        if (customIdsToRemove.size > 0) {
            catCustom.customItems = catCustom.customItems.filter(c => !customIdsToRemove.has(c.id));
            catCustom.customItems.push({
                id: `c_${Date.now().toString(36)}`,
                groupId: targetGroupId,
                label: mergedName,
                keywords: Array.from(collectedCustomKeywords)
            });
        }

        mgrSelectedKeys.clear();
        saveCatCustom();
        renderCategoryManager();
        showToast(`🔗 已合併為「${mergedName}」`);
    }

    function renderCategoryManager() {
        if (!ui.catMgrBody) return;

        const allEntries = getAllFlatSubEntries();
        const validCompositeSet = new Set(allEntries.map(e => e.compositeKey));
        for (const k of Array.from(mgrSelectedKeys)) {
            if (!validCompositeSet.has(k)) mgrSelectedKeys.delete(k);
        }

        if (ui.mgrTabListBtn) ui.mgrTabListBtn.textContent = `📋 分類列表 (${allEntries.length})`;
        if (ui.mgrTabTrashBtn) ui.mgrTabTrashBtn.textContent = `🗑️ 回收桶 (${catCustom.deleted.length})`;

        [ui.mgrTabListBtn, ui.mgrTabAddBtn, ui.mgrTabTrashBtn, ui.mgrTabBackupBtn].forEach(btn => {
            if (btn) btn.classList.toggle('active', btn.dataset.mgrTab === mgrTab);
        });

        const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

        // === 分頁 1：分類列表（單選/多選/改名/合併/搬移/置頂/刪除） ===
        if (mgrTab === 'list') {
            const kwLower = mgrSearchKw.trim().toLowerCase();
            const filtered = allEntries.filter(e => {
                if (mgrGroupFilter && e.groupId !== mgrGroupFilter) return false;
                if (kwLower && !e.term.toLowerCase().includes(kwLower) && !e.sourceTerms.some(s => s.toLowerCase().includes(kwLower))) {
                    return false;
                }
                return true;
            });

            const selectedEntries = allEntries.filter(e => mgrSelectedKeys.has(e.compositeKey));
            const allFilteredSelected = filtered.length > 0 && filtered.every(e => mgrSelectedKeys.has(e.compositeKey));

            ui.catMgrBody.innerHTML = `
                <div class="mgr-filter-bar">
                    <select class="cat-select" id="mgrGroupSelect">
                        <option value="">📂 全部大分類 (${allEntries.length})</option>
                        ${CATEGORY_RULES.map(r => `<option value="${r.id}">${r.label}</option>`).join('')}
                    </select>
                    <input type="text" class="search-input" id="mgrSearchInput" placeholder="搜尋小分類名稱..." value="${esc(mgrSearchKw)}">
                </div>

                <div class="mgr-batch-bar">
                    <button type="button" class="chip-btn" id="mgrSelectAllBtn">${allFilteredSelected ? '☑️ 取消全選' : '⬜ 全選目前'}</button>
                    <button type="button" class="chip-btn" id="mgrMergeBtn" ${selectedEntries.length < 2 ? 'disabled' : ''}>🔗 合併 (${selectedEntries.length})</button>
                    <select class="cat-select mgr-move-select" id="mgrBatchMoveSelect" ${selectedEntries.length === 0 ? 'disabled' : ''}>
                        <option value="">↪️ 批量搬移 (${selectedEntries.length})</option>
                        ${CATEGORY_RULES.map(r => `<option value="${r.id}">移至 ${r.label}</option>`).join('')}
                    </select>
                    <button type="button" class="chip-btn danger-btn" id="mgrBatchDelBtn" ${selectedEntries.length === 0 ? 'disabled' : ''}>🗑 刪除 (${selectedEntries.length})</button>
                </div>

                <div class="mgr-list" id="mgrItemList"></div>
            `;

            const groupSel = ui.catMgrBody.querySelector('#mgrGroupSelect');
            groupSel.value = mgrGroupFilter;
            groupSel.addEventListener('change', () => {
                mgrGroupFilter = groupSel.value;
                renderCategoryManager();
            });

            const searchInp = ui.catMgrBody.querySelector('#mgrSearchInput');
            searchInp.addEventListener('input', () => {
                mgrSearchKw = searchInp.value;
                renderCategoryManager();
                const newInp = ui.catMgrBody.querySelector('#mgrSearchInput');
                if (newInp) {
                    newInp.focus();
                    newInp.setSelectionRange(newInp.value.length, newInp.value.length);
                }
            });

            ui.catMgrBody.querySelector('#mgrSelectAllBtn').addEventListener('click', () => {
                if (allFilteredSelected) {
                    filtered.forEach(e => mgrSelectedKeys.delete(e.compositeKey));
                } else {
                    filtered.forEach(e => mgrSelectedKeys.add(e.compositeKey));
                }
                renderCategoryManager();
            });

            ui.catMgrBody.querySelector('#mgrMergeBtn').addEventListener('click', () => {
                mergeSelectedSubEntries(selectedEntries);
            });

            const batchMoveSel = ui.catMgrBody.querySelector('#mgrBatchMoveSelect');
            batchMoveSel.addEventListener('change', () => {
                if (batchMoveSel.value) {
                    moveSubEntries(selectedEntries, batchMoveSel.value);
                }
            });

            ui.catMgrBody.querySelector('#mgrBatchDelBtn').addEventListener('click', () => {
                deleteSubEntries(selectedEntries);
            });

            const listEl = ui.catMgrBody.querySelector('#mgrItemList');
            if (filtered.length === 0) {
                listEl.innerHTML = '<div class="empty-tip">目前沒有符合條件的小分類</div>';
                return;
            }

            const frag = document.createDocumentFragment();
            filtered.forEach((sub) => {
                const row = document.createElement('div');
                const checked = mgrSelectedKeys.has(sub.compositeKey);
                row.className = `mgr-row${checked ? ' selected' : ''}`;

                const aliasInfo = sub.sourceTerms.filter(s => s !== sub.term);
                const subTagHtml = sub.isCustom
                    ? '<span class="mgr-tag custom">自訂</span>'
                    : (aliasInfo.length > 0 ? `<span class="mgr-tag alias" title="包含原詞：${esc(aliasInfo.join(', '))}">含 ${aliasInfo.length} 詞</span>` : '');

                row.innerHTML = `
                    <input type="checkbox" class="mgr-chk" ${checked ? 'checked' : ''}>
                    <button type="button" class="mgr-icon-btn pin${sub.isPinned ? ' active' : ''}" title="${sub.isPinned ? '取消置頂' : '置頂到最上方'}">📌</button>
                    <div class="mgr-info">
                        <div class="mgr-title-line">
                            <span class="mgr-grp-badge">${esc(sub.groupLabel)}</span>
                            <span class="mgr-term">${esc(sub.term)}</span>
                            <span class="mgr-cnt">(${sub.count})</span>
                            ${subTagHtml}
                        </div>
                    </div>
                    <div class="mgr-row-actions">
                        <button type="button" class="chip-btn mgr-act-rename">✏️ 改名</button>
                        <select class="cat-select mgr-row-move" title="移動到其他大分類">
                            <option value="">↪️ 移動</option>
                            ${CATEGORY_RULES.filter(r => r.id !== sub.groupId).map(r => `<option value="${r.id}">${r.label}</option>`).join('')}
                        </select>
                        <button type="button" class="chip-btn danger-btn mgr-act-del" title="刪除此小分類">🗑</button>
                    </div>
                `;

                const chk = row.querySelector('.mgr-chk');
                chk.addEventListener('change', () => {
                    if (chk.checked) mgrSelectedKeys.add(sub.compositeKey);
                    else mgrSelectedKeys.delete(sub.compositeKey);
                    renderCategoryManager();
                });

                row.querySelector('.mgr-info').addEventListener('click', () => {
                    if (mgrSelectedKeys.has(sub.compositeKey)) mgrSelectedKeys.delete(sub.compositeKey);
                    else mgrSelectedKeys.add(sub.compositeKey);
                    renderCategoryManager();
                });

                row.querySelector('.pin').addEventListener('click', () => togglePinSub(sub));
                row.querySelector('.mgr-act-rename').addEventListener('click', () => renameSubEntry(sub));
                row.querySelector('.mgr-row-move').addEventListener('change', (e) => {
                    if (e.target.value) moveSubEntries([sub], e.target.value);
                });
                row.querySelector('.mgr-act-del').addEventListener('click', () => deleteSubEntries([sub]));

                frag.appendChild(row);
            });
            listEl.appendChild(frag);
            return;
        }

        // === 分頁 2：手動新增小分類 ===
        if (mgrTab === 'add') {
            ui.catMgrBody.innerHTML = `
                <div class="mgr-card">
                    <div class="mgr-field">
                        <label>1. 選擇所屬大分類</label>
                        <select class="cat-select" id="mgrAddGroup">
                            ${CATEGORY_RULES.map(r => `<option value="${r.id}">${r.label}</option>`).join('')}
                        </select>
                    </div>
                    <div class="mgr-field">
                        <label>2. 小分類名稱（顯示在下拉選單的名稱）</label>
                        <input type="text" class="search-input" id="mgrAddLabel" placeholder="例如：健身房、催眠指導、年下攻...">
                    </div>
                    <div class="mgr-field">
                        <label>3. 標題匹配關鍵字（選填，多個請用逗號分隔；留空則自動匹配上方名稱）</label>
                        <input type="text" class="search-input" id="mgrAddKeywords" placeholder="例如：健身房, 重訓, 教練">
                    </div>
                    <button type="button" class="chip-btn active" id="mgrAddSubmitBtn" style="padding:10px 14px;font-size:13.5px;font-weight:700;">➕ 新增小分類並立即套用</button>
                </div>

                <div class="mgr-section-title">目前已手動新增的自訂分類 (${catCustom.customItems.length})</div>
                <div class="mgr-list" id="mgrCustomList"></div>
            `;

            if (mgrGroupFilter) {
                ui.catMgrBody.querySelector('#mgrAddGroup').value = mgrGroupFilter;
            }

            ui.catMgrBody.querySelector('#mgrAddSubmitBtn').addEventListener('click', () => {
                const groupId = ui.catMgrBody.querySelector('#mgrAddGroup').value;
                const label = ui.catMgrBody.querySelector('#mgrAddLabel').value.trim();
                const kwRaw = ui.catMgrBody.querySelector('#mgrAddKeywords').value.trim();

                if (!label) {
                    showToast('請輸入小分類名稱');
                    return;
                }

                const keywords = kwRaw
                    ? kwRaw.split(/[,，/｜|]+/).map(s => s.trim()).filter(Boolean)
                    : [label];

                catCustom.deleted = catCustom.deleted.filter(d => d.key.toLowerCase() !== label.toLowerCase());
                catCustom.customItems.unshift({
                    id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                    groupId,
                    label,
                    keywords
                });

                saveCatCustom();
                showToast(`✅ 已新增小分類「${label}」`);
                mgrTab = 'list';
                mgrGroupFilter = groupId;
                renderCategoryManager();
            });

            const cList = ui.catMgrBody.querySelector('#mgrCustomList');
            if (catCustom.customItems.length === 0) {
                cList.innerHTML = '<div class="empty-tip">尚未手動新增任何自訂小分類</div>';
            } else {
                catCustom.customItems.forEach((cItem) => {
                    const rule = CATEGORY_RULES.find(r => r.id === cItem.groupId);
                    const row = document.createElement('div');
                    row.className = 'mgr-row';
                    row.innerHTML = `
                        <div class="mgr-info">
                            <div class="mgr-title-line">
                                <span class="mgr-grp-badge">${esc(rule ? rule.label : cItem.groupId)}</span>
                                <span class="mgr-term">${esc(cItem.label)}</span>
                            </div>
                            <div style="font-size:11.5px;color:#94a3b8;margin-top:2px;">匹配詞：${esc(cItem.keywords.join('、'))}</div>
                        </div>
                        <button type="button" class="chip-btn danger-btn">🗑 移除</button>
                    `;
                    row.querySelector('button').addEventListener('click', () => {
                        catCustom.customItems = catCustom.customItems.filter(x => x.id !== cItem.id);
                        saveCatCustom();
                        renderCategoryManager();
                        showToast(`已移除「${cItem.label}」`);
                    });
                    cList.appendChild(row);
                });
            }
            return;
        }

        // === 分頁 3：回收桶（還原已刪除小分類） ===
        if (mgrTab === 'trash') {
            ui.catMgrBody.innerHTML = `
                <div class="mgr-batch-bar" style="justify-content:space-between;">
                    <span style="font-size:12.5px;color:#cbd5e1;">已隱藏/刪除 ${catCustom.deleted.length} 個小分類</span>
                    <button type="button" class="chip-btn scan-btn" id="mgrRestoreAllBtn" ${catCustom.deleted.length === 0 ? 'disabled' : ''}>↩️ 全部還原</button>
                </div>
                <div class="mgr-list" id="mgrTrashList"></div>
            `;

            ui.catMgrBody.querySelector('#mgrRestoreAllBtn').addEventListener('click', () => {
                for (const d of catCustom.deleted) {
                    if (d.isCustom && d.customData) {
                        catCustom.customItems.push(d.customData);
                    }
                }
                catCustom.deleted = [];
                saveCatCustom();
                renderCategoryManager();
                showToast('↩️ 已還原所有已刪除的小分類');
            });

            const tList = ui.catMgrBody.querySelector('#mgrTrashList');
            if (catCustom.deleted.length === 0) {
                tList.innerHTML = '<div class="empty-tip">回收桶目前是空的</div>';
                return;
            }

            catCustom.deleted.forEach((delItem, idx) => {
                const rule = CATEGORY_RULES.find(r => r.id === delItem.groupId);
                const row = document.createElement('div');
                row.className = 'mgr-row';
                row.innerHTML = `
                    <div class="mgr-info">
                        <div class="mgr-title-line">
                            <span class="mgr-grp-badge">${esc(rule ? rule.label : '')}</span>
                            <span class="mgr-term">${esc(delItem.term)}</span>
                            ${delItem.isCustom ? '<span class="mgr-tag custom">自訂</span>' : ''}
                        </div>
                    </div>
                    <button type="button" class="chip-btn scan-btn">↩️ 還原</button>
                `;
                row.querySelector('button').addEventListener('click', () => {
                    const [restored] = catCustom.deleted.splice(idx, 1);
                    if (restored && restored.isCustom && restored.customData) {
                        catCustom.customItems.push(restored.customData);
                    }
                    saveCatCustom();
                    renderCategoryManager();
                    showToast(`↩️ 已還原「${delItem.term}」`);
                });
                tList.appendChild(row);
            });
            return;
        }

        // === 分頁 4：備份與匯入 ===
        if (mgrTab === 'backup') {
            const exportedJson = JSON.stringify(catCustom, null, 2);
            ui.catMgrBody.innerHTML = `
                <div class="mgr-card">
                    <div style="font-size:13px;color:#cbd5e1;line-height:1.6;">
                        可將你整理好的改名、合併、搬移、置頂、自訂與刪除紀錄匯出備份，或貼上備份碼還原。
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="chip-btn scan-btn" id="mgrCopyBackupBtn">📋 複製備份碼</button>
                        <button type="button" class="chip-btn active" id="mgrImportBackupBtn">📥 匯入並覆蓋設定</button>
                        <button type="button" class="chip-btn danger-btn" id="mgrResetAllBtn">⚠️ 重設所有分類編輯</button>
                    </div>
                    <textarea class="mgr-textarea" id="mgrBackupArea">${esc(exportedJson)}</textarea>
                </div>
            `;

            const area = ui.catMgrBody.querySelector('#mgrBackupArea');

            ui.catMgrBody.querySelector('#mgrCopyBackupBtn').addEventListener('click', async () => {
                try {
                    await navigator.clipboard.writeText(area.value);
                    showToast('📋 已複製分類設定備份碼');
                } catch {
                    area.select();
                    document.execCommand('copy');
                    showToast('📋 已複製分類設定備份碼');
                }
            });

            ui.catMgrBody.querySelector('#mgrImportBackupBtn').addEventListener('click', () => {
                try {
                    const parsed = JSON.parse(area.value);
                    catCustom = normalizeCatCustom(parsed);
                    mgrSelectedKeys.clear();
                    saveCatCustom();
                    renderCategoryManager();
                    showToast('✅ 已成功匯入分類設定');
                } catch {
                    showToast('⚠️ 備份碼格式錯誤，請確認貼上完整的 JSON 內容');
                }
            });

            ui.catMgrBody.querySelector('#mgrResetAllBtn').addEventListener('click', () => {
                if (!confirm('確定要清除所有改名、合併、搬移、自訂與刪除紀錄，恢復為預設自動分類嗎？')) return;
                catCustom = normalizeCatCustom(null);
                selectedCatGroup = '';
                selectedCatSub = '';
                mgrSelectedKeys.clear();
                saveCatCustom();
                renderCategoryManager();
                showToast('已重設所有分類編輯');
            });
        }
    }

    function scoreSearchMatch(item, rawKeyword) {
        const q = (rawKeyword || '').trim().toLowerCase();
        if (!q) return 1;

        const tokens = q.split(/\s+/).filter(Boolean);
        const titleLower = (item.title || '').toLowerCase();
        const titleStem = titleLower.replace(AUDIO_EXT_RE, '');
        const folderLower = (item.folder || '').toLowerCase();
        const combined = `${titleLower} ${folderLower}`;

        for (const tok of tokens) {
            if (!combined.includes(tok)) return 0;
        }

        let score = 10;

        if (titleStem === q || titleLower === q) {
            score += 1000;
        } else if (titleLower.startsWith(q)) {
            score += 650;
        } else {
            const fullIdx = titleLower.indexOf(q);
            if (fullIdx !== -1) {
                score += 420 - Math.min(160, fullIdx * 2);
            }
        }

        let allInTitle = true;
        for (const tok of tokens) {
            const tIdx = titleLower.indexOf(tok);
            if (tIdx !== -1) {
                score += 80 - Math.min(40, tIdx);
            } else {
                allInTitle = false;
                const fIdx = folderLower.indexOf(tok);
                if (fIdx !== -1) score += 25 - Math.min(15, Math.floor(fIdx / 4));
            }
        }
        if (allInTitle) score += 180;

        if (folderLower.includes(q)) score += 120;

        score += Math.max(0, 40 - Math.floor(titleStem.length / 4));

        return score;
    }

    function getFilteredSortedEntries(list, rawKeyword) {
        const kw = (rawKeyword || '').trim();
        if (!kw) {
            return list.map((item, idx) => ({ item, idx, score: 0 }));
        }

        const matched = [];
        for (let idx = 0; idx < list.length; idx++) {
            const item = list[idx];
            const score = scoreSearchMatch(item, kw);
            if (score > 0) {
                matched.push({ item, idx, score });
            }
        }

        matched.sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return a.idx - b.idx;
        });

        return matched;
    }

    function getLiveSearchKeyword() {
        return (ui.searchInput ? ui.searchInput.value : '').trim();
    }

    function getCurrentFilterLabel() {
        const parts = [];
        if (selectedCatSub) parts.push(selectedCatSub);
        else if (selectedCatGroup) {
            const g = CATEGORY_RULES.find(x => x.id === selectedCatGroup);
            if (g) parts.push(g.label);
        }
        const kw = getLiveSearchKeyword();
        if (kw) parts.push(kw);
        return parts.join(' + ');
    }

    function clearSearchPlayQueue() {
        searchPlayQueue = null;
        updateHeaderTitle();
        updateMediaSession();
    }

    function getActivePlaybackQueueInfo() {
        const liveKw = getLiveSearchKeyword();
        const filterLabel = getCurrentFilterLabel();

        if (filterLabel) {
            if (!searchPlayQueue || searchPlayQueue.keyword !== filterLabel || searchPlayQueue.source !== listMode) {
                const catFiltered = filterListByCategory(getActiveList());
                const entries = getFilteredSortedEntries(catFiltered, liveKw);
                if (entries.length > 0) {
                    searchPlayQueue = {
                        source: listMode,
                        keyword: filterLabel,
                        ids: entries.map(e => e.item.id)
                    };
                }
            }
        }

        if (searchPlayQueue && searchPlayQueue.ids.length > 0) {
            const list = getListBySource(searchPlayQueue.source);
            const idSet = new Set(list.map(it => it.id));
            const validIds = searchPlayQueue.ids.filter(id => idSet.has(id));
            if (validIds.length > 0) {
                return {
                    source: searchPlayQueue.source,
                    ids: validIds,
                    isSearchQueue: true,
                    keyword: searchPlayQueue.keyword
                };
            }
        }

        const list = getListBySource(playingSource);
        if (list.length > 0) {
            return {
                source: playingSource,
                ids: list.map(it => it.id),
                isSearchQueue: false,
                keyword: ''
            };
        }

        const fallbackList = getActiveList();
        return {
            source: listMode,
            ids: fallbackList.map(it => it.id),
            isSearchQueue: false,
            keyword: ''
        };
    }

    // ==========================================
    // 3. 路徑工具 & 子資料夾斷點遞迴掃描引擎
    // ==========================================
    function normalizePath(pathname) {
        let p = pathname || '/';
        try { p = decodeURIComponent(p); } catch {}
        if (!p.startsWith('/')) p = '/' + p;
        if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
        return p;
    }

    function encodePathSegments(path) {
        return path.split('/').map(seg => encodeURIComponent(seg)).join('/');
    }

    function joinPath(base, name) {
        const cleanBase = base === '/' ? '' : base.replace(/\/+$/, '');
        const cleanName = name.replace(/^\/+/, '');
        return `${cleanBase}/${cleanName}`;
    }

    function naturalSort(a, b) {
        return a.localeCompare(b, 'zh-Hant', { numeric: true, sensitivity: 'base' });
    }

    function sleep(ms, signal) {
        return new Promise((resolve, reject) => {
            const t = setTimeout(resolve, ms);
            if (signal) {
                signal.addEventListener('abort', () => {
                    clearTimeout(t);
                    reject(new DOMException('Aborted', 'AbortError'));
                }, { once: true });
            }
        });
    }

    function getAuthHeaders() {
        const headers = { 'Content-Type': 'application/json' };
        try {
            const token = localStorage.getItem('token');
            if (token) headers['Authorization'] = token;
        } catch {}
        return headers;
    }

    async function alistPost(endpoint, payload, signal) {
        const res = await fetch(`${location.origin}${endpoint}`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify(payload),
            credentials: 'same-origin',
            signal
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
    }

    async function fetchAlistFolderAll(dirPath, signal) {
        const first = await alistPost('/api/fs/list', {
            path: dirPath,
            password: '',
            page: 1,
            per_page: 0,
            refresh: false
        }, signal);

        if (!first || first.code !== 200 || !first.data) {
            throw new Error(first ? `AList code ${first.code}` : 'Invalid AList response');
        }

        let content = Array.isArray(first.data.content) ? first.data.content.slice() : [];
        const total = first.data.total || content.length;

        if (total > content.length && content.length > 0) {
            const pageSize = content.length;
            const totalPages = Math.ceil(total / pageSize);
            for (let page = 2; page <= totalPages; page++) {
                if (signal && signal.aborted) break;
                const next = await alistPost('/api/fs/list', {
                    path: dirPath,
                    password: '',
                    page,
                    per_page: pageSize,
                    refresh: false
                }, signal);
                if (next && next.code === 200 && next.data && Array.isArray(next.data.content)) {
                    content = content.concat(next.data.content);
                } else {
                    break;
                }
            }
        }
        return content;
    }

    async function resolveAlistAudioUrl(item) {
        if (item.resolvedUrl && Date.now() - (item.resolvedAt || 0) < 20 * 60 * 1000) {
            return item.resolvedUrl;
        }

        try {
            const res = await alistPost('/api/fs/get', {
                path: item.path,
                password: ''
            });
            if (res && res.code === 200 && res.data && (res.data.raw_url || res.data.url)) {
                item.resolvedUrl = res.data.raw_url || res.data.url;
                item.resolvedAt = Date.now();
                return item.resolvedUrl;
            }
        } catch {}

        const signQuery = item.sign ? `?sign=${encodeURIComponent(item.sign)}` : '';
        return `${location.origin}/d${encodePathSegments(item.path)}${signQuery}`;
    }

    function addDeepTrack(track) {
        const id = track.id || makeTrackId(track);
        if (deepIdSet.has(id)) return false;
        deepIdSet.add(id);
        deepPlaylist.push(Object.assign({}, track, { id }));
        return true;
    }

    function updateScanControlsUI(liveText = '') {
        const pending = hasPendingCheckpoint();
        const pendingCount = pending ? scanState.queue.length : 0;

        if (ui.scanDockBtn) {
            if (isScanning) {
                ui.scanDockBtn.textContent = '⏹ 停止掃描';
                ui.scanDockBtn.classList.add('active');
            } else if (pending) {
                ui.scanDockBtn.textContent = `▶ 繼續掃描 (餘${pendingCount})`;
                ui.scanDockBtn.classList.remove('active');
            } else {
                ui.scanDockBtn.textContent = '📂 掃描子資料夾';
                ui.scanDockBtn.classList.remove('active');
            }
        }

        if (ui.scanDrawerBtn) {
            if (isScanning) {
                ui.scanDrawerBtn.textContent = '⏹ 停止掃描';
                ui.scanDrawerBtn.classList.add('active');
            } else if (pending) {
                ui.scanDrawerBtn.textContent = `▶ 繼續掃描 (餘${pendingCount})`;
                ui.scanDrawerBtn.classList.remove('active');
            } else {
                ui.scanDrawerBtn.textContent = '📂 掃描子資料夾';
                ui.scanDrawerBtn.classList.remove('active');
            }
        }

        if (!ui.scanBar) return;

        const shouldShowBar = isScanning || pending || (listMode === 'deep' && deepPlaylist.length > 0);
        ui.scanBar.classList.toggle('hidden', !shouldShowBar);

        if (ui.stopScanBtn) ui.stopScanBtn.classList.toggle('hidden', !isScanning);
        if (ui.resumeScanBtn) ui.resumeScanBtn.classList.toggle('hidden', isScanning || !pending);
        if (ui.restartScanBtn) ui.restartScanBtn.classList.toggle('hidden', isScanning || (!pending && deepPlaylist.length === 0));
        if (ui.clearDeepBtn) ui.clearDeepBtn.classList.toggle('hidden', isScanning || (deepPlaylist.length === 0 && !scanState));

        if (ui.scanStatusText) {
            if (isScanning) {
                ui.scanStatusText.textContent = liveText || '正在掃描子資料夾...';
            } else if (pending) {
                ui.scanStatusText.textContent = `⏸ 已記錄斷點（${scanState.rootPath}）：已掃 ${scanState.scannedFolders} 夾 · 剩餘 ${pendingCount} 夾 · 已存 ${deepPlaylist.length} 首`;
            } else if (deepPlaylist.length > 0) {
                const rootLabel = scanState && scanState.rootPath ? `（${scanState.rootPath}）` : '';
                ui.scanStatusText.textContent = `✅ 子資料夾庫已儲存${rootLabel}：共 ${deepPlaylist.length} 首`;
            }
        }

        updateTabBadges();
    }

    function stopSubfolderScan() {
        if (scanAbortCtrl) {
            scanAbortCtrl.abort();
            scanAbortCtrl = null;
        }
        isScanning = false;
        saveDeepStorage(true);
        updateScanControlsUI();
        const remain = hasPendingCheckpoint() ? `，已記錄斷點（剩餘 ${scanState.queue.length} 夾），下次可繼續掃` : '';
        showToast(`已停止掃描，保留 ${deepPlaylist.length} 個音檔${remain}`, 3200);
    }

    function clearDeepLibrary() {
        if (isScanning) stopSubfolderScan();
        if (deepPlaylist.length > 0 && !confirm(`確定要清空已儲存的 ${deepPlaylist.length} 首子資料夾清單與掃描斷點嗎？`)) {
            return;
        }
        deepPlaylist = [];
        deepIdSet.clear();
        scanState = null;
        if (searchPlayQueue && searchPlayQueue.source === 'deep') {
            searchPlayQueue = null;
        }
        saveDeepStorage(true);
        updateScanControlsUI();
        renderPlaylistUI();
        updateHeaderTitle();
        showToast('已清空子資料夾庫與斷點紀錄');
    }

    function handlePrimaryScanButtonClick() {
        if (isScanning) {
            stopSubfolderScan();
            return;
        }
        if (hasPendingCheckpoint()) {
            startSubfolderScan({ resume: true });
        } else {
            startSubfolderScan({ resume: false });
        }
    }

    async function startSubfolderScan({ resume = false, clearExisting = false } = {}) {
        if (isScanning) {
            stopSubfolderScan();
            return;
        }

        const currentPath = normalizePath(location.pathname);
        const canResume = resume && hasPendingCheckpoint() && scanState.engine !== 'pending';

        if (!canResume) {
            if (clearExisting && deepPlaylist.length > 0) {
                deepPlaylist = [];
                deepIdSet.clear();
            }
            scanState = {
                rootPath: currentPath,
                engine: 'pending',
                queue: [],
                visited: [currentPath],
                scannedFolders: 0,
                completed: false,
                updatedAt: Date.now()
            };
            saveDeepStorage(true);
        }

        setListMode('deep', false);
        setDrawerTopTab('library');
        toggleDrawer(true, true);

        isScanning = true;
        scanAbortCtrl = new AbortController();
        const signal = scanAbortCtrl.signal;

        const visitedSet = new Set(scanState.visited);
        let batchScanned = 0;
        let lastRenderTime = 0;

        const flushUI = (force = false) => {
            const now = Date.now();
            if (force || now - lastRenderTime > 260) {
                lastRenderTime = now;
                renderPlaylistUI();
                updateHeaderTitle();
                updateTabBadges();
            }
            saveDeepStorage(force);
        };

        updateScanControlsUI(
            canResume
                ? `▶ 從斷點繼續掃描（已掃 ${scanState.scannedFolders} 夾，待掃 ${scanState.queue.length} 夾）...`
                : '正在偵測目錄架構並開始掃描子資料夾...'
        );

        try {
            if (!canResume || scanState.engine === 'pending') {
                let rootContent = null;
                let useHtmlFallback = false;
                try {
                    rootContent = await fetchAlistFolderAll(scanState.rootPath, signal);
                } catch (err) {
                    if (err && err.name === 'AbortError') throw err;
                    useHtmlFallback = true;
                }

                if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

                if (!useHtmlFallback && rootContent) {
                    scanState.engine = 'alist';
                    const dirs = rootContent.filter(e => e.is_dir).sort((a, b) => naturalSort(a.name, b.name));
                    const files = rootContent.filter(e => !e.is_dir && AUDIO_EXT_RE.test(e.name)).sort((a, b) => naturalSort(a.name, b.name));

                    for (const f of files) {
                        addDeepTrack({
                            title: f.name,
                            folder: '目前資料夾',
                            path: joinPath(scanState.rootPath, f.name),
                            sign: f.sign || '',
                            type: 'alist'
                        });
                    }

                    for (const d of dirs) {
                        const childPath = joinPath(scanState.rootPath, d.name);
                        if (!visitedSet.has(childPath)) {
                            visitedSet.add(childPath);
                            scanState.visited.push(childPath);
                            scanState.queue.push({
                                path: childPath,
                                relFolder: d.name,
                                depth: 1
                            });
                        }
                    }

                    scanState.scannedFolders++;
                    batchScanned++;
                    flushUI(true);
                } else {
                    scanState.engine = 'html';
                    extractHtmlDocToDeepQueue(document, location.href, scanState.rootPath, scanState.rootPath, 0, visitedSet);
                    scanState.scannedFolders++;
                    batchScanned++;
                    flushUI(true);
                }
            }

            if (scanState.engine === 'alist') {
                while (scanState.queue.length > 0 && batchScanned < SCAN_BATCH_FOLDERS) {
                    if (signal.aborted) break;
                    const node = scanState.queue[0];

                    let entries = null;
                    try {
                        entries = await fetchAlistFolderAll(node.path, signal);
                    } catch (err) {
                        if (err && err.name === 'AbortError') break;
                        scanState.queue.shift();
                        scanState.scannedFolders++;
                        batchScanned++;
                        saveDeepStorage(false);
                        continue;
                    }

                    if (signal.aborted) break;

                    const dirs = entries.filter(e => e.is_dir).sort((a, b) => naturalSort(a.name, b.name));
                    const files = entries.filter(e => !e.is_dir && AUDIO_EXT_RE.test(e.name)).sort((a, b) => naturalSort(a.name, b.name));

                    for (const f of files) {
                        addDeepTrack({
                            title: f.name,
                            folder: node.relFolder || '目前資料夾',
                            path: joinPath(node.path, f.name),
                            sign: f.sign || '',
                            type: 'alist'
                        });
                    }

                    if (node.depth < SCAN_MAX_DEPTH) {
                        for (const d of dirs) {
                            const childPath = joinPath(node.path, d.name);
                            if (!visitedSet.has(childPath)) {
                                visitedSet.add(childPath);
                                scanState.visited.push(childPath);
                                scanState.queue.push({
                                    path: childPath,
                                    relFolder: node.relFolder ? `${node.relFolder} / ${d.name}` : d.name,
                                    depth: node.depth + 1
                                });
                            }
                        }
                    }

                    scanState.queue.shift();
                    scanState.scannedFolders++;
                    batchScanned++;

                    updateScanControlsUI(`⏳ 已掃 ${scanState.scannedFolders} 夾（待掃 ${scanState.queue.length} 夾），子資料夾庫 ${deepPlaylist.length} 首...`);
                    flushUI();

                    if (scanState.queue.length > 0 && batchScanned < SCAN_BATCH_FOLDERS) {
                        await sleep(90, signal);
                    }
                }
            } else if (scanState.engine === 'html') {
                const parser = new DOMParser();
                while (scanState.queue.length > 0 && batchScanned < 150) {
                    if (signal.aborted) break;
                    const batch = scanState.queue.slice(0, 3);
                    const finishedPaths = new Set();

                    await Promise.all(batch.map(async (item) => {
                        if (signal.aborted) return;
                        try {
                            const res = await fetch(item.url, { credentials: 'same-origin', signal });
                            if (signal.aborted) return;
                            const ct = res.headers.get('content-type') || '';
                            if (res.ok && ct.includes('text/html')) {
                                const html = await res.text();
                                if (signal.aborted) return;
                                const doc = parser.parseFromString(html, 'text/html');
                                extractHtmlDocToDeepQueue(doc, item.url, item.path, scanState.rootPath, item.depth, visitedSet);
                            }
                            finishedPaths.add(item.path);
                            scanState.scannedFolders++;
                            batchScanned++;
                        } catch (err) {
                            if (err && err.name === 'AbortError') return;
                            finishedPaths.add(item.path);
                            scanState.scannedFolders++;
                            batchScanned++;
                        }
                    }));

                    scanState.queue = scanState.queue.filter(q => !finishedPaths.has(q.path));
                    updateScanControlsUI(`⏳ 網頁爬蟲已掃 ${scanState.scannedFolders} 頁（待掃 ${scanState.queue.length} 頁），共 ${deepPlaylist.length} 首...`);
                    flushUI();

                    if (scanState.queue.length > 0 && batchScanned < 150) {
                        await sleep(120, signal);
                    }
                }
            }

            if (!signal.aborted) {
                if (scanState.queue.length === 0) {
                    scanState.completed = true;
                    flushUI(true);
                    if (deepPlaylist.length > 0) {
                        showToast(`掃描完成！共掃 ${scanState.scannedFolders} 夾，子資料夾庫共 ${deepPlaylist.length} 首`, 3500);
                    } else {
                        showToast(`已掃描 ${scanState.scannedFolders} 個資料夾，未發現支援格式的音檔`, 3500);
                    }
                } else {
                    scanState.completed = false;
                    flushUI(true);
                    showToast(`本輪已掃 ${batchScanned} 夾，已保存斷點（剩餘 ${scanState.queue.length} 夾），點「▶ 繼續掃描」可接續`, 4000);
                }
            }
        } catch (err) {
            if (err && err.name !== 'AbortError') {
                showToast(`掃描發生錯誤：${err.message || '無法讀取子資料夾'}（已保存目前進度）`, 3500);
            }
        } finally {
            isScanning = false;
            scanAbortCtrl = null;
            saveDeepStorage(true);
            updateScanControlsUI();
            renderPlaylistUI();
            updateHeaderTitle();
        }
    }

    function extractHtmlDocToDeepQueue(doc, baseUrl, currentNormPath, startPath, depth, visitedSet) {
        const folderLabel = currentNormPath === startPath
            ? '目前資料夾'
            : currentNormPath.slice(startPath.length).replace(/^\/+/, '');

        doc.querySelectorAll('audio[src], audio source[src]').forEach(node => {
            const rawSrc = node.getAttribute('src');
            if (!rawSrc) return;
            try {
                const abs = new URL(rawSrc, baseUrl).href;
                const name = decodeURIComponent(abs.split('/').pop().split('?')[0]) || '音檔';
                addDeepTrack({ title: name, folder: folderLabel, url: abs, type: 'url' });
            } catch {}
        });

        doc.querySelectorAll('a[href]').forEach(a => {
            const href = a.getAttribute('href');
            if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:')) return;
            let urlObj;
            try {
                urlObj = new URL(href, baseUrl);
            } catch {
                return;
            }
            if (urlObj.origin !== location.origin) return;

            const linkPath = normalizePath(urlObj.pathname);
            const text = (a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();

            if (AUDIO_EXT_RE.test(linkPath) || AUDIO_EXT_RE.test(text)) {
                const abs = urlObj.href;
                const fileName = text && text.length > 1
                    ? text
                    : decodeURIComponent(linkPath.split('/').pop() || '音檔');
                addDeepTrack({ title: fileName, folder: folderLabel, url: abs, type: 'url' });
                return;
            }

            const isChildOfStart = startPath === '/'
                ? linkPath !== '/'
                : linkPath.startsWith(startPath + '/');

            if (
                depth < SCAN_MAX_DEPTH &&
                isChildOfStart &&
                !SKIP_EXT_RE.test(linkPath) &&
                !visitedSet.has(linkPath)
            ) {
                visitedSet.add(linkPath);
                scanState.visited.push(linkPath);
                scanState.queue.push({ url: urlObj.href, path: linkPath, depth: depth + 1 });
            }
        });
    }

    // ==========================================
    // 4. 當前頁面播放清單自動掃描器
    // ==========================================
    const PRESET_SELECTORS = [
        '.aplayer-list ol li',
        '.wp-playlist-item',
        '.playlist-item',
        '[class*="playlist"] li',
        '[class*="audio-list"] li',
        '[class*="track-list"] li',
        '[class*="song-list"] li',
        '.obj-box a',
        '.list-item'
    ];

    function cleanTitle(el) {
        if (!el) return '';
        const titleEl = el.querySelector('.aplayer-list-title, .wp-playlist-item-title, .title, .name, [class*="title"], [class*="name"]');
        let text =
            (titleEl && (titleEl.getAttribute('title') || titleEl.textContent)) ||
            el.getAttribute('title') ||
            el.getAttribute('data-title') ||
            el.innerText ||
            el.textContent ||
            '';
        return text.replace(/\s+/g, ' ').trim();
    }

    function isElementActive(el) {
        if (!el) return false;
        const cls = (el.className || '').toString().toLowerCase();
        return (
            cls.includes('aplayer-list-light') ||
            cls.includes('active') ||
            cls.includes('playing') ||
            cls.includes('current') ||
            cls.includes('selected') ||
            el.getAttribute('aria-current') === 'true'
        );
    }

    function scanPagePlaylist() {
        let items = [];

        if (cfg.customListSelector) {
            try {
                const nodes = Array.from(document.querySelectorAll(cfg.customListSelector)).filter(n => n.offsetParent !== null || n.textContent.trim());
                if (nodes.length > 0) {
                    items = nodes.map(el => ({
                        title: cleanTitle(el),
                        folder: '',
                        el,
                        type: 'click',
                        active: isElementActive(el)
                    })).filter(i => i.title);
                }
            } catch {}
        }

        if (items.length === 0) {
            for (const sel of PRESET_SELECTORS) {
                const nodes = Array.from(document.querySelectorAll(sel));
                if (nodes.length >= 1) {
                    const parsed = nodes
                        .map(el => ({
                            title: cleanTitle(el),
                            folder: '',
                            el,
                            type: 'click',
                            active: isElementActive(el)
                        }))
                        .filter(i => i.title && i.title.length > 1);

                    if (sel === '.obj-box a' || sel === '.list-item') {
                        const audioOnly = parsed.filter(i => AUDIO_EXT_RE.test(i.title) || AUDIO_EXT_RE.test(i.el.href || ''));
                        if (audioOnly.length > 0) {
                            items = audioOnly;
                            break;
                        }
                    } else if (parsed.length > 0) {
                        items = parsed;
                        break;
                    }
                }
            }
        }

        if (items.length === 0) {
            const links = Array.from(document.querySelectorAll('a[href]')).filter(a => AUDIO_EXT_RE.test(a.href) || AUDIO_EXT_RE.test(a.textContent));
            if (links.length > 0) {
                items = links.map(el => ({
                    title: cleanTitle(el) || decodeURIComponent(el.href.split('/').pop()),
                    folder: '',
                    el,
                    type: 'click',
                    active: isElementActive(el)
                }));
            }
        }

        if (items.length === 0) {
            const audios = Array.from(document.querySelectorAll('audio'));
            if (audios.length > 0) {
                items = audios.map((el, idx) => {
                    const src = el.currentSrc || el.src || '';
                    let guessTitle = '';
                    const prev = el.previousElementSibling;
                    if (prev && prev.textContent.trim().length > 1 && prev.textContent.trim().length < 150) {
                        guessTitle = prev.textContent.trim();
                    } else if (src) {
                        try {
                            guessTitle = decodeURIComponent(src.split('/').pop().split('?')[0]);
                        } catch {
                            guessTitle = src.split('/').pop();
                        }
                    }
                    return {
                        title: guessTitle || `音檔 #${idx + 1}`,
                        folder: '',
                        el,
                        type: 'audio',
                        active: el === currentMedia
                    };
                });
            }
        }

        pagePlaylist = items.map((it, idx) => Object.assign({}, it, { id: makeTrackId(it, idx) }));

        if (playingSource === 'page' && (!currentMedia || currentMedia !== customAudio)) {
            const activeItem = pagePlaylist.find(i => i.active);
            if (activeItem) currentTrackId = activeItem.id;
        }

        updateTabBadges();
        if (listMode === 'page') {
            renderPlaylistUI();
        }
        updateHeaderTitle();
    }

    async function playTrack(item, source, newSearchQueue = undefined) {
        if (!item) return;

        playingSource = source || listMode;
        currentTrackId = item.id;

        if (newSearchQueue !== undefined) {
            searchPlayQueue = newSearchQueue;
        }

        updateHeaderTitle();
        renderPlaylistUI();
        updateMediaSession();

        if (item.type === 'alist' || item.type === 'url') {
            if (currentMedia && currentMedia !== customAudio && !currentMedia.paused) {
                currentMedia.pause();
            }
            bindMedia(customAudio);

            let targetUrl = item.url;
            if (item.type === 'alist') {
                showToast('正在載入音檔連結...', 1500);
                targetUrl = await resolveAlistAudioUrl(item);
                if (currentTrackId !== item.id) return;
            }

            if (!targetUrl) {
                showToast('無法取得此音檔的播放連結');
                return;
            }

            customAudio.src = targetUrl;
            customAudio.playbackRate = cfg.playbackRate || 1.0;
            try {
                await origPlay.call(customAudio);
            } catch {
                showToast('播放失敗或瀏覽器阻擋，請再點擊播放鍵一次');
            }
            return;
        }

        if (item.type === 'audio') {
            if (!customAudio.paused) customAudio.pause();
            if (currentMedia && currentMedia !== item.el) {
                currentMedia.pause();
            }
            bindMedia(item.el);
            item.el.play().catch(() => {});
        } else if (item.el) {
            if (!customAudio.paused) customAudio.pause();
            item.el.click();
            setTimeout(() => {
                findExistingMedia();
                if (currentMedia && currentMedia.paused) {
                    currentMedia.play().catch(() => {});
                }
                syncCurrentTrackHighlight();
            }, 350);
        }
    }

    function syncCurrentTrackHighlight() {
        if (!pagePlaylist.length || currentMedia === customAudio) return;
        let changed = false;
        pagePlaylist.forEach((item) => {
            const act = item.type === 'audio' ? item.el === currentMedia : isElementActive(item.el);
            if (act && (playingSource !== 'page' || currentTrackId !== item.id)) {
                playingSource = 'page';
                currentTrackId = item.id;
                changed = true;
            }
            item.active = act;
        });
        if (changed) {
            renderPlaylistUI();
            updateHeaderTitle();
            updateMediaSession();
        }
    }

    function getFallbackTitle() {
        const apTitle = document.querySelector('.aplayer-title');
        if (apTitle && apTitle.textContent.trim()) return apTitle.textContent.trim();

        const h1 = document.querySelector('h1, .entry-title, .post-title');
        if (h1 && h1.textContent.trim()) return h1.textContent.trim();

        if (currentMedia && (currentMedia.currentSrc || currentMedia.src)) {
            try {
                return decodeURIComponent((currentMedia.currentSrc || currentMedia.src).split('/').pop().split('?')[0]);
            } catch {}
        }
        return document.title || '等待音檔載入（可點「📂 掃描子資料夾」）';
    }

    // ==========================================
    // 5. 播放控制動作
    // ==========================================
    function togglePlay() {
        if (!currentMedia) findExistingMedia();
        if (!currentMedia) {
            const qInfo = getActivePlaybackQueueInfo();
            if (qInfo.ids.length > 0) {
                const targetId = qInfo.ids.includes(currentTrackId) ? currentTrackId : qInfo.ids[0];
                const found = findTrackById(targetId, qInfo.source);
                if (found) {
                    playTrack(found.track, found.source);
                    return;
                }
            }
            showToast('尚未偵測到音檔，請點「📂 掃描子資料夾」或原站播放鍵');
            return;
        }
        if (currentMedia.paused) {
            const playFn = currentMedia === customAudio ? origPlay.call(customAudio) : currentMedia.play();
            Promise.resolve(playFn).catch(() => showToast('瀏覽器阻擋自動播放，請再點一次'));
        } else {
            currentMedia.pause();
        }
    }

    function seekBy(seconds) {
        if (!currentMedia) findExistingMedia();
        if (!currentMedia) return;
        const dur = isFinite(currentMedia.duration) ? currentMedia.duration : Infinity;
        const target = Math.max(0, Math.min(dur, currentMedia.currentTime + seconds));
        currentMedia.currentTime = target;
        onMediaUpdate();
        showToast(seconds > 0 ? `快進 +${seconds} 秒` : `倒退 ${seconds} 秒`);
    }

    function stepTrack(delta) {
        const qInfo = getActivePlaybackQueueInfo();
        if (!qInfo.ids.length) {
            seekBy(delta > 0 ? 15 : -15);
            return;
        }

        const curPos = qInfo.ids.indexOf(currentTrackId);
        let nextPos;
        if (curPos === -1) {
            nextPos = delta > 0 ? 0 : qInfo.ids.length - 1;
        } else {
            nextPos = (curPos + delta + qInfo.ids.length) % qInfo.ids.length;
        }

        const nextId = qInfo.ids[nextPos];
        const found = findTrackById(nextId, qInfo.source);
        if (found) {
            playTrack(found.track, found.source);
        }
    }

    function playPrev() {
        stepTrack(-1);
    }

    function playNext() {
        stepTrack(1);
    }

    function onMediaEnded() {
        if (!currentMedia) return;
        const endedSrc = currentMedia.currentSrc || currentMedia.src;

        if (cfg.loopMode === 'single') {
            currentMedia.currentTime = 0;
            const p = currentMedia === customAudio ? origPlay.call(customAudio) : currentMedia.play();
            Promise.resolve(p).catch(() => {});
            return;
        }

        const qInfo = getActivePlaybackQueueInfo();
        if (cfg.loopMode === 'list' && qInfo.ids.length > 1) {
            if (currentMedia === customAudio) {
                playNext();
                return;
            }
            setTimeout(() => {
                if (!currentMedia) return;
                const nowSrc = currentMedia.currentSrc || currentMedia.src;
                if (nowSrc === endedSrc && currentMedia.paused) {
                    playNext();
                }
            }, 800);
        }
    }

    function cycleSpeed() {
        const speeds = [0.75, 1.0, 1.25, 1.5, 2.0];
        const idx = speeds.indexOf(cfg.playbackRate);
        cfg.playbackRate = speeds[(idx + 1) % speeds.length];
        if (currentMedia) currentMedia.playbackRate = cfg.playbackRate;
        saveConfig();
        if (ui.speedBtn) ui.speedBtn.textContent = `${cfg.playbackRate}x`;
        if (ui.drawerSpeedBtn) ui.drawerSpeedBtn.textContent = `${cfg.playbackRate}x`;
        showToast(`播放速度：${cfg.playbackRate}x`);
    }

    function cycleLoopMode() {
        const modes = ['list', 'single', 'none'];
        const labels = { list: '🔁 列表', single: '🔂 單曲', none: '➡️ 單次' };
        const idx = modes.indexOf(cfg.loopMode);
        cfg.loopMode = modes[(idx + 1) % modes.length];
        saveConfig();
        if (ui.loopBtn) ui.loopBtn.textContent = labels[cfg.loopMode];
        if (ui.drawerLoopBtn) ui.drawerLoopBtn.textContent = labels[cfg.loopMode];
        showToast(`循環模式：${labels[cfg.loopMode]}`);
    }

    function cycleSleepTimer() {
        const remainingMin = sleepEndTime > Date.now() ? Math.ceil((sleepEndTime - Date.now()) / 60000) : 0;
        let nextMin = 15;
        if (remainingMin === 0) nextMin = 15;
        else if (remainingMin <= 15) nextMin = 30;
        else if (remainingMin <= 30) nextMin = 60;
        else nextMin = 0;

        if (sleepTimerId) {
            clearInterval(sleepTimerId);
            sleepTimerId = null;
        }

        if (nextMin === 0) {
            sleepEndTime = 0;
            if (ui.sleepBtn) ui.sleepBtn.textContent = '🌙 定時';
            showToast('已關閉睡眠定時');
            return;
        }

        sleepEndTime = Date.now() + nextMin * 60000;
        showToast(`已設定 ${nextMin} 分鐘後自動暫停`);
        updateSleepBtn();
        sleepTimerId = setInterval(() => {
            if (Date.now() >= sleepEndTime) {
                clearInterval(sleepTimerId);
                sleepTimerId = null;
                sleepEndTime = 0;
                if (currentMedia && !currentMedia.paused) currentMedia.pause();
                if (ui.sleepBtn) ui.sleepBtn.textContent = '🌙 定時';
                showToast('睡眠定時時間到，已自動暫停');
            } else {
                updateSleepBtn();
            }
        }, 15000);
    }

    function updateSleepBtn() {
        if (!ui.sleepBtn) return;
        const left = Math.max(1, Math.ceil((sleepEndTime - Date.now()) / 60000));
        ui.sleepBtn.textContent = `🌙 ${left}m`;
    }

    function applyHideOriginal() {
        const styleId = 'asmr-cp-hide-original-style';
        let styleEl = document.getElementById(styleId);
        if (cfg.hideOriginal) {
            if (!styleEl) {
                styleEl = document.createElement('style');
                styleEl.id = styleId;
                styleEl.textContent = `
                    .aplayer, audio, .wp-audio-shortcode, .mejs-container {
                        opacity: 0 !important;
                        max-height: 0 !important;
                        min-height: 0 !important;
                        margin: 0 !important;
                        padding: 0 !important;
                        overflow: hidden !important;
                        pointer-events: none !important;
                    }
                `;
                document.head.appendChild(styleEl);
            }
        } else if (styleEl) {
            styleEl.remove();
        }
        if (ui.hideOrigBtn) {
            ui.hideOrigBtn.classList.toggle('active', cfg.hideOriginal);
            ui.hideOrigBtn.textContent = cfg.hideOriginal ? '👁️ 顯示原版' : '🙈 隱藏原版';
        }
    }

    // ==========================================
    // 6. 手動定位本頁列表模式
    // ==========================================
    function startPickListMode() {
        isPickingMode = true;
        toggleDrawer(false);
        showToast('請直接點擊網頁原本的「任一首曲目」，腳本將自動擷取本頁清單', 5000);

        const onPickClick = (e) => {
            if (!isPickingMode) return;
            if (e.target && e.target.id === 'asmr-cp-host') return;

            e.preventDefault();
            e.stopPropagation();
            isPickingMode = false;
            document.removeEventListener('click', onPickClick, true);

            const selector = inferListSelector(e.target);
            if (selector) {
                cfg.customListSelector = selector;
                saveConfig();
                setListMode('page', false);
                scanPagePlaylist();
                toggleDrawer(true, true);
                showToast(`已成功綁定本頁清單（共偵測到 ${pagePlaylist.length} 筆）`);
            } else {
                showToast('無法辨識該區塊為清單，請點擊曲目標題文字處再試一次');
            }
        };

        document.addEventListener('click', onPickClick, true);
    }

    function inferListSelector(target) {
        let el = target;
        for (let depth = 0; depth < 6 && el && el !== document.body; depth++) {
            const parent = el.parentElement;
            if (!parent) break;
            const sameTagSiblings = Array.from(parent.children).filter(c => c.tagName === el.tagName);
            if (sameTagSiblings.length >= 2) {
                return `${buildElementSelector(parent)} > ${el.tagName.toLowerCase()}`;
            }
            el = parent;
        }
        return '';
    }

    function buildElementSelector(el) {
        if (el.id && !/^\d/.test(el.id)) return `#${CSS.escape(el.id)}`;
        const classes = Array.from(el.classList || []).filter(c => c && !/active|open|show|hover|focus|selected/i.test(c));
        const tag = el.tagName.toLowerCase();
        if (classes.length > 0) {
            return `${tag}.${classes.slice(0, 2).map(c => CSS.escape(c)).join('.')}`;
        }
        if (el.parentElement && el.parentElement !== document.body) {
            return `${buildElementSelector(el.parentElement)} > ${tag}`;
        }
        return tag;
    }

    // ==========================================
    // 7. Shadow DOM 介面建構與渲染
    // ==========================================
    function formatTime(sec) {
        if (!isFinite(sec) || sec < 0) return '00:00';
        const total = Math.floor(sec);
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const pad = n => String(n).padStart(2, '0');
        return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
    }

    function onMediaUpdate() {
        if (!currentMedia || !ui.progress) return;
        const cur = currentMedia.currentTime || 0;
        const dur = isFinite(currentMedia.duration) ? currentMedia.duration : 0;
        const val = dur > 0 ? Math.round((cur / dur) * 1000) : 0;
        const pct = dur > 0 ? (cur / dur) * 100 : 0;
        const curStr = formatTime(cur);
        const durStr = formatTime(dur);

        if (!isSeeking) {
            ui.progress.value = val;
            ui.progress.style.setProperty('--pct', `${pct}%`);
            if (ui.drawerProgress) {
                ui.drawerProgress.value = val;
                ui.drawerProgress.style.setProperty('--pct', `${pct}%`);
            }
        }
        ui.timeCur.textContent = curStr;
        ui.timeDur.textContent = durStr;
        if (ui.drawerTimeCur) ui.drawerTimeCur.textContent = curStr;
        if (ui.drawerTimeDur) ui.drawerTimeDur.textContent = durStr;
    }

    function onMediaPlayState() {
        if (!ui.playBtn) return;
        const paused = !currentMedia || currentMedia.paused;
        const icon = paused ? '▶' : '⏸';
        ui.playBtn.textContent = icon;
        ui.miniPlayBtn.textContent = icon;
        if (ui.drawerPlayBtn) ui.drawerPlayBtn.textContent = icon;
        ui.miniPill.classList.toggle('playing', !paused);
    }

    function onVolumeUpdate() {
        if (!currentMedia || !ui.volRange) return;
        ui.volRange.value = Math.round((currentMedia.muted ? 0 : currentMedia.volume) * 100);
    }

    function setDrawerTopTab(tab) {
        drawerTopTab = tab === 'library' ? 'library' : 'player';
        cfg.drawerTopTab = drawerTopTab;
        saveConfig();
        if (ui.topTabPlayerBtn) ui.topTabPlayerBtn.classList.toggle('active', drawerTopTab === 'player');
        if (ui.topTabLibraryBtn) ui.topTabLibraryBtn.classList.toggle('active', drawerTopTab === 'library');
        if (ui.drawerPlayerPane) ui.drawerPlayerPane.classList.toggle('hidden', drawerTopTab !== 'player');
        if (ui.drawerLibraryPane) ui.drawerLibraryPane.classList.toggle('hidden', drawerTopTab !== 'library');
    }

    function setListMode(mode, shouldRender = true) {
        listMode = mode === 'deep' ? 'deep' : 'page';
        cfg.listMode = listMode;
        saveConfig();
        updateTabBadges();
        updateScanControlsUI();
        if (shouldRender) {
            renderPlaylistUI();
            updateHeaderTitle();
        }
    }

    function updateTabBadges() {
        if (ui.tabPageBtn) {
            ui.tabPageBtn.textContent = `📄 本頁 (${pagePlaylist.length})`;
            ui.tabPageBtn.classList.toggle('active', listMode === 'page');
        }
        if (ui.tabDeepBtn) {
            const pendingMark = hasPendingCheckpoint() ? ' · 未完' : '';
            ui.tabDeepBtn.textContent = `📂 子資料夾庫 (${deepPlaylist.length}${pendingMark})`;
            ui.tabDeepBtn.classList.toggle('active', listMode === 'deep');
        }
        if (ui.listBadge) {
            const activeCount = getActiveList().length;
            const prefix = listMode === 'deep' ? '📂 子夾庫' : '📋 列表';
            ui.listBadge.textContent = `${prefix} (${activeCount})`;
        }
    }

    function updateHeaderTitle() {
        if (!ui.titleText) return;
        const item = getCurrentTrack();
        const trackTitle = item ? item.title : getFallbackTitle();
        ui.titleText.textContent = trackTitle;
        ui.miniTitle.textContent = trackTitle;
        if (ui.drawerNowTitle) ui.drawerNowTitle.textContent = trackTitle;

        if (ui.folderSubText) {
            const parts = [];
            if (searchPlayQueue && searchPlayQueue.ids.length > 0) {
                const pos = searchPlayQueue.ids.indexOf(currentTrackId);
                const posText = pos >= 0 ? ` ${pos + 1}/${searchPlayQueue.ids.length}` : ` (${searchPlayQueue.ids.length}首)`;
                parts.push(`🔍 篩選連播「${searchPlayQueue.keyword}」${posText}`);
            }
            if (item && item.folder) {
                parts.push(`📁 ${item.folder}`);
            }
            if (parts.length > 0) {
                ui.folderSubText.textContent = parts.join(' ｜ ');
                ui.folderSubText.classList.remove('hidden');
            } else {
                ui.folderSubText.classList.add('hidden');
            }
        }
        updateTabBadges();
    }

    function renderPlaylistUI() {
        if (!ui.listContainer) return;
        renderCategorySelects();

        const activeList = getActiveList();
        const keyword = getLiveSearchKeyword();
        const catFilteredList = filterListByCategory(activeList);
        const entries = getFilteredSortedEntries(catFilteredList, keyword);
        const filterLabel = getCurrentFilterLabel();
        const isFiltered = Boolean(keyword || selectedCatGroup);

        if (ui.clearSearchBtn) {
            ui.clearSearchBtn.classList.toggle('hidden', !keyword);
        }
        if (ui.searchHint) {
            if (isFiltered) {
                ui.searchHint.textContent = `🔍 篩選「${filterLabel}」（符合 ${entries.length} 首）· 點擊播放將照此順序往下連播`;
                ui.searchHint.classList.remove('hidden');
            } else {
                ui.searchHint.classList.add('hidden');
            }
        }

        if (ui.drawerCount) {
            const label = listMode === 'deep' ? '子資料夾庫' : '本頁';
            ui.drawerCount.textContent = `${label}共 ${activeList.length} 首${isFiltered ? `（符合 ${entries.length} 首）` : ''}`;
        }

        ui.listContainer.innerHTML = '';

        if (entries.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-tip';
            if (activeList.length === 0) {
                empty.innerHTML = listMode === 'deep'
                    ? '子資料夾庫目前為空。<br>請切換到上方 <b>「📂 清單與掃描」</b> 分頁點擊 <b>「📂 掃描子資料夾」</b>，進度與曲目都會自動獨立儲存！'
                    : '目前頁面未直接偵測到音檔。<br>如果這裡是母資料夾，請切換到上方 <b>「📂 清單與掃描」</b> 分頁點擊 <b>「📂 掃描子資料夾」</b> 一次拉取所有下層音檔！';
            } else {
                empty.textContent = '找不到符合條件的曲目';
            }
            ui.listContainer.appendChild(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        const sourceForClick = listMode;
        const searchIdsSnapshot = isFiltered ? entries.map(e => e.item.id) : null;

        entries.forEach(({ item }, displayIdx) => {
            const row = document.createElement('div');
            const isCurrent = item.id === currentTrackId && playingSource === sourceForClick;
            row.className = `track-row${isCurrent ? ' active' : ''}`;
            row.innerHTML = `
                <div class="track-num">${isCurrent ? '🔊' : String(displayIdx + 1).padStart(2, '0')}</div>
                <div class="track-body">
                    ${item.folder ? '<div class="track-folder"></div>' : ''}
                    <div class="track-title"></div>
                </div>
            `;
            if (item.folder) {
                row.querySelector('.track-folder').textContent = `📁 ${item.folder}`;
            }
            row.querySelector('.track-title').textContent = item.title;
            row.addEventListener('click', () => {
                const queueObj = searchIdsSnapshot
                    ? { source: sourceForClick, keyword: filterLabel, ids: searchIdsSnapshot }
                    : null;
                playTrack(item, sourceForClick, queueObj);
            });
            frag.appendChild(row);
        });
        ui.listContainer.appendChild(frag);
    }

    function toggleDrawer(forceState, skipAutoRescan = false) {
        if (!ui.drawerBackdrop) return;
        const isOpen = typeof forceState === 'boolean'
            ? forceState
            : !ui.drawerBackdrop.classList.contains('open');
        ui.drawerBackdrop.classList.toggle('open', isOpen);

        if (isOpen) {
            if (!skipAutoRescan && listMode === 'page' && !isScanning) {
                scanPagePlaylist();
            }
            setDrawerTopTab(drawerTopTab);
            updateScanControlsUI();
            renderPlaylistUI();
            onMediaUpdate();
            onMediaPlayState();
            setTimeout(() => {
                const activeRow = ui.listContainer.querySelector('.track-row.active');
                if (activeRow) activeRow.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }, 80);
        }
    }

    function setMinimized(val) {
        cfg.minimized = val;
        saveConfig();
        ui.dock.classList.toggle('hidden', val);
        ui.miniPill.classList.toggle('hidden', !val);
    }

    let toastTimer = null;
    function showToast(msg, duration = 2200) {
        if (!ui.toast) return;
        ui.toast.textContent = msg;
        ui.toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => ui.toast.classList.remove('show'), duration);
    }

    function mountUI() {
        if (document.getElementById('asmr-cp-host')) return;

        const host = document.createElement('div');
        host.id = 'asmr-cp-host';
        host.style.cssText = 'position:fixed;z-index:2147483640;inset:0;pointer-events:none;';
        document.body.appendChild(host);

        const shadow = host.attachShadow({ mode: 'open' });

        shadow.innerHTML = `
<style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft JhengHei", sans-serif; }
    .hidden { display: none !important; }

    .toast {
        position: fixed;
        top: 18px;
        left: 50%;
        transform: translateX(-50%) translateY(-16px);
        background: rgba(15, 23, 42, 0.96);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.28);
        padding: 10px 18px;
        border-radius: 999px;
        font-size: 14px;
        box-shadow: 0 10px 25px rgba(0,0,0,0.45);
        opacity: 0;
        transition: all 0.22s ease;
        pointer-events: none;
        max-width: 90vw;
        text-align: center;
        z-index: 60;
    }
    .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

    .mini-pill {
        pointer-events: auto;
        position: fixed;
        right: 14px;
        bottom: calc(16px + env(safe-area-inset-bottom, 0px));
        display: flex;
        align-items: center;
        gap: 8px;
        background: rgba(17, 24, 39, 0.92);
        backdrop-filter: blur(14px);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 999px;
        padding: 8px 14px 8px 10px;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
        cursor: pointer;
        max-width: 260px;
    }
    .mini-pill.playing { border-color: #ec4899; box-shadow: 0 0 18px rgba(236, 72, 153, 0.35); }
    .mini-play-btn {
        width: 34px; height: 34px; border-radius: 50%; border: none;
        background: linear-gradient(135deg, #ec4899, #8b5cf6);
        color: #fff; font-size: 14px; cursor: pointer; flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
    }
    .mini-title {
        font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        color: #e2e8f0;
    }

    .dock {
        pointer-events: auto;
        position: fixed;
        left: 50%;
        bottom: calc(10px + env(safe-area-inset-bottom, 0px));
        transform: translateX(-50%);
        width: min(780px, calc(100vw - 16px));
        background: rgba(15, 23, 42, 0.94);
        backdrop-filter: blur(18px);
        -webkit-backdrop-filter: blur(18px);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 18px;
        padding: 12px 14px;
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55);
        display: flex;
        flex-direction: column;
        gap: 9px;
    }

    .top-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
    }
    .title-wrap {
        flex: 1;
        min-width: 0;
        cursor: pointer;
    }
    .folder-sub {
        font-size: 11px;
        color: #f472b6;
        margin-bottom: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .title-text {
        font-size: 14px;
        font-weight: 600;
        line-height: 1.4;
        color: #f8fafc;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
    }
    .title-wrap:hover .title-text { color: #f472b6; }
    .top-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }
    .chip-btn {
        background: rgba(51, 65, 85, 0.72);
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.22);
        border-radius: 8px;
        padding: 5px 9px;
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.15s, opacity 0.15s;
    }
    .chip-btn:hover:not(:disabled) { background: rgba(71, 85, 105, 0.95); }
    .chip-btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .chip-btn.active { background: #be185d; border-color: #f472b6; color: #fff; }
    .chip-btn.scan-btn {
        background: rgba(14, 165, 233, 0.22);
        border-color: rgba(56, 189, 248, 0.5);
        color: #e0f2fe;
        font-weight: 600;
    }
    .chip-btn.scan-btn:hover:not(:disabled) { background: rgba(14, 165, 233, 0.4); }
    .chip-btn.scan-btn.active {
        background: #dc2626;
        border-color: #f87171;
        color: #fff;
    }
    .chip-btn.danger-btn {
        background: rgba(220, 38, 38, 0.22);
        border-color: rgba(248, 113, 113, 0.45);
        color: #fecaca;
    }
    .chip-btn.danger-btn:hover:not(:disabled) { background: rgba(220, 38, 38, 0.42); }

    .progress-row {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .time-label {
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        color: #cbd5e1;
        min-width: 42px;
    }
    .time-label.right { text-align: right; }
    input[type="range"].progress {
        -webkit-appearance: none;
        appearance: none;
        flex: 1;
        height: 8px;
        border-radius: 999px;
        background: linear-gradient(to right, #ec4899 0%, #8b5cf6 var(--pct, 0%), rgba(148, 163, 184, 0.3) var(--pct, 0%));
        outline: none;
        cursor: pointer;
    }
    input[type="range"].progress::-webkit-slider-thumb {
        -webkit-appearance: none;
        width: 18px; height: 18px;
        border-radius: 50%;
        background: #fff;
        border: 2px solid #ec4899;
        box-shadow: 0 2px 6px rgba(0,0,0,0.4);
    }

    .controls-row {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
    }
    .main-btns {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
        justify-content: center;
    }
    .ctrl-btn {
        background: rgba(51, 65, 85, 0.78);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 12px;
        height: 42px;
        padding: 0 12px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        transition: transform 0.1s, background 0.15s;
        user-select: none;
        -webkit-tap-highlight-color: transparent;
    }
    .ctrl-btn:active { transform: scale(0.94); }
    .ctrl-btn:hover { background: rgba(71, 85, 105, 0.95); }
    .ctrl-btn.seek {
        background: rgba(139, 92, 246, 0.25);
        border-color: rgba(167, 139, 250, 0.45);
        color: #ede9fe;
        min-width: 64px;
    }
    .ctrl-btn.seek:hover { background: rgba(139, 92, 246, 0.45); }
    .ctrl-btn.play {
        width: 48px; height: 48px;
        border-radius: 50%;
        background: linear-gradient(135deg, #ec4899, #8b5cf6);
        border: none;
        font-size: 18px;
        box-shadow: 0 4px 14px rgba(236, 72, 153, 0.4);
    }

    .sub-tools {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-top: 6px;
        border-top: 1px solid rgba(148, 163, 184, 0.14);
        flex-wrap: wrap;
    }
    .sub-left, .sub-right {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }
    .vol-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: #cbd5e1;
    }
    .vol-range {
        width: 74px;
        accent-color: #ec4899;
        cursor: pointer;
    }

    /* 超大標題列表抽屜 */
    .drawer-backdrop {
        pointer-events: none;
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.65);
        backdrop-filter: blur(4px);
        opacity: 0;
        transition: opacity 0.2s ease;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        z-index: 20;
    }
    .drawer-backdrop.open {
        pointer-events: auto;
        opacity: 1;
    }
    .drawer {
        width: min(860px, 98vw);
        height: min(90vh, 860px);
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.28);
        border-bottom: none;
        border-radius: 20px 20px 0 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        transform: translateY(30px);
        transition: transform 0.22s ease;
        box-shadow: 0 -10px 40px rgba(0, 0, 0, 0.65);
    }
    .drawer-backdrop.open .drawer { transform: translateY(0); }
    .drawer-header {
        padding: 12px 14px 10px;
        border-bottom: 1px solid rgba(148, 163, 184, 0.18);
        display: flex;
        flex-direction: column;
        gap: 8px;
        background: #1e293b;
        flex-shrink: 0;
    }
    .drawer-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .drawer-title { font-size: 15.5px; font-weight: 700; color: #f8fafc; }
    .drawer-count { font-size: 12px; color: #94a3b8; margin-left: 6px; font-weight: 400; }

    .drawer-main-tabs {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
        background: rgba(15, 23, 42, 0.65);
        padding: 4px;
        border-radius: 12px;
        border: 1px solid rgba(148, 163, 184, 0.18);
    }
    .main-tab-btn {
        padding: 7px 10px;
        border-radius: 8px;
        border: none;
        background: transparent;
        color: #94a3b8;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        transition: all 0.15s;
    }
    .main-tab-btn.active {
        background: linear-gradient(135deg, #ec4899, #8b5cf6);
        color: #ffffff;
        box-shadow: 0 3px 10px rgba(236, 72, 153, 0.32);
    }

    .drawer-player-pane {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        border-radius: 12px;
        background: rgba(15, 23, 42, 0.78);
        border: 1px solid rgba(148, 163, 184, 0.2);
    }
    .drawer-now-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .drawer-now-title {
        flex: 1;
        min-width: 0;
        font-size: 13px;
        font-weight: 600;
        color: #f8fafc;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .drawer-now-tools {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
    }
    .drawer-player-pane .ctrl-btn { height: 36px; padding: 0 10px; font-size: 13px; }
    .drawer-player-pane .ctrl-btn.seek { min-width: 56px; }
    .drawer-player-pane .ctrl-btn.play { width: 42px; height: 42px; font-size: 16px; }

    .drawer-library-pane {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .drawer-btns {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }
    .drawer-tabs { display: flex; gap: 6px; }
    .tab-btn {
        flex: 1;
        padding: 7px 10px;
        border-radius: 10px;
        border: 1px solid rgba(148, 163, 184, 0.22);
        background: rgba(15, 23, 42, 0.65);
        color: #cbd5e1;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.15s;
    }
    .tab-btn.active {
        background: linear-gradient(135deg, rgba(236, 72, 153, 0.32), rgba(139, 92, 246, 0.35));
        border-color: #f472b6;
        color: #ffffff;
    }

    .scan-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        padding: 8px 11px;
        border-radius: 10px;
        background: rgba(14, 165, 233, 0.15);
        border: 1px solid rgba(56, 189, 248, 0.35);
        font-size: 12.5px;
        color: #bae6fd;
    }
    .scan-bar-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
    }

    .search-wrap {
        position: relative;
        display: flex;
        align-items: center;
    }
    .search-input {
        width: 100%;
        background: #0f172a;
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 10px;
        padding: 9px 36px 9px 12px;
        color: #f8fafc;
        font-size: 14px;
        outline: none;
    }
    .search-input:focus { border-color: #ec4899; }
    .clear-search-btn {
        position: absolute;
        right: 8px;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: none;
        background: rgba(148, 163, 184, 0.25);
        color: #e2e8f0;
        font-size: 12px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .clear-search-btn:hover { background: rgba(236, 72, 153, 0.6); }

    /* 五大分類雙下拉選單 + 管理按鈕 */
    .cat-filter-row {
        display: grid;
        grid-template-columns: 1fr 1fr auto;
        gap: 6px;
        align-items: center;
    }
    .cat-select {
        width: 100%;
        min-width: 0;
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 9px;
        padding: 7px 8px;
        font-size: 13px;
        font-weight: 600;
        outline: none;
        cursor: pointer;
    }
    .cat-select:focus { border-color: #ec4899; }
    .cat-select:disabled { opacity: 0.45; cursor: not-allowed; }
    .manage-cat-btn {
        padding: 7px 10px;
        font-size: 12.5px;
        font-weight: 700;
        background: rgba(139, 92, 246, 0.25);
        border-color: rgba(167, 139, 250, 0.48);
        color: #ede9fe;
    }

    .search-hint {
        font-size: 12px;
        color: #f9a8d4;
        padding: 0 2px;
    }

    .list-container {
        flex: 1;
        overflow-y: auto;
        padding: 8px 10px 24px;
        -webkit-overflow-scrolling: touch;
    }
    .track-row {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 13px 14px;
        margin-bottom: 6px;
        border-radius: 12px;
        background: rgba(30, 41, 59, 0.55);
        border: 1px solid transparent;
        cursor: pointer;
        transition: background 0.15s, border-color 0.15s;
    }
    .track-row:hover { background: rgba(51, 65, 85, 0.78); }
    .track-row.active {
        background: rgba(236, 72, 153, 0.18);
        border-color: rgba(244, 114, 182, 0.65);
    }
    .track-num {
        font-size: 13px;
        font-weight: 700;
        color: #94a3b8;
        min-width: 28px;
        padding-top: 2px;
        text-align: center;
        flex-shrink: 0;
    }
    .track-row.active .track-num { color: #f472b6; }
    .track-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 3px;
    }
    .track-folder {
        font-size: 12px;
        color: #38bdf8;
        line-height: 1.35;
        word-break: break-word;
    }
    .track-title {
        font-size: 15px;
        line-height: 1.55;
        color: #f1f5f9;
        white-space: normal;
        word-break: break-word;
    }
    .track-row.active .track-title {
        color: #ffffff;
        font-weight: 600;
    }
    .empty-tip {
        text-align: center;
        color: #94a3b8;
        padding: 40px 18px;
        font-size: 14px;
        line-height: 1.8;
    }

    /* ==================== 小分類管理後台視窗 ==================== */
    .cat-mgr-backdrop {
        pointer-events: none;
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.78);
        backdrop-filter: blur(6px);
        opacity: 0;
        transition: opacity 0.2s ease;
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 40;
    }
    .cat-mgr-backdrop.open {
        pointer-events: auto;
        opacity: 1;
    }
    .cat-mgr-modal {
        width: min(740px, 98vw);
        height: min(86vh, 780px);
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid rgba(167, 139, 250, 0.45);
        border-radius: 18px;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.75);
    }
    .cat-mgr-head {
        padding: 12px 14px;
        background: #1e293b;
        border-bottom: 1px solid rgba(148, 163, 184, 0.2);
        display: flex;
        flex-direction: column;
        gap: 8px;
        flex-shrink: 0;
    }
    .cat-mgr-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .cat-mgr-tabs {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 5px;
    }
    .mgr-tab-btn {
        padding: 6px 4px;
        border-radius: 8px;
        border: 1px solid rgba(148, 163, 184, 0.22);
        background: rgba(15, 23, 42, 0.7);
        color: #cbd5e1;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .mgr-tab-btn.active {
        background: linear-gradient(135deg, #ec4899, #8b5cf6);
        border-color: transparent;
        color: #fff;
    }
    .cat-mgr-body {
        flex: 1;
        overflow-y: auto;
        padding: 10px 12px 24px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        -webkit-overflow-scrolling: touch;
    }
    .mgr-filter-bar {
        display: grid;
        grid-template-columns: 1fr 1.2fr;
        gap: 6px;
    }
    .mgr-filter-bar .search-input {
        padding: 7px 10px;
        font-size: 13px;
    }
    .mgr-batch-bar {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        padding: 7px 9px;
        border-radius: 10px;
        background: rgba(30, 41, 59, 0.85);
        border: 1px solid rgba(148, 163, 184, 0.2);
    }
    .mgr-move-select {
        width: auto;
        padding: 5px 8px;
        font-size: 12px;
    }
    .mgr-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .mgr-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 10px;
        border-radius: 10px;
        background: rgba(30, 41, 59, 0.6);
        border: 1px solid rgba(148, 163, 184, 0.14);
        flex-wrap: wrap;
    }
    .mgr-row.selected {
        background: rgba(236, 72, 153, 0.16);
        border-color: rgba(244, 114, 182, 0.6);
    }
    .mgr-chk {
        width: 17px;
        height: 17px;
        accent-color: #ec4899;
        cursor: pointer;
        flex-shrink: 0;
    }
    .mgr-icon-btn {
        background: transparent;
        border: 1px solid rgba(148, 163, 184, 0.22);
        border-radius: 7px;
        padding: 3px 6px;
        font-size: 12px;
        cursor: pointer;
        opacity: 0.45;
        flex-shrink: 0;
    }
    .mgr-icon-btn.active {
        opacity: 1;
        background: rgba(245, 158, 11, 0.22);
        border-color: rgba(251, 191, 36, 0.55);
    }
    .mgr-info {
        flex: 1;
        min-width: 140px;
        cursor: pointer;
    }
    .mgr-title-line {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }
    .mgr-grp-badge {
        font-size: 11px;
        padding: 2px 6px;
        border-radius: 6px;
        background: rgba(56, 189, 248, 0.16);
        color: #7dd3fc;
        font-weight: 700;
    }
    .mgr-term {
        font-size: 14px;
        font-weight: 700;
        color: #f8fafc;
        word-break: break-word;
    }
    .mgr-cnt {
        font-size: 12px;
        color: #94a3b8;
    }
    .mgr-tag {
        font-size: 10.5px;
        padding: 1px 6px;
        border-radius: 999px;
        font-weight: 700;
    }
    .mgr-tag.custom {
        background: rgba(16, 185, 129, 0.2);
        color: #6ee7b7;
    }
    .mgr-tag.alias {
        background: rgba(168, 85, 247, 0.22);
        color: #d8b4fe;
    }
    .mgr-row-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        margin-left: auto;
    }
    .mgr-row-move {
        width: auto;
        padding: 4px 6px;
        font-size: 12px;
    }
    .mgr-card {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border-radius: 12px;
        background: rgba(30, 41, 59, 0.65);
        border: 1px solid rgba(148, 163, 184, 0.18);
    }
    .mgr-field {
        display: flex;
        flex-direction: column;
        gap: 5px;
    }
    .mgr-field label {
        font-size: 12.5px;
        font-weight: 700;
        color: #cbd5e1;
    }
    .mgr-section-title {
        font-size: 13px;
        font-weight: 700;
        color: #f9a8d4;
        margin-top: 4px;
    }
    .mgr-textarea {
        width: 100%;
        min-height: 220px;
        background: #020617;
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 10px;
        padding: 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        resize: vertical;
    }

    @media (max-width: 560px) {
        .dock { padding: 10px; gap: 7px; border-radius: 14px; }
        .ctrl-btn { height: 40px; padding: 0 9px; font-size: 13px; }
        .ctrl-btn.seek { min-width: 56px; }
        .ctrl-btn.play { width: 44px; height: 44px; }
        .vol-wrap { display: none; }
        .track-title { font-size: 15px; }
        .cat-mgr-backdrop { align-items: flex-end; }
        .cat-mgr-modal { width: 99vw; height: 90vh; border-radius: 18px 18px 0 0; border-bottom: none; }
        .mgr-filter-bar { grid-template-columns: 1fr; }
    }
</style>

<div class="toast" id="toast"></div>

<div class="mini-pill hidden" id="miniPill" title="點擊展開自訂播放器">
    <button class="mini-play-btn" id="miniPlayBtn">▶</button>
    <div class="mini-title" id="miniTitle">ASMR 播放器</div>
</div>

<div class="dock" id="dock">
    <div class="top-row">
        <div class="title-wrap" id="titleWrap" title="點擊開啟完整大列表">
            <div class="folder-sub hidden" id="folderSubText"></div>
            <div class="title-text" id="titleText">等待音檔載入...</div>
        </div>
        <div class="top-actions">
            <button class="chip-btn" id="listBadge">📋 列表 (0)</button>
            <button class="chip-btn" id="minBtn" title="收合為小膠囊">⬇ 收合</button>
        </div>
    </div>

    <div class="progress-row">
        <span class="time-label" id="timeCur">00:00</span>
        <input type="range" class="progress" id="progress" min="0" max="1000" value="0">
        <span class="time-label right" id="timeDur">00:00</span>
    </div>

    <div class="controls-row">
        <div class="main-btns">
            <button class="ctrl-btn" id="prevBtn" title="上一首">⏮</button>
            <button class="ctrl-btn seek" id="back5Btn" title="倒退 5 秒 (鍵盤 ←)">⏪ -5s</button>
            <button class="ctrl-btn play" id="playBtn" title="播放 / 暫停 (空白鍵)">▶</button>
            <button class="ctrl-btn seek" id="fwd5Btn" title="快進 5 秒 (鍵盤 →)">+5s ⏩</button>
            <button class="ctrl-btn" id="nextBtn" title="下一首">⏭</button>
        </div>
    </div>

    <div class="sub-tools">
        <div class="sub-left">
            <button class="chip-btn scan-btn" id="scanDockBtn" title="掃描或從斷點繼續掃描子資料夾">📂 掃描子資料夾</button>
            <button class="chip-btn" id="speedBtn" title="切換播放倍速">1x</button>
            <button class="chip-btn" id="loopBtn" title="切換循環模式">🔁 列表</button>
            <button class="chip-btn" id="sleepBtn" title="設定睡眠自動暫停">🌙 定時</button>
            <button class="chip-btn" id="hideOrigBtn" title="隱藏或顯示網站原播放器">🙈 隱藏原版</button>
        </div>
        <div class="sub-right">
            <div class="vol-wrap">
                <span>🔊</span>
                <input type="range" class="vol-range" id="volRange" min="0" max="100" value="100">
            </div>
        </div>
    </div>
</div>

<div class="drawer-backdrop" id="drawerBackdrop">
    <div class="drawer" id="drawer">
        <div class="drawer-header">
            <div class="drawer-top">
                <div>
                    <span class="drawer-title">音檔播放列表</span>
                    <span class="drawer-count" id="drawerCount"></span>
                </div>
                <button class="chip-btn" id="closeDrawerBtn">✕ 關閉</button>
            </div>

            <div class="drawer-main-tabs">
                <button class="main-tab-btn" id="topTabPlayerBtn">🎵 播放器</button>
                <button class="main-tab-btn" id="topTabLibraryBtn">📂 清單與掃描</button>
            </div>

            <!-- 第 1 頁：播放器控制 -->
            <div class="drawer-player-pane" id="drawerPlayerPane">
                <div class="drawer-now-row">
                    <div class="drawer-now-title" id="drawerNowTitle">等待音檔載入...</div>
                    <div class="drawer-now-tools">
                        <button class="chip-btn" id="drawerSpeedBtn" title="切換播放倍速">1x</button>
                        <button class="chip-btn" id="drawerLoopBtn" title="切換循環模式">🔁 列表</button>
                    </div>
                </div>
                <div class="progress-row">
                    <span class="time-label" id="drawerTimeCur">00:00</span>
                    <input type="range" class="progress" id="drawerProgress" min="0" max="1000" value="0">
                    <span class="time-label right" id="drawerTimeDur">00:00</span>
                </div>
                <div class="controls-row">
                    <div class="main-btns">
                        <button class="ctrl-btn" id="drawerPrevBtn" title="上一首">⏮</button>
                        <button class="ctrl-btn seek" id="drawerBack5Btn" title="倒退 5 秒">⏪ -5s</button>
                        <button class="ctrl-btn play" id="drawerPlayBtn" title="播放 / 暫停">▶</button>
                        <button class="ctrl-btn seek" id="drawerFwd5Btn" title="快進 5 秒">+5s ⏩</button>
                        <button class="ctrl-btn" id="drawerNextBtn" title="下一首">⏭</button>
                    </div>
                </div>
            </div>

            <!-- 第 2 頁：清單與子資料夾掃描 -->
            <div class="drawer-library-pane hidden" id="drawerLibraryPane">
                <div class="drawer-tabs">
                    <button class="tab-btn" id="tabPageBtn">📄 本頁 (0)</button>
                    <button class="tab-btn" id="tabDeepBtn">📂 子資料夾庫 (0)</button>
                </div>

                <div class="drawer-btns">
                    <button class="chip-btn scan-btn" id="scanDrawerBtn">📂 掃描子資料夾</button>
                    <button class="chip-btn" id="rescanBtn" title="重掃目前這一頁">🔄 掃本頁</button>
                    <button class="chip-btn" id="pickBtn" title="手動點擊網頁上的任一曲目來綁定本頁清單">🎯 手動定位</button>
                </div>

                <div class="scan-bar hidden" id="scanBar">
                    <span id="scanStatusText">準備掃描...</span>
                    <div class="scan-bar-actions">
                        <button class="chip-btn scan-btn active hidden" id="stopScanBtn">⏹ 停止並記錄</button>
                        <button class="chip-btn scan-btn hidden" id="resumeScanBtn">▶ 繼續掃描</button>
                        <button class="chip-btn hidden" id="restartScanBtn" title="從目前所在目錄重新掃描（保留不重複曲目）">🔄 掃目前目錄</button>
                        <button class="chip-btn danger-btn hidden" id="clearDeepBtn" title="清空已儲存的子資料夾列表與斷點">🗑 清空庫</button>
                    </div>
                </div>
            </div>

            <div class="search-wrap">
                <input type="text" class="search-input" id="searchInput" placeholder="搜尋曲目標題或資料夾（支援空白多關鍵字，依相關度連播）...">
                <button class="clear-search-btn hidden" id="clearSearchBtn" title="清除搜尋">✕</button>
            </div>

            <div class="cat-filter-row">
                <select class="cat-select" id="catGroupSelect">
                    <option value="">📂 全部分類</option>
                </select>
                <select class="cat-select" id="catSubSelect" disabled>
                    <option value="">🏷️ 請先選大分類</option>
                </select>
                <button type="button" class="chip-btn manage-cat-btn" id="manageCatBtn" title="編輯、改名、合併、新增或刪除小分類">⚙️ 管理</button>
            </div>

            <div class="search-hint hidden" id="searchHint"></div>
        </div>
        <div class="list-container" id="listContainer"></div>
    </div>
</div>

<!-- 小分類管理後台彈窗 -->
<div class="cat-mgr-backdrop" id="catMgrBackdrop">
    <div class="cat-mgr-modal">
        <div class="cat-mgr-head">
            <div class="cat-mgr-top">
                <span class="drawer-title">⚙️ 小分類管理後台</span>
                <button type="button" class="chip-btn" id="closeCatMgrBtn">✕ 完成並返回</button>
            </div>
            <div class="cat-mgr-tabs">
                <button type="button" class="mgr-tab-btn active" id="mgrTabListBtn" data-mgr-tab="list">📋 分類列表</button>
                <button type="button" class="mgr-tab-btn" id="mgrTabAddBtn" data-mgr-tab="add">➕ 新增分類</button>
                <button type="button" class="mgr-tab-btn" id="mgrTabTrashBtn" data-mgr-tab="trash">🗑️ 回收桶 (0)</button>
                <button type="button" class="mgr-tab-btn" id="mgrTabBackupBtn" data-mgr-tab="backup">💾 備份/還原</button>
            </div>
        </div>
        <div class="cat-mgr-body" id="catMgrBody"></div>
    </div>
</div>
        `;

        const $ = id => shadow.getElementById(id);
        ui = {
            toast: $('toast'),
            miniPill: $('miniPill'),
            miniPlayBtn: $('miniPlayBtn'),
            miniTitle: $('miniTitle'),
            dock: $('dock'),
            titleWrap: $('titleWrap'),
            folderSubText: $('folderSubText'),
            titleText: $('titleText'),
            listBadge: $('listBadge'),
            minBtn: $('minBtn'),
            timeCur: $('timeCur'),
            timeDur: $('timeDur'),
            progress: $('progress'),
            prevBtn: $('prevBtn'),
            back5Btn: $('back5Btn'),
            playBtn: $('playBtn'),
            fwd5Btn: $('fwd5Btn'),
            nextBtn: $('nextBtn'),
            scanDockBtn: $('scanDockBtn'),
            scanDrawerBtn: $('scanDrawerBtn'),
            topTabPlayerBtn: $('topTabPlayerBtn'),
            topTabLibraryBtn: $('topTabLibraryBtn'),
            drawerPlayerPane: $('drawerPlayerPane'),
            drawerLibraryPane: $('drawerLibraryPane'),
            drawerNowTitle: $('drawerNowTitle'),
            drawerSpeedBtn: $('drawerSpeedBtn'),
            drawerLoopBtn: $('drawerLoopBtn'),
            drawerTimeCur: $('drawerTimeCur'),
            drawerTimeDur: $('drawerTimeDur'),
            drawerProgress: $('drawerProgress'),
            drawerPrevBtn: $('drawerPrevBtn'),
            drawerBack5Btn: $('drawerBack5Btn'),
            drawerPlayBtn: $('drawerPlayBtn'),
            drawerFwd5Btn: $('drawerFwd5Btn'),
            drawerNextBtn: $('drawerNextBtn'),
            tabPageBtn: $('tabPageBtn'),
            tabDeepBtn: $('tabDeepBtn'),
            scanBar: $('scanBar'),
            scanStatusText: $('scanStatusText'),
            stopScanBtn: $('stopScanBtn'),
            resumeScanBtn: $('resumeScanBtn'),
            restartScanBtn: $('restartScanBtn'),
            clearDeepBtn: $('clearDeepBtn'),
            speedBtn: $('speedBtn'),
            loopBtn: $('loopBtn'),
            sleepBtn: $('sleepBtn'),
            hideOrigBtn: $('hideOrigBtn'),
            volRange: $('volRange'),
            drawerBackdrop: $('drawerBackdrop'),
            drawerCount: $('drawerCount'),
            rescanBtn: $('rescanBtn'),
            pickBtn: $('pickBtn'),
            closeDrawerBtn: $('closeDrawerBtn'),
            searchInput: $('searchInput'),
            clearSearchBtn: $('clearSearchBtn'),
            catGroupSelect: $('catGroupSelect'),
            catSubSelect: $('catSubSelect'),
            manageCatBtn: $('manageCatBtn'),
            catMgrBackdrop: $('catMgrBackdrop'),
            closeCatMgrBtn: $('closeCatMgrBtn'),
            mgrTabListBtn: $('mgrTabListBtn'),
            mgrTabAddBtn: $('mgrTabAddBtn'),
            mgrTabTrashBtn: $('mgrTabTrashBtn'),
            mgrTabBackupBtn: $('mgrTabBackupBtn'),
            catMgrBody: $('catMgrBody'),
            searchHint: $('searchHint'),
            listContainer: $('listContainer')
        };

        const loopLabels = { list: '🔁 列表', single: '🔂 單曲', none: '➡️ 單次' };
        ui.speedBtn.textContent = `${cfg.playbackRate}x`;
        ui.drawerSpeedBtn.textContent = `${cfg.playbackRate}x`;
        ui.loopBtn.textContent = loopLabels[cfg.loopMode] || '🔁 列表';
        ui.drawerLoopBtn.textContent = loopLabels[cfg.loopMode] || '🔁 列表';
        setMinimized(cfg.minimized);
        setDrawerTopTab(drawerTopTab);
        applyHideOriginal();

        ui.playBtn.addEventListener('click', togglePlay);
        ui.drawerPlayBtn.addEventListener('click', togglePlay);
        ui.miniPlayBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePlay();
        });
        ui.miniPill.addEventListener('click', () => setMinimized(false));
        ui.minBtn.addEventListener('click', () => setMinimized(true));

        ui.back5Btn.addEventListener('click', () => seekBy(-5));
        ui.fwd5Btn.addEventListener('click', () => seekBy(5));
        ui.prevBtn.addEventListener('click', playPrev);
        ui.nextBtn.addEventListener('click', playNext);

        ui.drawerBack5Btn.addEventListener('click', () => seekBy(-5));
        ui.drawerFwd5Btn.addEventListener('click', () => seekBy(5));
        ui.drawerPrevBtn.addEventListener('click', playPrev);
        ui.drawerNextBtn.addEventListener('click', playNext);
        ui.drawerSpeedBtn.addEventListener('click', cycleSpeed);
        ui.drawerLoopBtn.addEventListener('click', cycleLoopMode);

        ui.topTabPlayerBtn.addEventListener('click', () => setDrawerTopTab('player'));
        ui.topTabLibraryBtn.addEventListener('click', () => setDrawerTopTab('library'));

        ui.scanDockBtn.addEventListener('click', handlePrimaryScanButtonClick);
        ui.scanDrawerBtn.addEventListener('click', handlePrimaryScanButtonClick);
        ui.stopScanBtn.addEventListener('click', stopSubfolderScan);
        ui.resumeScanBtn.addEventListener('click', () => startSubfolderScan({ resume: true }));
        ui.restartScanBtn.addEventListener('click', () => startSubfolderScan({ resume: false, clearExisting: false }));
        ui.clearDeepBtn.addEventListener('click', clearDeepLibrary);

        ui.tabPageBtn.addEventListener('click', () => setListMode('page', true));
        ui.tabDeepBtn.addEventListener('click', () => setListMode('deep', true));

        ui.speedBtn.addEventListener('click', cycleSpeed);
        ui.loopBtn.addEventListener('click', cycleLoopMode);
        ui.sleepBtn.addEventListener('click', cycleSleepTimer);
        ui.hideOrigBtn.addEventListener('click', () => {
            cfg.hideOriginal = !cfg.hideOriginal;
            saveConfig();
            applyHideOriginal();
        });

        ui.listBadge.addEventListener('click', () => toggleDrawer(true));
        ui.titleWrap.addEventListener('click', () => toggleDrawer(true));
        ui.closeDrawerBtn.addEventListener('click', () => toggleDrawer(false));
        ui.drawerBackdrop.addEventListener('click', (e) => {
            if (e.target === ui.drawerBackdrop) toggleDrawer(false);
        });
        ui.rescanBtn.addEventListener('click', () => {
            cfg.customListSelector = '';
            saveConfig();
            setListMode('page', false);
            scanPagePlaylist();
            showToast(`已重掃目前頁面，共 ${pagePlaylist.length} 筆`);
        });
        ui.pickBtn.addEventListener('click', startPickListMode);

        ui.searchInput.addEventListener('input', () => {
            const kw = getLiveSearchKeyword();
            if (!kw && !selectedCatGroup && searchPlayQueue) {
                clearSearchPlayQueue();
            }
            renderPlaylistUI();
        });

        ui.clearSearchBtn.addEventListener('click', () => {
            ui.searchInput.value = '';
            clearSearchPlayQueue();
            renderPlaylistUI();
            ui.searchInput.focus();
        });

        ui.catGroupSelect.addEventListener('change', () => {
            selectedCatGroup = ui.catGroupSelect.value;
            selectedCatSub = '';
            clearSearchPlayQueue();
            renderPlaylistUI();
        });

        ui.catSubSelect.addEventListener('change', () => {
            selectedCatSub = ui.catSubSelect.value;
            clearSearchPlayQueue();
            renderPlaylistUI();
        });

        // 管理後台事件綁定
        ui.manageCatBtn.addEventListener('click', () => openCategoryManager('list'));
        ui.closeCatMgrBtn.addEventListener('click', closeCategoryManager);
        ui.catMgrBackdrop.addEventListener('click', (e) => {
            if (e.target === ui.catMgrBackdrop) closeCategoryManager();
        });
        [ui.mgrTabListBtn, ui.mgrTabAddBtn, ui.mgrTabTrashBtn, ui.mgrTabBackupBtn].forEach(btn => {
            btn.addEventListener('click', () => {
                mgrTab = btn.dataset.mgrTab;
                renderCategoryManager();
            });
        });

        const bindProgressBar = (barEl) => {
            barEl.addEventListener('pointerdown', () => { isSeeking = true; });
            barEl.addEventListener('input', () => {
                const pct = barEl.value / 10;
                ui.progress.value = barEl.value;
                ui.progress.style.setProperty('--pct', `${pct}%`);
                ui.drawerProgress.value = barEl.value;
                ui.drawerProgress.style.setProperty('--pct', `${pct}%`);
                if (currentMedia && isFinite(currentMedia.duration)) {
                    const previewStr = formatTime((barEl.value / 1000) * currentMedia.duration);
                    ui.timeCur.textContent = previewStr;
                    ui.drawerTimeCur.textContent = previewStr;
                }
            });
            const finishSeek = () => {
                if (currentMedia && isFinite(currentMedia.duration)) {
                    currentMedia.currentTime = (barEl.value / 1000) * currentMedia.duration;
                }
                isSeeking = false;
            };
            barEl.addEventListener('change', finishSeek);
            barEl.addEventListener('pointerup', finishSeek);
        };
        bindProgressBar(ui.progress);
        bindProgressBar(ui.drawerProgress);

        ui.volRange.addEventListener('input', () => {
            if (!currentMedia) findExistingMedia();
            if (!currentMedia) return;
            const v = ui.volRange.value / 100;
            currentMedia.volume = v;
            currentMedia.muted = v === 0;
        });

        window.addEventListener('keydown', (e) => {
            const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select' || (document.activeElement && document.activeElement.isContentEditable)) {
                return;
            }
            if (e.key === 'Escape' && ui.catMgrBackdrop && ui.catMgrBackdrop.classList.contains('open')) {
                closeCategoryManager();
                return;
            }
            if (e.key === 'ArrowLeft') {
                e.preventDefault();
                seekBy(-5);
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                seekBy(5);
            } else if (e.code === 'Space' && currentMedia) {
                e.preventDefault();
                togglePlay();
            }
        });

        updateScanControlsUI();
    }

    // ==========================================
    // 8. 啟動與頁面變動監聽
    // ==========================================
    function boot() {
        mountUI();
        findExistingMedia();
        scanPagePlaylist();

        if (pagePlaylist.length === 0 && (deepPlaylist.length > 0 || hasPendingCheckpoint())) {
            setListMode('deep', true);
        } else {
            setListMode(listMode, true);
        }

        let debounceTimer = null;
        const observer = new MutationObserver(() => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                findExistingMedia();
                if (isScanning) return;

                if (location.href !== lastUrl) {
                    lastUrl = location.href;
                    scanPagePlaylist();
                } else {
                    if (pagePlaylist.length === 0) scanPagePlaylist();
                    else syncCurrentTrackHighlight();
                }
            }, 400);
        });
        observer.observe(document.body, { childList: true, subtree: true });

        setInterval(() => {
            if (!currentMedia) findExistingMedia();
            if (!isScanning && location.href !== lastUrl) {
                lastUrl = location.href;
                scanPagePlaylist();
            }
        }, 1800);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
