# HighBalling記事リメイク 作業パッケージ

作成日：2026-07-08

## 目的
HighBallingのPodcast／既存HighBaller記事をもとに、Claude CodeでHighBallらしい人物記事・事業記事を作成するための実行パッケージです。

## 今回の対象
1. #6 俳優の卵が、出役ではなく裏方としてハイボールにJoinしたワケ
2. #12 起業の経験から、強くなるためにHighBallでのインターンを選んだ理由
3. テレビマンがSWIPEDRAMAに！

## 公開上で確認できた元記事
- #6 HighBaller：https://highballer.highball.me/podcast06/
- #6 Wantedly：https://www.wantedly.com/companies/company_7791489/post_articles/945290
- #12 HighBaller：https://highballer.highball.me/12-2/
- テレビマンがSWIPEDRAMAに！：https://highballer.highball.me/swipedrama0621/
- HighBaller記事一覧：https://highballer.highball.me/category/highballer/
- SWIPEDRAMA関連記事：https://highballer.highball.me/swipedrama0424/
- SWIPEDRAMA 2024年夏リリース予定PR：https://prtimes.jp/main/html/rd/p/000000007.000110023.html
- SWIPEDRAMA脚本コンテストPR：https://prtimes.jp/main/html/rd/p/000000008.000110023.html
- SWIPEDRAMA外部作品受け入れPR：https://prtimes.jp/main/html/rd/p/000000013.000155814.html

## 重要な前提
- 既存記事は文字起こし寄りなので、そのまま再利用せず、採用広報記事として再構成する。
- 公開時は本人・事業責任者の確認が必須。
- 2024年時点の情報は古い可能性があるため、現在情報へ更新する。
- 特にSWIPEDRAMAの話数、作品数、体制、役職、採用ポジション、URLは必ず最新版確認。

## フォルダ構成
```text
highballing_article_remake_pack/
  00_README.md
  01_CLAUDE_CODE_EXECUTION.md
  02_HIGHBALL_STYLE_GUIDE.md
  03_STATUS_BOARD.md
  articles/
    EP06_remake_draft.md
    EP12_remake_draft.md
    SWIPEDRAMA_TVman_remake_draft.md
  briefs/
    EP06_brief.md
    EP12_brief.md
    SWIPEDRAMA_TVman_brief.md
  prompts/
    master_article_generation_prompt.md
    style_analysis_prompt.md
    transcript_to_article_prompt.md
  checklists/
    publication_checklist.md
    interview_update_questions.md
```

## このパッケージでできること
- Claude Codeへそのまま読み込ませる
- 3記事分の初稿生成を開始する
- 本人確認項目を洗い出す
- 7/20までに初稿3本を作るための進行管理に使う

