# article-list-embed

自分の記事一覧を自動取得して並べる、汎用の埋め込みウィジェット。

- 用途は `configs/<id>.json` でパラメータ化する。新しい用途は設定ファイルを1つ足すだけ。
- GitHub Actions が1日1回クロールして `data/<id>.json` を再生成し、GitHub Pages へデプロイする。
- 埋め込み側は同じドメインの JSON を読むだけなので CORS の問題がない。

## 埋め込み

```html
<iframe src="https://mozk-umino.github.io/article-list-embed/embed.html?c=<用途ID>&n=5&date=1&title=見出し"
  width="100%" height="300" frameborder="0"></iframe>
```

| パラメータ | 意味 |
|---|---|
| `c` | 用途ID（`configs/` のファイル名から `.json` を除いたもの） |
| `n` | 表示件数（省略時は設定側の `limit`） |
| `date` | `1`=日付表示（既定） / `0`=非表示 |
| `title` | 見出し文（省略可） |

## 設定ファイル

```json
{
  "id": "pokepoke-decks-articles",
  "source": { "type": "hatena-sitemap", "url": "https://mozukuofsea.hateblo.jp/sitemap.xml" },
  "filter": {
    "rules": [
      { "linkContains": "mozk-poke2-qr/?" },
      { "linkContains": "mozk-poke2-qr", "titleContainsAny": ["デッキ"], "titleNotContainsAny": ["ツール"] }
    ],
    "excludeUrls": ["https://mozukuofsea.hateblo.jp/entry/20261006/1791256899"]
  },
  "sort": "published-desc",
  "limit": 20
}
```

- `source.type`: `hatena-sitemap` / `sitemap` / `atom` / `rss`
- `filter.rules`: ルールの配列。1ルール内は AND、いずれかのルールに合えば採用
  - `linkContains`: 本文HTMLにこの文字列を含む（例：自作ツールへのリンクがある記事＝そのツールの利用記事群）
  - `titleContainsAny` / `titleNotContainsAny`: タイトル条件
  - `urlContainsAny`: URL条件
- `filter.includeLinkContains`（ルールなしの場合の簡易指定も可）
- `filter.excludeUrls`: 除外する記事URL
- `sort`: `published-desc`（新しい順）
- `limit`: 最大件数

## 手動実行

```bash
node scripts/generate.mjs
```

## 用途一覧

- `pokepoke-decks-articles`：ポケポケのデッキ紹介記事（QRツールのリンクを含む、はてなブログの記事）
