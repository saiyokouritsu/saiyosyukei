/**
 * =============================================================================
 *  採用数値 自動集計基盤  (Notion = DB / Google Spreadsheet = フロントエンド)
 * =============================================================================
 *
 *  Notion の「応募者DB」「職種DB」を data_sources/{id}/query で取得し、
 *  Google スプレッドシートに raw / bridge / fact / weekly / monthly / dashboard
 *  として展開・集計する Google Apps Script (GAS) 実装です。
 *
 *  ---------------------------------------------------------------------------
 *  ■ 初回実行手順 (README)
 *  ---------------------------------------------------------------------------
 *  1. 集計用の Google スプレッドシートを新規作成し、その「スプレッドシートID」
 *     (URL の /d/ と /edit の間の文字列) を控える。
 *
 *  2. Notion で内部インテグレーション (Internal Integration) を作成し、
 *     "Internal Integration Secret" (ntn_... または secret_...) を控える。
 *     https://www.notion.so/my-integrations
 *
 *  3. Notion 側で「応募者DB」「職種DB」の各ページ右上 [...] → [接続] から、
 *     作成したインテグレーションを共有(コネクト)する。
 *     ※ DB 単位で共有しないと API から 404 / object_not_found になります。
 *
 *  4. この Code.gs をスプレッドシートの拡張機能 → Apps Script に貼り付ける。
 *
 *  5. Apps Script エディタで一度 setProperties_() の中身を自分の値に書き換え、
 *     setProperties_() を手動実行して Script Properties を登録する。
 *     （または スプレッドシートのメニュー「採用集計」→「初期設定」を実行し、
 *       ダイアログから入力する。）
 *
 *  6. スプレッドシートを開き直すとカスタムメニュー「採用集計」が出る。
 *     「初期設定」→ シート雛形が生成される。
 *
 *  7.「全更新」を実行 → Notion 同期 → 集計 → ダッシュボードまで一括生成。
 *
 *  8. 必要なら「初期設定」内 or installDailyTrigger() で毎朝8時台の
 *     自動同期トリガーを設置する。
 *
 *  ---------------------------------------------------------------------------
 *  ■ 必要な Script Properties
 *  ---------------------------------------------------------------------------
 *    NOTION_TOKEN          : Notion インテグレーションのシークレット
 *    SPREADSHEET_ID        : 集計先スプレッドシートID
 *    EXPORT_EMAIL          : "true" のとき email 列を出力 (既定: 未設定=false)
 *    NOTION_VERSION        : (任意) Notion-Version ヘッダ。未設定なら既定値を使用
 *
 *  ※ Data Source ID はコード内 CONFIG に定義済み (機密ではないため)。
 *  ※ トークン等の機密値はコードに直書きしない。
 * =============================================================================
 */


/* ===========================================================================
 *  CONFIG : 定数集約
 * ========================================================================= */
const CONFIG = {
  // ---- Notion ----
  NOTION_API_BASE: 'https://api.notion.com/v1',
  NOTION_VERSION_DEFAULT: '2025-09-03', // data_sources エンドポイントを含むバージョン
  DATA_SOURCE: {
    CANDIDATES: '4149ea91-345f-4c3d-89b4-303dd1b41831', // 応募者DB
    JOBS:       'cf77c0a2-97cd-4152-9ea2-30c4e9340888', // 職種DB
  },
  PAGE_SIZE: 100,

  // ---- リトライ ----
  RETRY: {
    MAX_ATTEMPTS: 6,     // 初回 + 5 リトライ
    BASE_DELAY_MS: 1000, // 指数バックオフ基準
    MAX_DELAY_MS: 32000,
  },

  // ---- Script Properties キー ----
  PROP: {
    TOKEN: 'NOTION_TOKEN',
    SPREADSHEET_ID: 'SPREADSHEET_ID',
    EXPORT_EMAIL: 'EXPORT_EMAIL',
    NOTION_VERSION: 'NOTION_VERSION',
  },

  // ---- シート名 ----
  SHEETS: {
    CONFIG: 'config',
    RAW_CANDIDATES: 'raw_candidates',
    RAW_JOBS: 'raw_jobs',
    BRIDGE: 'bridge_candidate_job',
    FACT_EVENTS: 'fact_events',
    WEEKLY: 'weekly_summary',
    MONTHLY: 'monthly_summary',
    DASHBOARD: 'dashboard',
    SYNC_LOG: 'sync_log',
    DEFINITIONS: 'definitions',
  },

  // ---- ロック ----
  LOCK_TIMEOUT_MS: 5 * 60 * 1000, // 5 分

  // ---------------------------------------------------------------------------
  //  Notion プロパティ名のマッピング
  //  ※ Notion 上のプロパティ名が変わったらここだけ直せば良いように集約。
  //  ※ title はプロパティ名に先頭スペースが付く可能性があるため、型で検出する。
  // ---------------------------------------------------------------------------
  CANDIDATE_PROPS: {
    // title はプロパティ名固定で取らず resolveTitle_() で型から検出する。
    APPLY_DATE: '応募日',
    SOURCE: '応募媒体',
    JOB_RELATION: '職種',
    SELECTION_STATUS: '選考状況',
    FIRST_INTERVIEW: '1次面談日程',
    SECOND_INTERVIEW: '2次面談日程',
    THIRD_INTERVIEW: '3次面談日程',
    HIRED_DATE: '採用日',
    TRIAL: 'トライアル',
    CONTRACT: '契約関連',
    DUPLICATE: '重複',
    CLOSED: 'closed',
    EMAIL: 'email',
  },
  JOB_PROPS: {
    // position は title。resolveTitle_() で検出。
    COMPANY: '所属会社',
    BUSINESS: '事業',
    URGENT: '急募',
    OVERVIEW: '業務概要',
    REWARD: '報酬',
    FIRST_INTERVIEWER: '1次面談官',
    SECOND_INTERVIEWER: '2次面談官',
    THIRD_INTERVIEWER: '3次面談官',
  },

  // ---- event_type ----
  EVENT_TYPE: {
    APPLICATION: 'application',
    FIRST_INTERVIEW: 'first_interview_scheduled',
    SECOND_INTERVIEW: 'second_interview_scheduled',
    THIRD_INTERVIEW: 'third_interview_scheduled',
    HIRED: 'hired',
  },
};

