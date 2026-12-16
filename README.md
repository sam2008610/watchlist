<p align="center">
  <img src="docs/avatar.png" width="120" alt="">
</p>

<h1 align="center">待看清單 Watchlist</h1>

自架的電影、影集、動畫待看清單，片名和簡介以台灣用語（zh-TW）為主。

A self-hosted watchlist for movies, TV and anime, with Taiwan Mandarin (zh-TW) titles. Built on [TMDB](https://www.themoviedb.org/) and [AniList](https://anilist.co/).

<h1 align="center">加了那麼多，還是不會看⋯⋯</h1>

<p align="center">
  <img src="docs/demo.gif" width="320" alt="點封面展開詳細資料，背景換成該作品">
</p>

## 功能

- **封面牆**：點一下封面，詳細資料會在那一列下方展開。
- **背景**：打開作品時，背景換成那部作品的海報或劇照。
- **狀態**：想看 / 在看 / 看完 / 不能只有我看到 / 棄坑，另外有 1–5 星評分和筆記。
- **搜尋**：
  - 電影和影集用 TMDB，有台灣譯名、台灣演員譯名和繁中簡介。
  - 動畫用 AniList，每一季分開列出。台灣譯名從 TMDB 對應，季數從原名解析（例：`薬屋のひとりごと 第2期` → `藥師少女的獨語 第二季`）。找不到台灣譯名時，用 AniList 的中文別名，再經 [OpenCC](https://github.com/nk2028/opencc-js) 轉成繁體。
- **分享**：最多選 9 部，產生一張 JPG，在手機上可以直接分享。有兩種樣式：
  - **清單**：自訂標題，海報排成格子，下面附片名和年份。
  - **海報牆**：格子貼齊不留縫，每格用海報的主色當底色，放製作公司或播出平台、片名、集數和類型，下半部是劇照。
- **加到主畫面**：手機加到主畫面後，用起來像原生 app。
- **資料**：存在本機 SQLite，不需要任何雲端服務。

## 畫面

<table>
  <tr>
    <td align="center"><img src="docs/m-grid.jpg" width="240"><br><sub>封面牆</sub></td>
    <td align="center"><img src="docs/m-detail.jpg" width="240"><br><sub>展開詳細資料：背景換成該作品</sub></td>
    <td align="center"><img src="docs/m-rec.jpg" width="240"><br><sub>不能只有我看到</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/m-search.jpg" width="240"><br><sub>動畫搜尋：自動對應台灣譯名和季數</sub></td>
    <td align="center"><img src="docs/m-pick.jpg" width="240"><br><sub>分享：選最多 9 部</sub></td>
    <td align="center"><img src="docs/share-output.jpg" width="240"><br><sub>分享圖：清單</sub></td>
  </tr>
</table>

分享圖：海報牆

<img src="docs/share-wall.jpg" width="480" alt="海報牆樣式的分享圖">

桌面版：

<img src="docs/desktop.jpg" width="100%" alt="桌面版">

## 執行

需要 Node.js 22.5 以上（用到內建的 `node:sqlite`）。

```sh
git clone https://github.com/sam2008610/watchlist.git
cd watchlist
npm install
cp .env.example .env    # 填入 TMDB API key（免費申請：https://www.themoviedb.org/settings/api）
npm start               # http://127.0.0.1:3000
```

| 環境變數 | 預設值 | 說明 |
| --- | --- | --- |
| `PORT` | `3000` | |
| `HOST` | `127.0.0.1` | 只聽本機。要讓其他裝置連進來，建議用 Tailscale Serve 或反向代理，不要直接改成 `0.0.0.0` |
| `DATA_DIR` | `./data` | SQLite 資料庫的位置 |
| `TMDB_API_KEY` | | v3 API key 或 v4 Read Access Token。沒有填的話，只能搜尋動畫 |
| `OBSIDIAN_VAULT` | | 選填。Obsidian vault 資料夾的路徑，用來串接心得筆記（見下方） |
| `OBSIDIAN_FOLDER` | vault 根目錄 | 選填。從 app 建立的心得要放在哪個子資料夾 |

### 串接 Obsidian 心得筆記

設定 `OBSIDIAN_VAULT` 之後，展開作品時會顯示對應的心得筆記，包括評分（例如 `個人評分：9/10`）、標籤和摘要，點一下就會用 Obsidian 打開。還沒寫心得的作品，可以一鍵從範本建立一篇。

對應規則：
1. frontmatter 寫了 `watchlist: tmdb:tv:105248` 的筆記，直接對應到那部作品。從 app 建立的筆記會自動加上這一行。
2. 其他筆記用檔名比對：檔名包含作品的中文或原文片名就算對到，忽略空白和標點符號。

vault 可以放在 iCloud 雲碟，或用 Obsidian Sync 同步，手機上寫的心得也會出現在這裡。

**沒有登入機制**：這個 app 是設計給自己一個人在私人網路裡用的，例如透過 [Tailscale](https://tailscale.com/) 連回家裡的電腦。請不要直接開放到公網。

## 架構

```
server.js        API 路由與 SQLite schema
sources.js       TMDB / AniList 查詢，統一資料格式，處理台灣譯名的對應
notes.js         Obsidian 心得筆記的對應、預覽與建立
lib/server.js    零依賴的小型 HTTP 框架
public/          前端（純 HTML / CSS / JS，不需要建置）
```

## 資料來源與聲明

- 電影和影集資料來自 [TMDB](https://www.themoviedb.org/)。This product uses the TMDB API but is not endorsed or certified by TMDB.
- 動畫資料來自 [AniList](https://anilist.co/)。

## License

[MIT](LICENSE)
