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
    emptyName: 'Empty',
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

    // Edit Brush Toolbar
    editBrushAria: 'Paint brush color',
    brushErase: 'Erase',
    editDone: 'Done',

    // Calibration Banner
    calibStepPrompt: (step, total, targetName) => `Tap 1 ${targetName} square (${step}/${total})`,
    calibSkip: 'Skip',
    calibCancel: 'Cancel',

    // Suggestion card
    applyBtn: 'Apply',
    thinkingTag: 'Thinking…',
    moveTitle: (name, size) => `${name} · ${size} sq`,
    engineMcts: (sims, ms) => `RL-MCTS ${sims} (${ms}ms)`,
    engineMlp: (ms) => `RL-MLP (${ms}ms)`,
    engineMctsProgress: (done, target) => `RL-MCTS ${done}/${target}…`,
    engineCloudMcts: (sims, ms) => `Cloud MCTS ${sims} (${ms}ms)`,
    engineCloudMctsProgress: (done, target) => `Cloud MCTS ${done}/${target}…`,
    moveStats: (legal, remSq) => `${legal} legal · ${remSq} sq left`,
    noLegalTitle: (color) => `No legal moves for ${color}`,
    noLegalHint: 'Adjust the corner handles, color sensitivity, or tap Edit to fix misread cells.',
    noLegalStats: '0 legal',
    rankTab: (n, name) => (name ? `#${n} ${name}` : `#${n}`),

    // Pieces modal
    piecesTitle: 'Your Remaining Pieces',
    piecesSub: (color) => `${color} — tap any piece to toggle Remaining / Placed.`,
    btnScanSpread: 'Scan Spread Pieces',
    scanSpreadHint: 'Spread remaining pieces flat (not overlapping), then snap a photo.',
    btnResetOverrides: 'Use Auto-Detected',
    btnDone: 'Done',
    closeAria: 'Close dialog',

    // Settings modal
    settingsTitle: 'AR & Engine Settings',
    settingsSub: 'Align the 4 corner handles with the physical Blokus grid.',
    settingLanguage: 'Language / 言語',
    settingMode: 'Game Mode',
    mode4p: '4-Player FFA',
    mode2p: '2-Player (2 Colors)',
    mode2pHint: (pA, pB) => `Team Mode: protects partner color (${pA} + ${pB}).`,
    settingSource: 'Board Input Source',
    srcCamera: 'Rear Camera',
    srcPhoto: 'Upload Photo',
    srcDemo: 'Demo Board',
    settingDepth: 'WebAssembly AI Depth',
    optCloud512: 'Cloud Ultra RL-MCTS (512 sims)',
    optDeep96: 'Deep RL-MCTS (96 sims)',
    optBal48: 'Balanced RL-MCTS (48 sims)',
    optFast0: 'Instant RL-MLP (Live)',
    chkCloudAi: 'Boost deep search with Cloud Run native C++ engine',
    cloudStatusReady: 'Cloud Run native C++ engine connected.',
    cloudStatusOffline: 'Offline / local WebAssembly only.',
    settingSat: 'Color Detection Sensitivity',
    settingSatHint: 'Lower if colored tiles look faded; raise if empty white squares are misread as colored.',
    settingCalib: 'Color Calibration (Lab)',
    btnCalibrate: 'Calibrate Colors',
    btnResetCalib: 'Reset Calibration',
    calibStatusDefault: 'Using automatic white-balance matching.',
    calibStatusActive: 'Custom 5-color lighting profile active.',
    chkAutoTrack: 'Auto-adjust 4 corners to follow the board in camera view',
    chkLiveScan: 'Continuous live AR scanning while camera is active',
    chkShowDots: 'Overlay detected pieces on live AR board',
    chkAutoAdvance: 'Detect each placed piece and auto-advance to the next player',
    undoBtn: 'Undo',
    undoAria: 'Undo last detected move',
    toastMoveDetected: (color, piece, next) => `${color} played ${piece} — ${next} to move.`,
    toastMoveDetectedEnd: (color, piece) => `${color} played ${piece} — no player has a legal move left.`,
    toastIllegalMove: (color, piece, why) => `Illegal ${color} ${piece}: ${why}. Tap Undo or Edit to fix.`,
    toastUndone: (color) => `Undid last move — ${color} to move.`,
    settingFixture: 'Vision Benchmark',
    btnExportFixture: 'Save Test Fixture',
    settingFixtureHint: 'Fix any misread cells in Edit mode first, then save the photo, corners and corrected grid for tests/fixtures/photos/.',
    toastFixtureSaved: (name) => `Saved ${name}.png + .json — add them to tests/fixtures/photos/.`,
    toastFixtureNoMedia: 'Open the camera or a photo and set the board corners first.',
    toastNothingToUndo: 'Nothing to undo yet.',
    viol_multiple_pieces: ({ n }) => `${n} new cells are not one connected piece`,
    viol_unknown_shape: ({ size }) => `${size}-cell shape is not a Blokus piece`,
    viol_piece_already_used: ({ piece }) => `${piece} was already played`,
    viol_edge_contact: () => 'touches its own color along an edge',
    viol_no_corner_contact: () => 'does not touch its own color at a corner',
    viol_not_on_start_corner: () => 'first piece must cover a board corner',
    trackLocked: 'Auto-Track · Locked',
    trackSearching: 'Auto-Track · Finding board…',
    trackManual: 'Manual · Tap to Auto-Track',
    trackMotion: 'Motion · Holding AR…',
    settingControls: 'Board Controls',
    btnAutoSnap: 'Auto-Snap Board',
    btnResetQuad: 'Reset Quad',
    btnClearBoard: 'Clear Board',
    linkPlaybook: 'Read Playbook',
    btnClose: 'Close',

    // Toasts
    toastInit: 'Tap Camera to scan a real board, or pick your color above.',
    toastCameraHint: 'Point at the board — AR overlay and 4 corners auto-follow as you move.',
    toastCameraUnavailable: 'Camera unavailable in this browser. Try Upload Photo or Demo Board.',
    toastCameraDenied: 'Camera permission denied or unavailable. Using Demo Board.',
    toastFrozen: 'Frame locked with deep RL-MCTS suggestion. Tap Edit to paint any cell.',
    toastEditOn: 'Brush Edit: pick a color and tap or drag on the board.',
    toastEditOff: 'Exited Edit Mode.',
    toastApplied: (name, color) => `Applied ${name} for ${color}.`,
    toastPhotoHint: 'Align the 4 corners with the board in your photo.',
    toastAutoSnapped: 'Board corners snapped automatically!',
    toastAutoSnapFailed: 'Could not detect clear board edges. Drag the 4 corners manually.',
    toastAutoSnapDemo: 'Auto-Snap works on a live camera frame or uploaded photo.',
    toastTrackAutoOn: 'Auto-Track resumed — 4 corners will follow the board.',
    toastTrackManual: 'Manual corner lock — tap the top badge anytime to resume Auto-Track.',
    toastCalibNeedMedia: 'Start Camera or Upload a Photo first to calibrate lighting.',
    toastCalibSaved: 'Custom color calibration saved!',
    toastCalibReset: 'Reset to automatic color detection.',
    toastSpreadDetected: (cnt, color, names) => `Detected ${cnt} ${color} piece${cnt === 1 ? '' : 's'}: ${names}. Tap any tile to adjust.`,
    toastSpreadNone: (color) => `No separated ${color} pieces found. Spread pieces flat on a contrasting table and retry.`,
    toastRepaired: (cnt) => `Auto-repaired ${cnt} glared/ambiguous cell${cnt === 1 ? '' : 's'} via Blokus rules.`,
    toastCleared: 'Board cleared.',
    toastAnomaly: (reason) => `Scan notice: ${reason}. Tap Edit to fix.`,
    toastWasmError: (msg) => `Failed to load WebAssembly engine: ${msg}`,
    // Structured WASM coaching reasons (code -> renderer); keep in sync with src/wasm_coach.cpp
    rsn_full_clear_mono: () => 'Full clear +20 bonus',
    rsn_full_clear: () => 'Clears final piece (+15)',
    rsn_center_sprint: () => 'Sprints toward center',
    rsn_dump_o4: () => 'Dumps high-trap 2x2 O4',
    rsn_offload_bulky: ({ piece }) => `Offloads bulky ${piece}`,
    rsn_open_corners: ({ n }) => `+${n} open corners`,
    rsn_spacious_corners: ({ n }) => `${n} spacious corners`,
    rsn_steal_corners: ({ n }) => `Steals ${n} enemy corner${n === 1 ? '' : 's'}`,
    rsn_choke_frontier: () => 'Chokes enemy frontier',
    rsn_places_piece: ({ size, piece }) => `Places ${size}-sq ${piece}`,
    // Structured WASM scan anomalies
    anom_duplicate_piece: ({ piece }) => `Duplicate ${piece} detected`,
    anom_unrecognized_shape: ({ size }) => `Unrecognized ${size}-cell shape`,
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
    emptyName: '空マス',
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

    // Edit Brush Toolbar
    editBrushAria: '塗りブラシの色',
    brushErase: '消去',
    editDone: '完了',

    // Calibration Banner
    calibStepPrompt: (step, total, targetName) => `${targetName} のマスを1つタップ (${step}/${total})`,
    calibSkip: 'スキップ',
    calibCancel: '中止',

    // Suggestion card
    applyBtn: '確定',
    thinkingTag: '解析中…',
    moveTitle: (name, size) => `${name} · ${size}マス`,
    engineMcts: (sims, ms) => `RL-MCTS ${sims} (${ms}ms)`,
    engineMlp: (ms) => `RL-MLP (${ms}ms)`,
    engineMctsProgress: (done, target) => `RL-MCTS ${done}/${target} 探索中…`,
    engineCloudMcts: (sims, ms) => `Cloud MCTS ${sims} (${ms}ms)`,
    engineCloudMctsProgress: (done, target) => `Cloud MCTS ${done}/${target} 探索中…`,
    moveStats: (legal, remSq) => `合法手 ${legal} · 残 ${remSq}マス`,
    noLegalTitle: (color) => `${color}の合法手がありません`,
    noLegalHint: '4隅の枠や色感度を調整するか、「修正」から誤検出マスを塗り替えてください。',
    noLegalStats: '合法手 0',
    rankTab: (n, name) => (name ? `#${n} ${name}` : `#${n}`),

    // Pieces modal
    piecesTitle: '残りのピース一覧',
    piecesSub: (color) => `${color} — タップで「残り／配置済」を切り替えられます。`,
    btnScanSpread: '残りのピースを撮影',
    scanSpreadHint: '残りピースを重ねず平らに並べて撮影してください。',
    btnResetOverrides: '自動検出に戻す',
    btnDone: '完了',
    closeAria: '閉じる',

    // Settings modal
    settingsTitle: 'AR・AI設定',
    settingsSub: '4隅のハンドルを実物ボードの角に合わせてください。',
    settingLanguage: 'Language / 言語',
    settingMode: '対戦モード',
    mode4p: '4人戦',
    mode2p: '2人戦 (各2色)',
    mode2pHint: (pA, pB) => `チーム戦：味方の角（${pA}＋${pB}）を保護して解析します。`,
    settingSource: '盤面の入力ソース',
    srcCamera: '背面カメラ',
    srcPhoto: '写真を選択',
    srcDemo: 'デモ盤面',
    settingDepth: 'WebAssembly AI 探索深度',
    optCloud512: 'Cloud 超高精度 RL-MCTS (512回)',
    optDeep96: '高精度 RL-MCTS (96回)',
    optBal48: '標準 RL-MCTS (48回)',
    optFast0: '高速 RL-MLP (ライブ)',
    chkCloudAi: 'Cloud Run ネイティブC++エンジンで深探索を加速',
    cloudStatusReady: 'Cloud Run ネイティブC++エンジン接続中。',
    cloudStatusOffline: 'オフライン／ローカル WebAssembly のみで動作中。',
    settingSat: '色検出の感度',
    settingSatHint: '色が薄い場合は下げ、白マスが誤検出される場合は上げてください。',
    settingCalib: '色キャリブレーション (Lab)',
    btnCalibrate: '色を読み取る',
    btnResetCalib: '初期化',
    calibStatusDefault: '自動ホワイトバランスで判定中。',
    calibStatusActive: '5色カスタム照明プロファイル適用中。',
    chkAutoTrack: 'カメラ映像に合わせて4隅の枠を自動追尾する',
    chkLiveScan: 'カメラ起動中はライブARスキャンを継続',
    chkShowDots: 'カメラ映像に検出ピースのAR表示を重ねる',
    chkAutoAdvance: '置かれたピースを検出して手番を自動で進める',
    undoBtn: '戻す',
    undoAria: '直前に検出した手を取り消す',
    toastMoveDetected: (color, piece, next) => `${color}が ${piece} を配置 — 次は${next}の番です。`,
    toastMoveDetectedEnd: (color, piece) => `${color}が ${piece} を配置 — もう置ける人はいません。`,
    toastIllegalMove: (color, piece, why) => `${color}の ${piece} はルール違反: ${why}。「戻す」か「修正」で直せます。`,
    toastUndone: (color) => `直前の手を取り消しました — ${color}の番です。`,
    settingFixture: '画像認識ベンチマーク',
    btnExportFixture: 'テスト用データを保存',
    settingFixtureHint: '誤認識したマスを修正モードで直してから、写真・四隅・修正済み盤面を tests/fixtures/photos/ 用に保存します。',
    toastFixtureSaved: (name) => `${name}.png と .json を保存しました — tests/fixtures/photos/ に追加してください。`,
    toastFixtureNoMedia: 'カメラか写真を開き、盤の四隅を合わせてから保存してください。',
    toastNothingToUndo: 'まだ取り消せる手がありません。',
    viol_multiple_pieces: ({ n }) => `新しい${n}マスが1つのピースになっていません`,
    viol_unknown_shape: ({ size }) => `${size}マスの形はBlokusのピースではありません`,
    viol_piece_already_used: ({ piece }) => `${piece} は既に使用済みです`,
    viol_edge_contact: () => '同じ色と辺で接しています',
    viol_no_corner_contact: () => '同じ色と角で接していません',
    viol_not_on_start_corner: () => '最初のピースは盤の角に置く必要があります',
    trackLocked: '自動追尾 · ロック中',
    trackSearching: '自動追尾 · ボード検出中…',
    trackManual: '手動固定 · タップで自動追尾',
    trackMotion: '動き検出 · AR保持中…',
    settingControls: '盤面操作',
    btnAutoSnap: '自動で枠を合わせる',
    btnResetQuad: '枠をリセット',
    btnClearBoard: '盤面をクリア',
    linkPlaybook: '攻略ガイドを見る',
    btnClose: '閉じる',

    // Toasts
    toastInit: '「カメラ」で実物ボードを撮影するか、上で自分の色を選んでください。',
    toastCameraHint: 'ボードに向けると検出ピースと4隅のAR表示が自動で追従します。',
    toastCameraUnavailable: 'このブラウザではカメラを利用できません。写真選択またはデモをお試しください。',
    toastCameraDenied: 'カメラ許可が拒否されたか利用できません。デモ盤面を表示します。',
    toastFrozen: '映像を固定し高精度解析しました。「修正」でマスの塗り替えが可能です。',
    toastEditOn: 'ブラシ修正：色を選んでマスをタップまたはなぞってください。',
    toastEditOff: '修正モードを終了しました。',
    toastApplied: (name, color) => `${color}に ${name} を適用しました。`,
    toastPhotoHint: '写真内のボード4隅にハンドルを合わせてください。',
    toastAutoSnapped: 'ボードの4隅を自動検出しました！',
    toastAutoSnapFailed: 'ボードの境界が見つかりませんでした。手動で4隅を合わせてください。',
    toastAutoSnapDemo: '自動検出はカメラ映像または写真モードで使用できます。',
    toastTrackAutoOn: '自動追尾を再開しました — ボードに合わせて4隅が追従します。',
    toastTrackManual: '手動固定に切り替えました — 上のバッジをタップで自動追尾を再開できます。',
    toastCalibNeedMedia: '先に「カメラ」または「写真を選択」で盤面を表示してください。',
    toastCalibSaved: 'カスタム色キャリブレーションを保存しました！',
    toastCalibReset: '自動色判定に戻しました。',
    toastSpreadDetected: (cnt, color, names) => `${color}の残りピースを${cnt}個検出: ${names}。タップで微調整できます。`,
    toastSpreadNone: (color) => `${color}のピースが見つかりませんでした。重ならないよう平らに並べて再撮影してください。`,
    toastRepaired: (cnt) => `反射・曖昧な${cnt}マスをBlokusルールで自動補正しました。`,
    toastCleared: '盤面をクリアしました。',
    toastAnomaly: (reason) => `検出注意: ${reason}。「修正」から補正できます。`,
    toastWasmError: (msg) => `WebAssemblyエンジンの読み込みに失敗しました: ${msg}`,
    rsn_full_clear_mono: () => '全ピース配置 +20ボーナス！',
    rsn_full_clear: () => '全ピース配置 (+15ボーナス)',
    rsn_center_sprint: () => '中央へ素早く展開',
    rsn_dump_o4: () => '詰まりやすい2×2 (O4) を消化',
    rsn_offload_bulky: ({ piece }) => `かさばる ${piece} を先に消化`,
    rsn_open_corners: ({ n }) => `角が +${n} 増加`,
    rsn_spacious_corners: ({ n }) => `広い角を ${n} 箇所確保`,
    rsn_steal_corners: ({ n }) => `相手の角を ${n} 箇所ブロック`,
    rsn_choke_frontier: () => '相手の展開ルートを圧迫',
    rsn_places_piece: ({ size, piece }) => `${size}マス ${piece} を配置`,
    anom_duplicate_piece: ({ piece }) => `${piece} が重複検出されました`,
    anom_unrecognized_shape: ({ size }) => `${size}マスの不明な形を検出`,
  },
};

export function detectInitialLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ja') return saved;
  } catch {
    // Ignore storage access errors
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

// Render a structured {code, ...params} message emitted by the WASM coach.
// kind: 'rsn' for move reasons, 'anom' for scan anomalies. Unknown codes fall back to the raw code.
export function renderCoded(msg, lang, kind) {
  if (!msg || typeof msg !== 'object') return String(msg ?? '');
  const dict = DICT[lang] || DICT.en;
  const fn = dict[`${kind}_${msg.code}`] || DICT.en[`${kind}_${msg.code}`];
  return typeof fn === 'function' ? fn(msg) : msg.code;
}

export const translateReason = (msg, lang) => renderCoded(msg, lang, 'rsn');
export const translateAnomaly = (msg, lang) => renderCoded(msg, lang, 'anom');