/* ---- シート別ヘッダ定義 (1 行目固定) ---- */
const HEADERS = {
  [CONFIG.SHEETS.RAW_CANDIDATES]: [
    'page_id', 'url', 'candidate_name', 'apply_date', 'source',
    'job_relation_ids', 'selection_status', 'first_interview', 'second_interview',
    'third_interview', 'hired_date', 'trial', 'contract', 'duplicate', 'closed',
    'email', 'last_edited_time',
  ],
  [CONFIG.SHEETS.RAW_JOBS]: [
    'page_id', 'url', 'position', 'company', 'business', 'urgent', 'overview',
    'reward', 'first_interviewer', 'second_interviewer', 'third_interviewer',
    'last_edited_time',
  ],
  [CONFIG.SHEETS.BRIDGE]: [
    'candidate_id', 'job_id', 'candidate_url', 'job_url',
  ],
  [CONFIG.SHEETS.FACT_EVENTS]: [
    'candidate_id', 'job_id', 'event_type', 'event_date', 'source',
    'selection_status', 'candidate_url', 'job_position', 'company', 'business',
  ],
  [CONFIG.SHEETS.WEEKLY]: [
    'week_start', 'applications', 'first_interviews', 'second_interviews',
    'third_interviews', 'hires', 'apply_to_hire_rate',
    'by_source', 'by_job', 'by_company',
  ],
  [CONFIG.SHEETS.MONTHLY]: [
    'year_month', 'applications', 'first_interviews', 'second_interviews',
    'third_interviews', 'hires', 'apply_to_hire_rate',
    'by_source', 'by_job', 'by_company',
  ],
  [CONFIG.SHEETS.SYNC_LOG]: [
    'started_at', 'finished_at', 'job', 'status', 'fetched_count', 'message',
  ],
};


/* ===========================================================================
 *  メニュー / エントリポイント
 * ========================================================================= */

/** スプレッドシートを開いた時にカスタムメニューを生成する。 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('採用集計')
    .addItem('Notion同期', 'menuSyncNotion')
    .addItem('週次集計更新', 'menuBuildWeekly')
    .addItem('月次集計更新', 'menuBuildMonthly')
    .addSeparator()
    .addItem('全更新', 'menuRefreshAll')
    .addSeparator()
    .addItem('初期設定', 'menuInitialSetup')
    .addToUi();
}

function menuSyncNotion()   { runWithLock_('sync',    syncAll_); }
function menuBuildWeekly()  { runWithLock_('weekly',  buildWeeklySummary); }
function menuBuildMonthly() { runWithLock_('monthly', buildMonthlySummary); }
function menuRefreshAll()   { runWithLock_('refresh_all', refreshAll_); }

/** メニュー「初期設定」: プロパティ入力 + シート雛形生成 + トリガー設置の案内。 */
function menuInitialSetup() {
  const ui = SpreadsheetApp.getUi();
  promptForProperties_(ui);
  ensureSheets_();
  writeConfigSheet_();
  writeDefinitionsSheet_();
  const res = ui.alert(
    '初期設定',
    'シート雛形を生成しました。毎朝8時台の自動同期トリガーを設置しますか？',
    ui.ButtonSet.YES_NO);
  if (res === ui.Button.YES) {
    installDailyTrigger();
    ui.alert('自動同期トリガーを設置しました（毎朝8時台）。');
  }
}


/* ===========================================================================
 *  パイプライン (Notion同期 → bridge → fact → 集計 → dashboard)
 * ========================================================================= */

/** Notion 同期のみ (応募者・職種 → bridge → fact_events)。 */
function syncAll_() {
  ensureSheets_();
  syncNotionCandidates();
  syncNotionJobs();
  buildCandidateJobBridge();
  buildFactEvents();
}

/** 全更新: 同期 + 週次 + 月次 + ダッシュボード。 */
function refreshAll_() {
  ensureSheets_();
  syncNotionCandidates();
  syncNotionJobs();
  buildCandidateJobBridge();
  buildFactEvents();
  buildWeeklySummary();
  buildMonthlySummary();
  buildDashboard();
}


/* ===========================================================================
 *  Notion API クライアント
 * ========================================================================= */

/** Script Properties 値を取得 (未設定はエラー)。 */
function getRequiredProp_(key) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v) {
    throw new Error('Script Property "' + key + '" が未設定です。初期設定を行ってください。');
  }
  return v;
}

function getNotionToken_()   { return getRequiredProp_(CONFIG.PROP.TOKEN); }
function getSpreadsheetId_() { return getRequiredProp_(CONFIG.PROP.SPREADSHEET_ID); }
function getNotionVersion_() {
  return PropertiesService.getScriptProperties().getProperty(CONFIG.PROP.NOTION_VERSION)
    || CONFIG.NOTION_VERSION_DEFAULT;
}
function isEmailExportEnabled_() {
  return String(PropertiesService.getScriptProperties().getProperty(CONFIG.PROP.EXPORT_EMAIL))
    .toLowerCase() === 'true';
}

/**
 * data_sources/{id}/query を全件ページネーションで取得する。
 * 429 / 5xx は指数バックオフでリトライ。
 * @param {string} dataSourceId
 * @return {Array<Object>} Notion ページオブジェクト配列
 */
function queryDataSourceAll_(dataSourceId) {
  const url = CONFIG.NOTION_API_BASE + '/data_sources/' + dataSourceId + '/query';
  const results = [];
  let cursor = undefined;
  let guard = 0;

  do {
    const payload = { page_size: CONFIG.PAGE_SIZE };
    if (cursor) payload.start_cursor = cursor;

    const json = notionFetchWithRetry_(url, payload);
    if (Array.isArray(json.results)) {
      Array.prototype.push.apply(results, json.results);
    }
    cursor = json.has_more ? json.next_cursor : undefined;

    if (++guard > 10000) {
      throw new Error('ページネーションのガード上限に達しました（無限ループの可能性）。');
    }
  } while (cursor);

  return results;
}

/**
 * Notion API POST を指数バックオフ付きで実行する。
 * @param {string} url
 * @param {Object} payload
 * @return {Object} パース済み JSON
 */
function notionFetchWithRetry_(url, payload) {
  const options = {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      'Authorization': 'Bearer ' + getNotionToken_(),
      'Notion-Version': getNotionVersion_(),
    },
    payload: JSON.stringify(payload || {}),
  };

  let lastErr = null;
  for (let attempt = 0; attempt < CONFIG.RETRY.MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      Utilities.sleep(backoffDelayMs_(attempt));
    }
    let resp;
    try {
      resp = UrlFetchApp.fetch(url, options);
    } catch (e) {
      // ネットワーク例外もリトライ対象
      lastErr = e;
      continue;
    }
    const code = resp.getResponseCode();
    const body = resp.getContentText();

    if (code >= 200 && code < 300) {
      return JSON.parse(body);
    }
    if (code === 429 || (code >= 500 && code < 600)) {
      lastErr = new Error('Notion API ' + code + ': ' + truncate_(body, 300));
      continue; // リトライ
    }
    // 4xx (429 以外) はリトライしても無駄なので即中断
    throw new Error('Notion API ' + code + ' (リトライ不可): ' + truncate_(body, 500));
  }
  throw new Error('Notion API リトライ上限超過: ' + (lastErr ? lastErr.message : 'unknown'));
}

