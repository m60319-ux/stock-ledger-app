# 拾股（靜態網站）

拾股是個人投資紀錄 App 的網頁版。這個 repo 只放：

- 打包好的前端（HTML／CSS／JavaScript），由另一個私人 repo 產生；
- `data/prices/`：證交所與櫃買中心**全市場**每日收盤價（公開資料，只有日期、代號、收盤價、市場別）；
- `tools/fetch-prices.mjs` 與 `.github/workflows/pages.yml`：每個交易日抓收盤價並部署 GitHub Pages。

這裡**沒有任何帳本資料**。帳本存在使用者自己的 Google Drive，登入後只在瀏覽器裡讀寫（Google Drive API，權限 `drive.file`：只能存取本 App 建立的檔案）。

- 網站：https://m60319-ux.github.io/stock-ledger-app/
- 示範（假資料）：https://m60319-ux.github.io/stock-ledger-app/?demo=1

僅供記帳與回顧，不構成投資建議。
