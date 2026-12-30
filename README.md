# 自習室座位占用偵測系統（網頁版）

用 YOLO26 偵測人、椅子和個人物品，判斷每個座位是**空位**、**使用中**，還是**物品占位**。
模型直接在瀏覽器裡執行，不需要安裝，照片和影片不會上傳。

## 使用

1. **選擇影片**：點一部範例影片，或載入自己的照片、影片。
2. **設定座位**：在畫面上按住拖曳框出座位，或按「自動尋找座位」。
3. **執行偵測**：選模型後按「開始偵測」。第一次會下載模型（YOLO26n 約 5 MB、s 約 19 MB、m 約 41 MB）與執行程式，之後會留在瀏覽器裡。
4. **結果分析**：看速度、占用率、時間軸，並比較三個模型。

建議使用最新版的 Chrome、Edge 或 Safari。有顯示卡加速（WebGPU）時會自動使用，也可以在「偵測設定」改成 CPU。
紀錄只存在使用者自己的瀏覽器，換電腦或清除瀏覽器資料後就看不到。

## 放上 GitHub Pages

把這個資料夾的所有檔案放在 repository 的最上層，再到 Settings → Pages，Source 選「Deploy from a branch」，Branch 選 `main` 和 `/ (root)`。
學號、姓名和系統名稱寫在 `config.json`；`student_id` 和 `student_name` 留空字串就不會顯示。

在自己的電腦上測試時，要透過網頁伺服器開啟，不能直接點兩下 `index.html`：`python3 -m http.server 8000`，再開啟 <http://localhost:8000>。

## 和 Mac 版（第六版）的差別

- 座位判斷規則、抽取的影格、前處理和 NMS 都相同。五部範例影片用 YOLO26n 比對，座位狀態變化的時間完全一致。
- 影片解碼的顏色有極小的差異，因此個別偵測框的信心值會略有不同。
- 速度取決於使用者的裝置和瀏覽器，不能和 Mac 版的數據混在一起比較。
- 不支援 AVI；HEIC 照片只有 Safari 能開啟。

## 檔案

| 檔案 | 內容 |
|---|---|
| `index.html`、`css/style.css` | 版面與配色 |
| `js/app.js` | 操作流程、執行偵測、結果分析 |
| `js/seats.js` | 座位判斷邏輯 |
| `js/worker.js` | YOLO26 前處理、推論、後處理與計時 |
| `js/media.js` | 讀取照片與影片、繪圖、輸出影片 |
| `js/editor.js` | 座位編輯器 |
| `js/store.js` | 瀏覽器裡的紀錄、模型比較、CSV |
| `js/assets.js`、`assets.json` | 下載並快取模型；大檔切成 20 MB 以下的多份 |
| `js/isolate.js`、`sw.js` | 補上標頭，讓 CPU 模式能用多個核心 |
| `models/` | ONNX 格式的 YOLO26 權重 |
| `vendor/` | ONNX Runtime Web 1.31.1、Mediabunny 1.66.8 |
| `tests/` | 判斷邏輯的自動測試，執行 `node --test` |

## 授權

程式與 YOLO26 權重為 AGPL-3.0（見 `LICENSE`）。範例影片與其他元件的來源和授權見 `credits.html`。