/** 指数バックオフ + ジッタの待機時間を算出。 */
function backoffDelayMs_(attempt) {
  const base = CONFIG.RETRY.BASE_DELAY_MS * Math.pow(2, attempt - 1);
  const capped = Math.min(base, CONFIG.RETRY.MAX_DELAY_MS);
  const jitter = Math.floor(Math.random() * 250);
  return capped + jitter;
}


/* ===========================================================================
 *  Notion プロパティ flatten ユーティリティ
 * ========================================================================= */

/**
 * 任意の Notion プロパティを安全に文字列/配列へ flatten する。
 * select / multi_select / relation / date / title / rich_text /
 * formula / rollup / number / checkbox / people / email / phone / url /
 * status / created_time / last_edited_time に対応。
 * @param {Object} prop Notion property オブジェクト (null 可)
 * @return {*} 型に応じた値 (relation は id 配列、multi_select は配列、他は文字列/真偽/数値)
 */
function flattenProperty_(prop) {
  if (!prop || typeof prop !== 'object') return '';
  switch (prop.type) {
    case 'title':
      return richTextToPlain_(prop.title);
    case 'rich_text':
      return richTextToPlain_(prop.rich_text);
    case 'select':
      return prop.select ? prop.select.name : '';
    case 'status':
      return prop.status ? prop.status.name : '';
    case 'multi_select':
      return (prop.multi_select || []).map(function (o) { return o.name; });
    case 'date':
      return prop.date ? (prop.date.start || '') : '';
    case 'relation':
      return (prop.relation || []).map(function (r) { return r.id; });
    case 'number':
      return (prop.number === null || prop.number === undefined) ? '' : prop.number;
    case 'checkbox':
      return prop.checkbox === true;
    case 'people':
      return (prop.people || []).map(function (p) { return p.name || p.id; });
    case 'email':
      return prop.email || '';
    case 'phone_number':
      return prop.phone_number || '';
    case 'url':
      return prop.url || '';
    case 'created_time':
      return prop.created_time || '';
    case 'last_edited_time':
      return prop.last_edited_time || '';
    case 'created_by':
      return prop.created_by ? (prop.created_by.name || prop.created_by.id || '') : '';
    case 'last_edited_by':
      return prop.last_edited_by ? (prop.last_edited_by.name || prop.last_edited_by.id || '') : '';
    case 'files':
      return (prop.files || []).map(function (f) {
        return f.external ? f.external.url : (f.file ? f.file.url : f.name);
      });
    case 'formula':
      return flattenFormula_(prop.formula);
    case 'rollup':
      return flattenRollup_(prop.rollup);
    default:
      return '';
  }
}

/** formula 値を flatten。 */
function flattenFormula_(f) {
  if (!f || typeof f !== 'object') return '';
  switch (f.type) {
    case 'string':  return f.string || '';
    case 'number':  return (f.number === null || f.number === undefined) ? '' : f.number;
    case 'boolean': return f.boolean === true;
    case 'date':    return f.date ? (f.date.start || '') : '';
    default:        return '';
  }
}

/** rollup 値を flatten。array は各要素を再帰 flatten。 */
function flattenRollup_(r) {
  if (!r || typeof r !== 'object') return '';
  switch (r.type) {
    case 'number': return (r.number === null || r.number === undefined) ? '' : r.number;
    case 'date':   return r.date ? (r.date.start || '') : '';
    case 'array':
      return (r.array || []).map(function (item) {
        return flattenProperty_(item);
      }).filter(function (v) {
        return v !== '' && !(Array.isArray(v) && v.length === 0);
      });
    default: return '';
  }
}

/** rich_text 配列をプレーンテキストへ。 */
function richTextToPlain_(arr) {
  if (!Array.isArray(arr)) return '';
  return arr.map(function (t) { return t.plain_text || ''; }).join('');
}

/**
 * ページの properties から title プロパティを型で検出して取得する。
 * プロパティ名に先頭スペースが付くケースに対応するため、名前ではなく
 * type === 'title' で探す。
 * @param {Object} properties
 * @return {string}
 */
function resolveTitle_(properties) {
  if (!properties) return '';
  const keys = Object.keys(properties);
  for (let i = 0; i < keys.length; i++) {
    const p = properties[keys[i]];
    if (p && p.type === 'title') {
      return richTextToPlain_(p.title);
    }
  }
  return '';
}

/** プロパティを名前で安全に取得して flatten。先頭/末尾スペース揺れも吸収。 */
function getProp_(properties, name) {
  if (!properties) return '';
  if (Object.prototype.hasOwnProperty.call(properties, name)) {
    return flattenProperty_(properties[name]);
  }
  // 空白揺れを吸収 (例: " 応募者名" や "応募日 ")
  const trimmed = String(name).trim();
  const keys = Object.keys(properties);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].trim() === trimmed) {
      return flattenProperty_(properties[keys[i]]);
    }
  }
  return '';
}

/** 配列/値を「; 」区切りの文字列にする (シート出力用)。 */
function joinMulti_(v) {
  if (Array.isArray(v)) return v.join('; ');
  return v === null || v === undefined ? '' : String(v);
}


/* ===========================================================================
 *  同期: 応募者DB → raw_candidates
 * ========================================================================= */

/** 応募者DBを Notion から取得し raw_candidates シートへ書き込む。 */
function syncNotionCandidates() {
  const started = new Date();
  let count = 0;
  try {
    const pages = queryDataSourceAll_(CONFIG.DATA_SOURCE.CANDIDATES);
    const exportEmail = isEmailExportEnabled_();
    const rows = pages.map(function (page) {
      return candidatePageToRow_(page, exportEmail);
    });
    writeDataKeepHeader_(CONFIG.SHEETS.RAW_CANDIDATES, rows);
    count = rows.length;
    logSync_(started, new Date(), 'syncNotionCandidates', 'OK', count, '');
    return count;
  } catch (e) {
    logSync_(started, new Date(), 'syncNotionCandidates', 'ERROR', count, errMessage_(e));
    throw e;
  }
}

