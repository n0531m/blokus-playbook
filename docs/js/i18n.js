// Bilingual (English / Japanese) translation module for Blokus AR Coach

const STORAGE_KEY = 'blokus_ar_lang';

export const DICT = {
  en: {
    pageTitle: 'Blokus AR Coach — Camera Move Advisor',
    langToggleLabel: 'JA',
    langToggleAria: 'Switch language to Japanese',
    statusLoading: 'Loading WASM…',
    statusLive: 'Live AR',
    statusFrozen: 'Frozen',
    statusDemo: 'Demo Mode',
    statusPhoto: 'Photo Mode',
    statusError: 'WASM Error',

    colorPickerAria: 'Choose your Blokus color',
    colors: ['Blue', 'Yellow', 'Red', 'Green'],
    playAs: (c) => `Play as ${c}`,
    settingsAria: 'Camera and calibration settings',

    // Bottom dock
    dockCamera: 'Camera',
    dockDemo: 'Demo',
    dockSuggest: 'Suggest Move',
    dockFreezeDeep: 'Freeze & Deep',
    dockResumeLive: 'Resume Live',
    dockRescan: 'Re-Scan',
    dockEdit: 'Edit',
    dockPieces: 'Pieces',

    // Suggestion card
    applyBtn: 'Apply',
    moveTitle: (name, size) => `${name} · ${size} sq`,
    engineMcts: (sims, ms) => `RL-MCTS ${sims} (${ms}ms)`,
    engineMlp: (ms) => `RL-MLP (${ms}ms)`,
    moveStats: (legal, remSq) => `${legal} legal · ${remSq} sq left`,
    noLegalTitle: (color) => `No legal moves for ${color}`,
    noLegalHint: 'Adjust the corner handles, color sensitivity, or tap Edit to fix misread cells.',
    noLegalStats: '0 legal',
    rankTab: (n, name) => (name ? `#${n} ${name}` : `#${n}`),

    // Pieces modal
    piecesTitle: 'Your Remaining Pieces',
    piecesSub: (color) => `${color} — tap any piece to toggle Remaining / Placed.`,
    btnResetOverrides: 'Use Auto-Detected',
    btnDone: 'Done',
    closeAria: 'Close dialog',

    // Settings modal
    settingsTitle: 'AR & Engine Settings',
    settingsSub: 'Align the 4 corner handles with the physical Blokus grid.',
    settingLanguage: 'Language / 言語',
    settingSource: 'Board Input Source',
    srcCamera: 'Rear Camera',
    srcPhoto: 'Upload Photo',
    srcDemo: 'Demo Board',
    settingDepth: 'WebAssembly AI Depth',
    optDeep96: 'Deep RL-MCTS (96 sims)',
    optBal48: 'Balanced RL-MCTS (48 sims)',
    optFast0: 'Instant RL-MLP (Live)',
    settingSat: 'Color Detection Sensitivity',
    settingSatHint: 'Lower if colored tiles look faded; raise if empty white squares are misread as colored.',
    chkLiveScan: 'Continuous live AR scanning while camera is active',
    chkShowDots: 'Show detected cell color dots on grid',
    settingControls: 'Board Controls',
    btnResetQuad: 'Reset Quad',
    btnClearBoard: 'Clear Board',
    linkPlaybook: 'Read Playbook',
    btnClose: 'Close',

    // Toasts
    toastInit: 'Tap Camera to scan a real board, or pick your color above.',
    toastCameraHint: 'Drag the 4 corners onto the physical Blokus board.',
    toastCameraUnavailable: 'Camera unavailable in this browser. Try Upload Photo or Demo Board.',
    toastCameraDenied: 'Camera permission denied or unavailable. Using Demo Board.',
    toastFrozen: 'Frame locked with deep RL-MCTS suggestion. Tap Edit to tweak any cell.',
    toastEditOn: 'Edit Mode: tap any square on the board to cycle its color.',
    toastEditOff: 'Exited Edit Mode.',
    toastApplied: (name, color) => `Applied ${name} for ${color}.`,
    toastPhotoHint: 'Align the 4 corners with the board in your photo.',
    toastCleared: 'Board cleared.',
    toastAnomaly: (reason) => `Scan notice: ${reason}. Tap Edit to fix.`,
    toastWasmError: (msg) => `Failed to load WebAssembly engine: ${msg}`,
  },

  ja: {
    pageTitle: 'Blokus AR コーチ — カメラ手筋アドバイザー',
    langToggleLabel: 'EN',
    langToggleAria: 'Switch language to English',
    statusLoading: 'WASM読込中…',
    statusLive: 'ライブAR',
    statusFrozen: '一時停止',
    statusDemo: 'デモ盤面',
    statusPhoto: '写真モード',
    statusError: 'WASMエラー',

    colorPickerAria: '自分の色を選択',
    colors: ['青', '黄', '赤', '緑'],
    playAs: (c) => `${c}でプレイ`,
    settingsAria: 'カメラとAI設定',

    // Bottom dock
    dockCamera: 'カメラ',
    dockDemo: 'デモ',
    dockSuggest: '手を提案',
    dockFreezeDeep: '固定・解析',
    dockResumeLive: 'ライブ再開',
    dockRescan: '再スキャン',
    dockEdit: '修正',
    dockPieces: 'ピース',

    // Suggestion card
    applyBtn: '確定',
    moveTitle: (name, size) => `${name} · ${size}マス`,
    engineMcts: (sims, ms) => `RL-MCTS ${sims} (${ms}ms)`,
    engineMlp: (ms) => `RL-MLP (${ms}ms)`,
    moveStats: (legal, remSq) => `合法手 ${legal} · 残 ${remSq}マス`,
    noLegalTitle: (color) => `${color}の合法手がありません`,
    noLegalHint: '4隅の枠や色感度を調整するか、「修正」から誤検出マスをタップしてください。',
    noLegalStats: '合法手 0',
    rankTab: (n, name) => (name ? `#${n} ${name}` : `#${n}`),

    // Pieces modal
    piecesTitle: '残りのピース一覧',
    piecesSub: (color) => `${color} — タップで「残り／配置済」を切り替えられます。`,
    btnResetOverrides: '自動検出に戻す',
    btnDone: '完了',
    closeAria: '閉じる',

    // Settings modal
    settingsTitle: 'AR・AI設定',
    settingsSub: '4隅のハンドルを実物ボードの角に合わせてください。',
    settingLanguage: 'Language / 言語',
    settingSource: '盤面の入力ソース',
    srcCamera: '背面カメラ',
    srcPhoto: '写真を選択',
    srcDemo: 'デモ盤面',
    settingDepth: 'WebAssembly AI 探索深度',
    optDeep96: '高精度 RL-MCTS (96回)',
    optBal48: '標準 RL-MCTS (48回)',
    optFast0: '高速 RL-MLP (ライブ)',
    settingSat: '色検出の感度',
    settingSatHint: '色が薄い場合は下げ、白マスが誤検出される場合は上げてください。',
    chkLiveScan: 'カメラ起動中はライブARスキャンを継続',
    chkShowDots: '検出したマスの色ドットを表示',
    settingControls: '盤面操作',
    btnResetQuad: '枠をリセット',
    btnClearBoard: '盤面をクリア',
    linkPlaybook: '攻略ガイドを見る',
    btnClose: '閉じる',

    // Toasts
    toastInit: '「カメラ」で実物ボードを撮影するか、上で自分の色を選んでください。',
    toastCameraHint: '4隅のハンドルをボードの角にドラッグして合わせてください。',
    toastCameraUnavailable: 'このブラウザではカメラを利用できません。写真選択またはデモをお試しください。',
    toastCameraDenied: 'カメラ許可が拒否されたか利用できません。デモ盤面を表示します。',
    toastFrozen: '映像を固定し高精度解析しました。「修正」でマスの微調整が可能です。',
    toastEditOn: '修正モード：盤面のマスをタップして色を切り替えます。',
    toastEditOff: '修正モードを終了しました。',
    toastApplied: (name, color) => `${color}に ${name} を適用しました。`,
    toastPhotoHint: '写真内のボード4隅にハンドルを合わせてください。',
    toastCleared: '盤面をクリアしました。',
    toastAnomaly: (reason) => `検出注意: ${reason}。「修正」から補正できます。`,
    toastWasmError: (msg) => `WebAssemblyエンジンの読み込みに失敗しました: ${msg}`,
  },
};

