# 採用数値 自動集計基盤 (Notion × Google スプレッドシート)

Notion をデータベース、Google スプレッドシートをフロントエンドとして、採用数値を
**週次・月次で自動集計**する Google Apps Script (GAS) 実装です。

- データソース: Notion「応募者DB」「職種DB」(`data_sources/{id}/query` API)
- 集計先: Google スプレッドシート (raw → bridge → fact → weekly/monthly → dashboard)
- 自動化: 毎朝8時台の時間主導トリガーで同期＋集計

メイン実装は [`Code.gs`](./Code.gs) の 1 ファイルに集約しています。

---

## 1. 初期設定手順

1. **集計用スプレッドシートを作成**し、URL の `/d/<ここ>/edit` からスプレッドシートIDを控える。
2. **Notion インテグレーションを作成** (https://www.notion.so/my-integrations) し、
   "Internal Integration Secret"（`ntn_...` または `secret_...`）を控える。
3. **Notion 側で DB をインテグレーションに共有**（手順は §4 参照）。
4. スプレッドシートの **拡張機能 → Apps Script** を開き、`Code.gs` の内容を貼り付けて保存。
   - `appsscript.json` も合わせて反映するとタイムゾーンが `Asia/Tokyo` になります。
5. **Script Properties を登録**（いずれか）
   - メニュー「採用集計 → 初期設定」からダイアログ入力（推奨）、または
   - エディタで `setProperties_()` の値を一時的に書き換えて手動実行（**コミットしないこと**）。
6. スプレッドシートを開き直す → カスタムメニュー **「採用集計」** が表示される。
7. 「採用集計 → 初期設定」でシート雛形を生成（必要なら自動トリガーも設置）。
8. 「採用集計 → 全更新」で **Notion 同期 → 集計 → ダッシュボード**まで一括実行。
9. 動作確認: エディタで `testFlattenNotionPage_()` を実行し、ログが全 PASS であることを確認。

---

## 2. 必要な Script Properties

| キー | 必須 | 説明 |
|------|------|------|
| `NOTION_TOKEN` | ✅ | Notion インテグレーションのシークレット。コードに直書きしない。 |
| `SPREADSHEET_ID` | ✅ | 集計先スプレッドシートID。 |
| `EXPORT_EMAIL` | 任意 | `true` のとき `raw_candidates` に email 列を出力。既定（未設定）は出力しない。 |
| `NOTION_VERSION` | 任意 | `Notion-Version` ヘッダ。未設定時は `2025-09-03` を使用。 |

> Data Source ID（応募者DB / 職種DB）は機密ではないため `CONFIG.DATA_SOURCE` にコード定義済み。

---

## 3. Notion 側で Integration を DB に共有する手順

1. https://www.notion.so/my-integrations で **New integration** を作成（Internal）。
   - Capabilities は最低 **Read content** を有効化。
2. 「応募者DB」をフルページで開く → 右上 **[...] → 接続（Connections） → 作成した Integration を選択**。
3. 「職種DB」でも同様に Integration を接続。
4. **共有しないと API から `object_not_found` / 404** になります。DB を複製・再作成した場合は再共有が必要。
5. 応募者DB↔職種DB の relation を辿る必要があるため、**両方の DB** を共有すること。

---

## 4. スプレッドシートのタブ構成

| シート | 役割 | 主な列 |
|--------|------|--------|
| `config` | 設定状況の可視化（機密はマスク） | キー / 値 / 説明 |
| `raw_candidates` | 応募者DBの flatten 結果 | page_id, url, candidate_name, apply_date, source, job_relation_ids, selection_status, 各面談日, hired_date, trial, contract, duplicate, closed, email, last_edited_time |
| `raw_jobs` | 職種DBの flatten 結果 | page_id, url, position, company, business, urgent, overview, reward, 各面談官, last_edited_time |
| `bridge_candidate_job` | 候補者×職種の多対多展開 | candidate_id, job_id, candidate_url, job_url |
| `fact_events` | イベント long 形式 | candidate_id, job_id, event_type, event_date, source, selection_status, candidate_url, job_position, company, business |
| `weekly_summary` | 週次集計（月曜始まり） | week_start, applications, first/second/third_interviews, hires, apply_to_hire_rate, by_source, by_job, by_company |
| `monthly_summary` | 月次集計（yyyy-MM） | year_month, （週次と同列） |
| `dashboard` | 最新週次/月次のサマリ表示 | 指標ラベル / 値 |
| `sync_log` | 実行ログ | started_at, finished_at, job, status, fetched_count, message |
| `definitions` | 指標定義・注意書き | 項目 / 定義 |

### event_type 一覧

`application` / `first_interview_scheduled` / `second_interview_scheduled` /
`third_interview_scheduled` / `hired`

---

## 5. メニュー / 関数対応

| メニュー | 関数 |
|----------|------|
| Notion同期 | `syncNotionCandidates` + `syncNotionJobs` + `buildCandidateJobBridge` + `buildFactEvents`（`syncAll_`） |
| 週次集計更新 | `buildWeeklySummary` |
| 月次集計更新 | `buildMonthlySummary` |
| 全更新 | `refreshAll_`（同期＋週次＋月次＋ダッシュボード） |
| 初期設定 | `menuInitialSetup`（プロパティ入力 + シート生成 + トリガー設置） |

自動同期トリガーは `installDailyTrigger()` で毎朝8時台に設置（`dailySyncTrigger_` → `refreshAll_`）。

---

## 6. 既知の制約

- **二重カウント**: 1 候補者が複数職種（relation）に紐づく場合、`bridge` / `fact_events` で
  職種ごとに行が複製され、全体の応募数・採用数も重複計上され得ます。ユニーク数が必要な場合は
  `candidate_id` で重複排除してください（`definitions` シートに明記）。
- **面談「設定」ベース**: 面談カウントは各「面談日程」に日付が入っているか（=設定済み）で判定します。
  実施有無・キャンセルは区別しません。
- **重複/closed の除外**: `重複` / `closed` フラグが立つ候補者は `fact_events` 生成時に除外します
  （判定は `isTruthyFlag_()`）。`raw_candidates` には残ります。
- **GAS 実行時間 6 分制限**: 件数が数千を超えると 1 回の実行で完了しない可能性があります。
  その場合は同期と集計を分割実行してください。
- **Notion API レート**: 約 3 req/sec。429/5xx は指数バックオフでリトライ（最大 6 試行）。
- **プロパティ名依存**: Notion 側のプロパティ名を変更したら `CONFIG.CANDIDATE_PROPS` /
  `CONFIG.JOB_PROPS` を更新してください。title のみ型検出のため名前変更に強い（先頭スペース対応済み）。
- **日付タイムゾーン**: 集計は `Asia/Tokyo`（`appsscript.json`）基準。

---

## 7. 将来追加すべき Notion 項目（拡張候補）

- **辞退/不採用の理由・日付**: 歩留まり分析とファネル離脱要因の可視化に必要。
- **各面談の合否ステータス**: 「設定」ではなく「通過率」を出すために、面談ごとの結果フィールド。
- **応募経路の詳細（媒体内キャンペーン/エージェント名）**: 媒体別 ROI の精緻化。
- **オファー提示日 / 内定承諾日**: hired との差分でオファー承諾率を算出。
- **担当リクルーター**: 担当者別パフォーマンス集計。
- **想定/実コスト（媒体費・エージェントフィー）**: 1 採用あたりコスト（CPH）算出。
- **入社予定日 / 入社実績**: 採用→入社の確定率、立ち上がりリードタイム。
- **候補者の希望年収 / 提示年収**: 条件ギャップ分析。

これらを追加する際は `CONFIG.*_PROPS` にマッピングを足し、`fact_events` の `event_type` と
集計ロジック（`aggregateEvents_`）を拡張してください。