/** 1 応募者ページ → raw_candidates 行。 */
function candidatePageToRow_(page, exportEmail) {
  const props = page.properties || {};
  const C = CONFIG.CANDIDATE_PROPS;
  const email = exportEmail ? getProp_(props, C.EMAIL) : '';
  return [
    page.id,
    page.url || '',
    resolveTitle_(props),                            // candidate_name (title, 先頭スペース対応)
    getProp_(props, C.APPLY_DATE),                   // apply_date
    joinMulti_(getProp_(props, C.SOURCE)),           // source
    joinMulti_(getProp_(props, C.JOB_RELATION)),     // job_relation_ids (relation id を ; 連結)
    joinMulti_(getProp_(props, C.SELECTION_STATUS)), // selection_status
    getProp_(props, C.FIRST_INTERVIEW),              // first_interview
    getProp_(props, C.SECOND_INTERVIEW),             // second_interview
    getProp_(props, C.THIRD_INTERVIEW),              // third_interview
    getProp_(props, C.HIRED_DATE),                   // hired_date
    joinMulti_(getProp_(props, C.TRIAL)),            // trial
    joinMulti_(getProp_(props, C.CONTRACT)),         // contract
    joinMulti_(getProp_(props, C.DUPLICATE)),        // duplicate
    joinMulti_(getProp_(props, C.CLOSED)),           // closed
    joinMulti_(email),                               // email (設定 ON のときのみ)
    page.last_edited_time || '',
  ];
}


/* ===========================================================================
 *  同期: 職種DB → raw_jobs
 * ========================================================================= */

/** 職種DBを Notion から取得し raw_jobs シートへ書き込む。 */
function syncNotionJobs() {
  const started = new Date();
  let count = 0;
  try {
    const pages = queryDataSourceAll_(CONFIG.DATA_SOURCE.JOBS);
    const rows = pages.map(jobPageToRow_);
    writeDataKeepHeader_(CONFIG.SHEETS.RAW_JOBS, rows);
    count = rows.length;
    logSync_(started, new Date(), 'syncNotionJobs', 'OK', count, '');
    return count;
  } catch (e) {
    logSync_(started, new Date(), 'syncNotionJobs', 'ERROR', count, errMessage_(e));
    throw e;
  }
}

/** 1 職種ページ → raw_jobs 行。 */
function jobPageToRow_(page) {
  const props = page.properties || {};
  const J = CONFIG.JOB_PROPS;
  return [
    page.id,
    page.url || '',
    resolveTitle_(props),                             // position (title)
    joinMulti_(getProp_(props, J.COMPANY)),           // company
    joinMulti_(getProp_(props, J.BUSINESS)),          // business
    joinMulti_(getProp_(props, J.URGENT)),            // urgent
    joinMulti_(getProp_(props, J.OVERVIEW)),          // overview
    joinMulti_(getProp_(props, J.REWARD)),            // reward
    joinMulti_(getProp_(props, J.FIRST_INTERVIEWER)), // first_interviewer
    joinMulti_(getProp_(props, J.SECOND_INTERVIEWER)),// second_interviewer
    joinMulti_(getProp_(props, J.THIRD_INTERVIEWER)), // third_interviewer
    page.last_edited_time || '',
  ];
}


/* ===========================================================================
 *  bridge_candidate_job : 候補者 × 職種 を多対多展開
 * ========================================================================= */

/**
 * raw_candidates の job_relation_ids を分解し、
 * 候補者 1 件が複数職種に紐づく場合は複数行に展開する。
 */
function buildCandidateJobBridge() {
  const started = new Date();
  try {
    const cand = readSheetAsObjects_(CONFIG.SHEETS.RAW_CANDIDATES);
    const jobUrlById = buildJobUrlMap_();
    const rows = [];
    cand.forEach(function (c) {
      const jobIds = splitIds_(c.job_relation_ids);
      if (jobIds.length === 0) {
        // 職種未紐付けの候補者も 1 行残す (job_id 空)
        rows.push([c.page_id, '', c.url || '', '']);
        return;
      }
      jobIds.forEach(function (jid) {
        rows.push([c.page_id, jid, c.url || '', jobUrlById[jid] || '']);
      });
    });
    writeDataKeepHeader_(CONFIG.SHEETS.BRIDGE, rows);
    logSync_(started, new Date(), 'buildCandidateJobBridge', 'OK', rows.length, '');
    return rows.length;
  } catch (e) {
    logSync_(started, new Date(), 'buildCandidateJobBridge', 'ERROR', 0, errMessage_(e));
    throw e;
  }
}

/** job page_id → url のマップ。 */
function buildJobUrlMap_() {
  const jobs = readSheetAsObjects_(CONFIG.SHEETS.RAW_JOBS);
  const map = {};
  jobs.forEach(function (j) { map[j.page_id] = j.url || ''; });
  return map;
}


/* ===========================================================================
 *  fact_events : イベント (long 形式) を生成
 * ========================================================================= */

/**
 * raw_candidates を元に、応募/面談設定/採用イベントを 1 行 1 イベントで展開。
 * 候補者が複数職種に紐づく場合は職種ごとに行を複製する（bridge と整合）。
 */
function buildFactEvents() {
  const started = new Date();
  try {
    const cand = readSheetAsObjects_(CONFIG.SHEETS.RAW_CANDIDATES);
    const jobMap = buildJobInfoMap_();
    const E = CONFIG.EVENT_TYPE;
    const rows = [];

    cand.forEach(function (c) {
      // 重複・closed と判定される候補者はイベント生成から除外する
      if (isExcludedCandidate_(c)) return;

      const jobIds = splitIds_(c.job_relation_ids);
      const targets = jobIds.length > 0 ? jobIds : [''];

      targets.forEach(function (jobId) {
        const info = jobMap[jobId] || { position: '', company: '', business: '' };
        const ctx = {
          candidateId: c.page_id,
          jobId: jobId,
          source: c.source || '',
          selectionStatus: c.selection_status || '',
          candidateUrl: c.url || '',
          jobPosition: info.position,
          company: info.company,
          business: info.business,
        };
        pushEvent_(rows, ctx, E.APPLICATION,      c.apply_date);
        pushEvent_(rows, ctx, E.FIRST_INTERVIEW,  c.first_interview);
        pushEvent_(rows, ctx, E.SECOND_INTERVIEW, c.second_interview);
        pushEvent_(rows, ctx, E.THIRD_INTERVIEW,  c.third_interview);
        pushEvent_(rows, ctx, E.HIRED,            c.hired_date);
      });
    });

    writeDataKeepHeader_(CONFIG.SHEETS.FACT_EVENTS, rows);
    logSync_(started, new Date(), 'buildFactEvents', 'OK', rows.length, '');
    return rows.length;
  } catch (e) {
    logSync_(started, new Date(), 'buildFactEvents', 'ERROR', 0, errMessage_(e));
    throw e;
  }
}

