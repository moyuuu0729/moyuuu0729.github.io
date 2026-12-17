/**
 * 德州撲克網站設定檔 (config.js)
 * ---------------------------------------------------------
 * 1. 本檔案開箱即用！不填寫 Firebase 也能直接以「單機完整模式」運作
 *    （所有資料自動儲存於瀏覽器 localStorage）。
 * 2. 若要開啟「跨裝置多人連線房間、全服即時排行榜、全服管理員公告」，
 *    請至 https://console.firebase.google.com/ 建立免費專案，
 *    開啟 Firestore Database 與匿名登入 (Anonymous Auth)，
 *    並將網頁應用程式的設定貼到下方 firebaseConfig 即可自動啟用！
 */
window.POKER_SITE_CONFIG = {
  // 網站標題
  siteTitle: "皇家德州撲克 | Royal Texas Hold'em",

  // 預設管理員後台密碼（登入後亦可在後台隨時修改）
  defaultAdminPassword: "admin888",

  // 預設遊戲經濟參數（管理員可在後台覆寫）
  defaults: {
    startingChips: 1000,        // 新玩家初始籌碼
    bankHourlyRate: 0.01,       // 銀行每小時利率 (0.01 = 1%)
    turnSeconds: 20,            // 每回合思考倒數秒數
    minigameMultiplier: 1.0,    // 小遊戲獎勵倍率
    announcement: "歡迎來到皇家德州撲克！支援單機 AI 與多人連線房間，銀行每小時享 1% 複利生息！"
  },

  // 【選填】Firebase 設定：填入您的專案金鑰即可自動啟用跨裝置多人連線與全服排行榜
  // 若維持空字串 ""，系統將自動使用本機模式運作
  firebaseConfig: {
    apiKey: "AIzaSyBuRV-5CRme2dkLo6UXSEe9MWDGTAsRols",
    authDomain: "mingtw0729.firebaseapp.com",
    projectId: "mingtw0729",
    storageBucket: "mingtw0729.firebasestorage.app",
    messagingSenderId: "205639212450",
    appId: "1:205639212450:web:1944829428e6cf6158e6fb"
  }
};