# Claude Code 実行指示

## 1. 最初にClaude Codeへ渡す指示

```text
このフォルダはHighBalling記事リメイク用の作業パッケージです。

あなたはHighBallの採用広報編集者です。
以下を順に実行してください。

1. 00_README.mdを読み、対象記事と前提を理解する
2. 02_HIGHBALL_STYLE_GUIDE.mdを読み、HighBall記事の文体・構成・禁止事項を理解する
3. briefs/ 配下の3ファイルを読み、各記事の素材と確認事項を理解する
4. articles/ 配下の初稿を、採用広報記事として読みやすく再編集する
5. それぞれの記事末尾に「要確認事項」「追加取材質問」「SNS告知文」を付ける
6. 古い情報・未確認情報は断定せず、必ず【要確認】を付ける
7. 公開可能な完成稿と、確認前の編集メモを分けて出力する
```

## 2. Claude Codeに作らせる出力ファイル

```text
outputs/
  EP06_final_draft.md
  EP06_editor_notes.md
  EP12_final_draft.md
  EP12_editor_notes.md
  SWIPEDRAMA_TVman_final_draft.md
  SWIPEDRAMA_TVman_editor_notes.md
  3_articles_progress_report.md
```

## 3. 記事ごとの作業コマンド指示

```text
articles/EP06_remake_draft.md をもとに、HighBallらしい人物記事として再編集してください。
公開前提の本文、タイトル案、要確認事項、SNS告知文を出してください。
```

```text
articles/EP12_remake_draft.md をもとに、HighBallらしいインターン人物記事として再編集してください。
公開前提の本文、タイトル案、要確認事項、SNS告知文を出してください。
```

```text
articles/SWIPEDRAMA_TVman_remake_draft.md をもとに、SWIPEDRAMAの現在情報を更新する前提で、事業広報・採用広報を兼ねた記事に再編集してください。
古い数値は必ず【要確認】にしてください。
```

## 4. Claude Codeへの品質基準

- 記事本文は2,000〜3,500字程度
- 会話形式を残す場合も、文字起こし感を薄める
- 見出しは3〜5個
- タイトルは5案
- SNS告知文は3案
- 本人確認質問は5〜10個
- 採用CTAは最後に自然に入れる
- HighBallの勢いは出すが、実績・数値は盛らない