/** イベント日付が存在する場合のみ fact 行を push。 */
function pushEvent_(rows, ctx, eventType, rawDate) {
  const d = normalizeDate_(rawDate);
  if (!d) return;
  rows.push([
    ctx.candidateId,
    ctx.jobId,
    eventType,
    d, // event_date (yyyy-MM-dd)
    ctx.source,
    ctx.selectionStatus,
    ctx.candidateUrl,
    ctx.jobPosition,
    ctx.company,
    ctx.business,
  ]);
}

/** 重複/closed 候補者を除外すべきか判定。 */
function isExcludedCandidate_(c) {
  if (isTruthyFlag_(c.duplicate)) return true;
  if (isTruthyFlag_(c.closed)) return true;
  return false;
}

/** checkbox(TRUE/FALSE)・select 値などを真偽に寄せる。 */
function isTruthyFlag_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  if (s === '') return false;
  if (s === 'false' || s === 'no' || s === '0' || s === 'いいえ' || s === '×') return false;
  if (s === 'true' || s === 'yes' || s === '1' || s === 'はい' || s === '○' ||
      s === '重複' || s === 'closed' || s === 'クローズ') return true;
  // それ以外の非空文字列は「値あり=該当」とみなす
  return true;
}

/** job page_id → {position, company, business} のマップ。 */
function buildJobInfoMap_() {
  const jobs = readSheetAsObjects_(CONFIG.SHEETS.RAW_JOBS);
  const map = {};
  jobs.forEach(function (j) {
    map[j.page_id] = {
      position: j.position || '',
      company: j.company || '',
      business: j.business || '',
    };
  });
  return map;
}


/* ===========================================================================
 *  週次集計
 * ========================================================================= */

/** fact_events から週次 (月曜始まり) サマリを生成。 */
function buildWeeklySummary() {
  const started = new Date();
  try {
    const events = readSheetAsObjects_(CONFIG.SHEETS.FACT_EVENTS);
    const grouped = aggregateEvents_(events, function (dateStr) {
      return formatDate_(mondayOf_(parseDate_(dateStr)));
    });
    const rows = groupedToRows_(grouped);
    writeDataKeepHeader_(CONFIG.SHEETS.WEEKLY, rows);
    logSync_(started, new Date(), 'buildWeeklySummary', 'OK', rows.length, '');
    return rows.length;
  } catch (e) {
    logSync_(started, new Date(), 'buildWeeklySummary', 'ERROR', 0, errMessage_(e));
    throw e;
  }
}


/* ===========================================================================
 *  月次集計
 * ========================================================================= */

/** fact_events から月次 (yyyy-MM) サマリを生成。 */
function buildMonthlySummary() {
  const started = new Date();
  try {
    const events = readSheetAsObjects_(CONFIG.SHEETS.FACT_EVENTS);
    const grouped = aggregateEvents_(events, function (dateStr) {
      const d = parseDate_(dateStr);
      return d ? Utilities.formatDate(d, scriptTz_(), 'yyyy-MM') : '';
    });
    const rows = groupedToRows_(grouped);
    writeDataKeepHeader_(CONFIG.SHEETS.MONTHLY, rows);
    logSync_(started, new Date(), 'buildMonthlySummary', 'OK', rows.length, '');
    return rows.length;
  } catch (e) {
    logSync_(started, new Date(), 'buildMonthlySummary', 'ERROR', 0, errMessage_(e));
    throw e;
  }
}

/**
 * 共通集計ロジック。periodKeyFn(dateStr) で期間キー(週/月)を決め、
 * 期間ごとに各種カウントと内訳を集計する。
 * @param {Array<Object>} events fact_events 行オブジェクト
 * @param {function(string):string} periodKeyFn
 * @return {Object<string,Object>} periodKey -> 集計オブジェクト
 */
function aggregateEvents_(events, periodKeyFn) {
  const E = CONFIG.EVENT_TYPE;
  const acc = {};

  function bucket(key) {
    if (!acc[key]) {
      acc[key] = {
        period: key,
        applications: 0,
        first: 0, second: 0, third: 0, hires: 0,
        bySource: {}, byJob: {}, byCompany: {},
      };
    }
    return acc[key];
  }

  events.forEach(function (ev) {
    const key = periodKeyFn(ev.event_date);
    if (!key) return;
    const b = bucket(key);

    switch (ev.event_type) {
      case E.APPLICATION:
        b.applications++;
        incr_(b.bySource, ev.source || '(未設定)');
        incr_(b.byJob, ev.job_position || '(未設定)');
        incr_(b.byCompany, ev.company || '(未設定)');
        break;
      case E.FIRST_INTERVIEW:  b.first++;  break;
      case E.SECOND_INTERVIEW: b.second++; break;
      case E.THIRD_INTERVIEW:  b.third++;  break;
      case E.HIRED:            b.hires++;  break;
      default: break;
    }
  });

  return acc;
}

/** 集計オブジェクト群 → シート行配列 (期間昇順)。 */
function groupedToRows_(grouped) {
  return Object.keys(grouped).sort().map(function (key) {
    const b = grouped[key];
    const rate = b.applications > 0 ? (b.hires / b.applications) : 0;
    return [
      b.period,
      b.applications,
      b.first,
      b.second,
      b.third,
      b.hires,
      Math.round(rate * 1000) / 10 + '%', // 応募から採用率 (小数1桁%)
      breakdownToString_(b.bySource),
      breakdownToString_(b.byJob),
      breakdownToString_(b.byCompany),
    ];
  });
}

/** {key:count} を "A:3, B:1" 形式 (件数降順) に。 */
function breakdownToString_(obj) {
  return Object.keys(obj)
    .sort(function (a, b) { return obj[b] - obj[a]; })
    .map(function (k) { return k + ':' + obj[k]; })
    .join(', ');
}

function incr_(obj, key) { obj[key] = (obj[key] || 0) + 1; }


/* ===========================================================================
 *  dashboard
 * ========================================================================= */