export function detectInitialLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ja') return saved;
  } catch {
    // Ignore storage access errors in private browsing
  }
  const navLang = (navigator.language || '').toLowerCase();
  return navLang.startsWith('ja') ? 'ja' : 'en';
}

export function saveLang(lang) {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // Ignore storage errors
  }
}

// Translate deterministic reason strings emitted by compiled WASM coach
export function translateReason(reason, lang) {
  if (lang !== 'ja') return reason;
  if (reason === 'Full clear +20 bonus') return '全ピース配置 +20ボーナス！';
  if (reason === 'Clears final piece (+15)') return '全ピース配置 (+15ボーナス)';
  if (reason === 'Sprints toward center') return '中央へ素早く展開';
  if (reason === 'Dumps high-trap 2x2 O4') return '詰まりやすい2×2 (O4) を消化';
  if (reason === 'Chokes enemy frontier') return '相手の展開ルートを圧迫';

  let m;
  if ((m = reason.match(/^Offloads bulky (\w+)$/))) return `かさばる ${m[1]} を先に消化`;
  if ((m = reason.match(/^\+(\d+) open corners$/))) return `角が +${m[1]} 増加`;
  if ((m = reason.match(/^(\d+) spacious corners$/))) return `広い角を ${m[1]} 箇所確保`;
  if ((m = reason.match(/^Steals (\d+) enemy corners?$/))) return `相手の角を ${m[1]} 箇所ブロック`;
  if ((m = reason.match(/^Places (\d+)-sq (\w+)$/))) return `${m[1]}マス ${m[2]} を配置`;
  return reason;
}

// Translate deterministic scan anomaly notices emitted by WASM
export function translateAnomaly(reason, lang) {
  if (lang !== 'ja') return reason;
  let m;
  if ((m = reason.match(/^Duplicate (\w+) detected$/))) return `${m[1]} が重複検出されました`;
  if ((m = reason.match(/^Unrecognized (\d+)-cell shape$/))) return `${m[1]}マスの不明な形を検出`;
  return reason;
}