/** weekly / monthly の最新値からダッシュボードを構築。 */
function buildDashboard() {
  const ss = openSpreadsheet_();
  const sheet = getOrCreateSheet_(ss, CONFIG.SHEETS.DASHBOARD);
  sheet.clearContents();

  const weekly = readSheetAsObjects_(CONFIG.SHEETS.WEEKLY);
  const monthly = readSheetAsObjects_(CONFIG.SHEETS.MONTHLY);
  const latestWeek = weekly.length ? weekly[weekly.length - 1] : null;
  const latestMonth = monthly.length ? monthly[monthly.length - 1] : null;

  const out = [];
  out.push(['採用ダッシュボード', '', '更新: ' + formatDateTime_(new Date())]);
  out.push(['']);
  out.push(['◆ 最新週次', latestWeek ? latestWeek.week_start : '(データなし)']);
  if (latestWeek) {
    out.push(['応募数', latestWeek.applications]);
    out.push(['1次面談設定数', latestWeek.first_interviews]);
    out.push(['2次面談設定数', latestWeek.second_interviews]);
    out.push(['3次面談設定数', latestWeek.third_interviews]);
    out.push(['採用数', latestWeek.hires]);
    out.push(['応募→採用率', latestWeek.apply_to_hire_rate]);
    out.push(['媒体別応募', latestWeek.by_source]);
    out.push(['職種別応募', latestWeek.by_job]);
    out.push(['所属会社別応募', latestWeek.by_company]);
  }
  out.push(['']);
  out.push(['◆ 最新月次', latestMonth ? latestMonth.year_month : '(データなし)']);
  if (latestMonth) {
    out.push(['応募数', latestMonth.applications]);
    out.push(['1次面談設定数', latestMonth.first_interviews]);
    out.push(['2次面談設定数', latestMonth.second_interviews]);
    out.push(['3次面談設定数', latestMonth.third_interviews]);
    out.push(['採用数', latestMonth.hires]);
    out.push(['応募→採用率', latestMonth.apply_to_hire_rate]);
    out.push(['媒体別応募', latestMonth.by_source]);
    out.push(['職種別応募', latestMonth.by_job]);
    out.push(['所属会社別応募', latestMonth.by_company]);
  }
  out.push(['']);
  out.push(['※ 二重カウント注意: 1候補者が複数職種に紐づく場合、職種別/全体で重複計上されます。definitions シート参照。']);

  const width = out.reduce(function (m, r) { return Math.max(m, r.length); }, 1);
  const normalized = out.map(function (r) {
    while (r.length < width) r.push('');
    return r;
  });
  sheet.getRange(1, 1, normalized.length, width).setValues(normalized);
  sheet.setColumnWidth(1, 180);
  return normalized.length;
}


/* ===========================================================================
 *  シート I/O ユーティリティ
 * ========================================================================= */

/** スプレッドシートを開く (PropertiesService の ID を優先、無ければアクティブ)。 */
function openSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty(CONFIG.PROP.SPREADSHEET_ID);
  if (id) return SpreadsheetApp.openById(id);
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) throw new Error('SPREADSHEET_ID が未設定で、アクティブなスプレッドシートもありません。');
  return active;
}

/** 全シートを雛形として用意 (ヘッダ付き)。既存は維持。 */
function ensureSheets_() {
  const ss = openSpreadsheet_();
  Object.keys(CONFIG.SHEETS).forEach(function (k) {
    const name = CONFIG.SHEETS[k];
    const sheet = getOrCreateSheet_(ss, name);
    const header = HEADERS[name];
    if (header) {
      ensureHeader_(sheet, header);
    }
  });
}

function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

/** 1 行目をヘッダで固定 (既存ヘッダがあっても上書きして整合性を担保)。 */
function ensureHeader_(sheet, header) {
  sheet.getRange(1, 1, 1, header.length).setValues([header]);
  sheet.setFrozenRows(1);
}

/**
 * ヘッダ(1行目)を維持したまま、2 行目以降のデータ範囲だけを差し替える。
 * シート全削除はしない。
 * @param {string} sheetName
 * @param {Array<Array>} rows
 */
function writeDataKeepHeader_(sheetName, rows) {
  const ss = openSpreadsheet_();
  const sheet = getOrCreateSheet_(ss, sheetName);
  const header = HEADERS[sheetName];
  if (header) ensureHeader_(sheet, header);

  const numCols = header ? header.length : (rows[0] ? rows[0].length : 1);
  const lastRow = sheet.getLastRow();

  // 既存データ行 (2 行目以降) をクリア
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, Math.max(numCols, sheet.getLastColumn())).clearContent();
  }
  if (rows.length === 0) return;

  // 行ごとの列数を numCols に正規化
  const normalized = rows.map(function (r) {
    const row = r.slice(0, numCols);
    while (row.length < numCols) row.push('');
    return row;
  });
  sheet.getRange(2, 1, normalized.length, numCols).setValues(normalized);
}

/**
 * シートを「ヘッダをキーにしたオブジェクト配列」として読み出す。
 * @param {string} sheetName
 * @return {Array<Object>}
 */
function readSheetAsObjects_(sheetName) {
  const ss = openSpreadsheet_();
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const header = values[0].map(function (h) { return String(h).trim(); });
  const out = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    // 完全空行はスキップ
    if (row.every(function (c) { return c === '' || c === null; })) continue;
    const obj = {};
    for (let c = 0; c < header.length; c++) {
      if (header[c]) obj[header[c]] = row[c];
    }
    out.push(obj);
  }
  return out;
}


/* ===========================================================================
 *  config / definitions シート
 * ========================================================================= */

/** config シートに現在の設定状況を出力 (機密値はマスク)。 */
function writeConfigSheet_() {
  const ss = openSpreadsheet_();
  const sheet = getOrCreateSheet_(ss, CONFIG.SHEETS.CONFIG);
  sheet.clearContents();
  const props = PropertiesService.getScriptProperties();
  const rows = [
    ['キー', '値 / 状態', '説明'],
    [CONFIG.PROP.TOKEN, props.getProperty(CONFIG.PROP.TOKEN) ? '設定済 (***)' : '未設定',
      'Notion インテグレーションのシークレット (Script Property)'],
    [CONFIG.PROP.SPREADSHEET_ID, props.getProperty(CONFIG.PROP.SPREADSHEET_ID) || '未設定',
      '集計先スプレッドシートID'],
    [CONFIG.PROP.EXPORT_EMAIL, props.getProperty(CONFIG.PROP.EXPORT_EMAIL) || 'false',
      'email 列を出力するか (true/false)'],
    [CONFIG.PROP.NOTION_VERSION, getNotionVersion_(), 'Notion-Version ヘッダ'],
    ['DATA_SOURCE.CANDIDATES', CONFIG.DATA_SOURCE.CANDIDATES, '応募者DB Data Source ID'],
    ['DATA_SOURCE.JOBS', CONFIG.DATA_SOURCE.JOBS, '職種DB Data Source ID'],
    ['PAGE_SIZE', CONFIG.PAGE_SIZE, 'Notion query ページサイズ'],
    ['TIMEZONE', scriptTz_(), 'スクリプトのタイムゾーン'],
  ];
  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  sheet.setColumnWidth(1, 220);
  sheet.setColumnWidth(2, 260);
  sheet.setColumnWidth(3, 360);
  sheet.setFrozenRows(1);
}

/** definitions シートに指標定義と注意書きを出力。 */
function writeDefinitionsSheet_() {
  const ss = openSpreadsheet_();
  const sheet = getOrCreateSheet_(ss, CONFIG.SHEETS.DEFINITIONS);
  sheet.clearContents();
  const rows = [
    ['項目', '定義 / 注意'],
    ['application', '応募日が入っているイベント。応募数の母数。'],
    ['first_interview_scheduled', '1次面談日程に日付が入っているイベント (面談"設定"ベース)。'],
    ['second_interview_scheduled', '2次面談日程に日付が入っているイベント。'],
    ['third_interview_scheduled', '3次面談日程に日付が入っているイベント。'],
    ['hired', '採用日が入っているイベント。'],
    ['week_start', '月曜始まりの週初日 (yyyy-MM-dd)。event_date を含む週。'],
    ['year_month', 'event_date の年月 (yyyy-MM)。'],
    ['応募から採用率', '採用数 / 応募数 (同一期間内)。歩留まりの簡易指標。'],
    ['', ''],
    ['【重要】二重カウント注意',
      '1人の候補者が複数の職種(relation)に紐づく場合、bridge / fact_events では' +
      '職種ごとに行が複製されます。そのため「職種別」「所属会社別」だけでなく' +
      '全体の応募数・採用数も二重に計上され得ます。' +
      'ユニークな候補者数を見たい場合は candidate_id で重複排除してください。'],
    ['除外対象',
      '「重複」「closed」フラグが立っている候補者は fact_events 生成時に除外しています。' +
      '判定ロジックは isTruthyFlag_() を参照。'],
    ['個人情報',
      'email は既定で出力しません。EXPORT_EMAIL=true のときのみ raw_candidates に出力します。' +
      'その他の個人情報 (電話番号等) はシートに展開していません。'],
    ['データ鮮度',
      'Notion 同期は手動メニューまたは毎朝8時台の自動トリガーで実行されます。' +
      'sync_log シートに各実行の開始/終了/件数/エラーが記録されます。'],
  ];
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  sheet.setColumnWidth(1, 220);
  sheet.setColumnWidth(2, 720);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, rows.length, 2).setWrap(true);
}


/* ===========================================================================
 *  sync_log
 * ========================================================================= */

/** sync_log に 1 行追記する。 */
function logSync_(started, finished, job, status, count, message) {
  try {
    const ss = openSpreadsheet_();
    const sheet = getOrCreateSheet_(ss, CONFIG.SHEETS.SYNC_LOG);
    ensureHeader_(sheet, HEADERS[CONFIG.SHEETS.SYNC_LOG]);
    sheet.appendRow([
      formatDateTime_(started),
      formatDateTime_(finished),
      job,
      status,
      count,
      truncate_(message || '', 800),
    ]);
  } catch (e) {
    // ログ書き込み失敗は本処理を止めない
    console.error('logSync_ failed: ' + e);
  }
}


/* ===========================================================================
 *  ロック / トリガー / 初期設定
 * ========================================================================= */

/** LockService で多重起動を防ぎつつ fn を実行。UI 通知付き。 */
function runWithLock_(label, fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    safeToast_('他の処理が実行中のためスキップしました (' + label + ')');
    return;
  }
  try {
    safeToast_(label + ' を開始しました…');
    fn();
    safeToast_(label + ' が完了しました。');
  } catch (e) {
    safeToast_(label + ' でエラー: ' + errMessage_(e));
    throw e;
  } finally {
    lock.releaseLock();
  }
}

/** 毎朝8時台に自動同期するトリガーを設置 (重複設置を防止)。 */
function installDailyTrigger() {
  // 既存の同名トリガーを削除
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailySyncTrigger_') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('dailySyncTrigger_')
    .timeBased()
    .everyDays(1)
    .atHour(8) // 8 時台
    .create();
}

/** 時間主導トリガーから呼ばれる毎朝の同期 + 集計。 */
function dailySyncTrigger_() {
  runWithLock_('daily_refresh', refreshAll_);
}

/** 初期設定: UI から各プロパティを入力させる (空入力は既存値を維持)。 */
function promptForProperties_(ui) {
  const props = PropertiesService.getScriptProperties();

  const token = ui.prompt(
    '初期設定 (1/3)',
    'Notion インテグレーションのシークレットを入力 (変更しない場合は空のままOK):',
    ui.ButtonSet.OK_CANCEL);
  if (token.getSelectedButton() === ui.Button.OK && token.getResponseText().trim()) {
    props.setProperty(CONFIG.PROP.TOKEN, token.getResponseText().trim());
  }

  const defaultId = props.getProperty(CONFIG.PROP.SPREADSHEET_ID)
    || (SpreadsheetApp.getActiveSpreadsheet() ? SpreadsheetApp.getActiveSpreadsheet().getId() : '');
  const sid = ui.prompt(
    '初期設定 (2/3)',
    'スプレッドシートIDを入力 (空ならこのスプレッドシート: ' + defaultId + '):',
    ui.ButtonSet.OK_CANCEL);
  if (sid.getSelectedButton() === ui.Button.OK) {
    const v = sid.getResponseText().trim() || defaultId;
    if (v) props.setProperty(CONFIG.PROP.SPREADSHEET_ID, v);
  }

  const em = ui.prompt(
    '初期設定 (3/3)',
    'email 列を出力しますか？ true / false (既定: false):',
    ui.ButtonSet.OK_CANCEL);
  if (em.getSelectedButton() === ui.Button.OK && em.getResponseText().trim()) {
    props.setProperty(CONFIG.PROP.EXPORT_EMAIL,
      em.getResponseText().trim().toLowerCase() === 'true' ? 'true' : 'false');
  }
}

/**
 * コードから直接 Script Properties を登録したい場合のヘルパー。
 * 値を書き換えてからこの関数を手動実行する。
 * （機密値をコミットしないよう、実運用では空のままにしておくこと。）
 */
function setProperties_() {
  const props = PropertiesService.getScriptProperties();
  const values = {
    // NOTION_TOKEN:   'ntn_xxxxxxxxxxxxxxxxxxxx',
    // SPREADSHEET_ID: '1AbCdEfGhIjKlMnOpQrStUvWxYz',
    // EXPORT_EMAIL:   'false',
    // NOTION_VERSION: '2025-09-03',
  };
  Object.keys(values).forEach(function (k) {
    if (values[k]) props.setProperty(k, values[k]);
  });
  console.log('setProperties_ done. keys=' + Object.keys(props.getProperties()).join(','));
}


/* ===========================================================================
 *  日付 / 文字列 ユーティリティ
 * ========================================================================= */

function scriptTz_() {
  return Session.getScriptTimeZone() || 'Asia/Tokyo';
}

/** Notion の日付文字列/Date を Date に。失敗時 null。 */
function parseDate_(v) {
  if (!v && v !== 0) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const s = String(v).trim();
  if (!s) return null;
  // ISO 日付 (yyyy-MM-dd or full ISO) を想定
  const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s);
  return isNaN(d.getTime()) ? null : d;
}

/** Date を yyyy-MM-dd に。null は ''。 */
function normalizeDate_(v) {
  const d = parseDate_(v);
  return d ? formatDate_(d) : '';
}

function formatDate_(d) {
  return Utilities.formatDate(d, scriptTz_(), 'yyyy-MM-dd');
}

function formatDateTime_(d) {
  return Utilities.formatDate(d, scriptTz_(), 'yyyy-MM-dd HH:mm:ss');
}

/** 月曜始まりの週初日を返す。 */
function mondayOf_(d) {
  if (!d) return null;
  const copy = new Date(d.getTime());
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay(); // 0=日,1=月,...6=土
  const diff = (day === 0) ? -6 : (1 - day); // 月曜まで戻す
  copy.setDate(copy.getDate() + diff);
  return copy;
}

/** "id1; id2" 形式 (または改行/カンマ) を id 配列に分解。 */
function splitIds_(v) {
  if (!v) return [];
  return String(v)
    .split(/[;,\n]+/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length > 0; });
}

function truncate_(s, n) {
  s = String(s === null || s === undefined ? '' : s);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function errMessage_(e) {
  return (e && e.message) ? e.message : String(e);
}

/** UI が無い実行 (トリガー等) でも落ちない toast。 */
function safeToast_(msg) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (ss) ss.toast(msg, '採用集計', 5);
  } catch (e) {
    console.log('[toast] ' + msg);
  }
}


/* ===========================================================================
 *  テスト
 * ========================================================================= */

/**
 * Notion ページのモック。title プロパティ名に先頭スペースがある状態を再現。
 * @return {Object}
 */
function mockNotionPage_() {
  return {
    object: 'page',
    id: 'cand_0001',
    url: 'https://www.notion.so/cand_0001',
    last_edited_time: '2026-06-10T01:23:45.000Z',
    properties: {
      ' 応募者名': { // ← 先頭スペース付き title
        type: 'title',
        title: [{ plain_text: '山田 太郎' }],
      },
      '応募日': { type: 'date', date: { start: '2026-06-08' } },
      '応募媒体': { type: 'select', select: { name: 'Wantedly' } },
      '職種': {
        type: 'relation',
        relation: [{ id: 'job_aaa' }, { id: 'job_bbb' }],
      },
      '選考状況': { type: 'status', status: { name: '1次面談済' } },
      '1次面談日程': { type: 'date', date: { start: '2026-06-12' } },
      '2次面談日程': { type: 'date', date: null },
      '3次面談日程': { type: 'date', date: null },
      '採用日': { type: 'date', date: null },
      'トライアル': { type: 'multi_select', multi_select: [{ name: '実施予定' }] },
      '契約関連': { type: 'rich_text', rich_text: [{ plain_text: '業務委託' }] },
      '重複': { type: 'checkbox', checkbox: false },
      'closed': { type: 'checkbox', checkbox: false },
      'email': { type: 'email', email: 'taro@example.com' },
      'スコア(formula)': {
        type: 'formula',
        formula: { type: 'number', number: 42 },
      },
      '関連数(rollup)': {
        type: 'rollup',
        rollup: { type: 'number', number: 2, function: 'count' },
      },
    },
  };
}

/** flatten ロジックの簡易テスト。エディタから実行しログで確認。 */
function testFlattenNotionPage_() {
  const page = mockNotionPage_();
  const props = page.properties;
  const results = [];

  function check(label, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    results.push((ok ? 'PASS' : 'FAIL') + ' | ' + label +
      ' | actual=' + JSON.stringify(actual) +
      (ok ? '' : ' | expected=' + JSON.stringify(expected)));
    return ok;
  }

  check('title(先頭スペース対応)', resolveTitle_(props), '山田 太郎');
  check('date', flattenProperty_(props['応募日']), '2026-06-08');
  check('select', flattenProperty_(props['応募媒体']), 'Wantedly');
  check('relation', flattenProperty_(props['職種']), ['job_aaa', 'job_bbb']);
  check('status', flattenProperty_(props['選考状況']), '1次面談済');
  check('multi_select', flattenProperty_(props['トライアル']), ['実施予定']);
  check('rich_text', flattenProperty_(props['契約関連']), '業務委託');
  check('checkbox', flattenProperty_(props['重複']), false);
  check('email', flattenProperty_(props['email']), 'taro@example.com');
  check('formula(number)', flattenProperty_(props['スコア(formula)']), 42);
  check('rollup(number)', flattenProperty_(props['関連数(rollup)']), 2);

  // 行変換 (email OFF)
  const rowNoEmail = candidatePageToRow_(page, false);
  check('row: candidate_name', rowNoEmail[2], '山田 太郎');
  check('row: job_relation_ids(; 連結)', rowNoEmail[5], 'job_aaa; job_bbb');
  check('row: email OFF は空', rowNoEmail[15], '');

  // 行変換 (email ON)
  const rowEmail = candidatePageToRow_(page, true);
  check('row: email ON で出力', rowEmail[15], 'taro@example.com');

  // 月曜始まり (2026-06-08 は月曜)
  check('mondayOf(月曜)', formatDate_(mondayOf_(parseDate_('2026-06-08'))), '2026-06-08');
  // 2026-06-14 は日曜 → 同週の月曜は 06-08
  check('mondayOf(日曜)', formatDate_(mondayOf_(parseDate_('2026-06-14'))), '2026-06-08');

  const passed = results.filter(function (r) { return r.indexOf('PASS') === 0; }).length;
  const summary = '=== testFlattenNotionPage_: ' + passed + '/' + results.length + ' passed ===';
  console.log([summary].concat(results).join('\n'));
  return summary;
}
