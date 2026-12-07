# FakeVisualStudio

以 Node.js（Electron）撰寫的程式與專案編輯器，目標是編輯 Visual Studio 專案（內建 HTML / ASP.NET WebUI 所見即得設計器）。

支援語言：VB.NET、C#、Java、Node.js、JavaScript、PHP

## 目前版本：3.1（支援專案／方案右鍵範圍搜尋、WebUI 所見即得設計器與屬性面板、Visual Studio 經典操作體驗、多方案／多視窗、暗色與亮色模式）

### 第 1 階段：基礎編輯器

- 開啟資料夾、檔案樹（延遲載入、鍵盤上下左右操作）、最近開啟清單
- Monaco 多分頁編輯（單擊為預覽分頁、雙擊或修改後固定）
- 語法上色：VB、C#、Java、JS/TS、PHP、XML（.vbproj/.csproj/.config/.resx）、HTML、CSS、SQL、JSON 等
- **編碼偵測**：BOM、UTF-8、Big5（CP950）、GBK、Shift-JIS、UTF-16；存檔時照原編碼與 BOM 寫回
- **換行保留**：CRLF / LF 照原樣存回；混合換行會在狀態列標示
- 狀態列可切換：以編碼重新開啟、以編碼儲存、行尾序列、語言模式、縮排
- Big5 檔存入無法表示的字元（例如 emoji）時會警告，可改存 UTF-8
- 其他程式修改了已開啟的檔案：沒改過的分頁自動重新載入；有改過的存檔時詢問是否覆寫
- 關閉分頁或視窗時提醒未儲存的檔案
- 深色 / 淺色主題、字型大小、自動換行

### 第 2 階段：編輯增強

- **跨檔搜尋與取代**（⇧⌘F / Ctrl+Shift+F）：大小寫、全字（中文也適用）、規則運算式；可設定包含 / 排除的檔案
  - 每個檔案依自己的編碼（Big5、UTF-8…）搜尋；取代後照原編碼、BOM、換行寫回
  - 已開啟的檔案用編輯器內容搜尋（含未存檔的修改），取代後可復原、需再存檔
  - Big5 檔若取代成 Big5 無法表示的字元，該檔案會略過並列出
  - 預設排除 node_modules、bin、obj、dist、vendor、target、packages 等
- **快速開檔**（⌘P / Ctrl+P）：模糊比對檔名；`Form1.vb:120` 直接跳行；`:` 跳行；`@` 跳到符號（⌘T / Ctrl+T）
- **大綱**：方案總管下方列出類別、方法、屬性、欄位…，游標移動時自動標示；VB.NET、C#、Java、PHP、JS/TS 內建解析，有語言伺服器時改用伺服器的結果
- **自動完成**：所有開啟檔案的字詞、各語言關鍵字、程式片段（VB：Sub、Function、Property、If、For Each、Select Case、Try、Using、SqlQuery、SqlExec…；C#：prop、ctor、foreach、sqlquery…；Java：main、sout、fori、jdbc…；PHP：function、foreach、pdo…）
- **VB.NET 自動補 End**：輸入 `Sub`、`Function`、`If … Then`、`For`、`For Each`、`While`、`Do`、`Select Case`、`Try`、`Using`、`With`、`Class`… 後按 Enter，自動補上對應的 `End …` / `Next` / `Loop` 並縮排
- **語言伺服器（LSP）接口**：設定好就有智慧提示、錯誤檢查、移至定義（F12）、尋找參考（⇧F12）、重新命名（F2）、懸停說明等；狀態列右下角顯示伺服器狀態

## 需求

- Node.js 20 以上（建議 22 或 24）
- macOS 或 Windows
- 選用：Git（原始檔控制）、.NET SDK 6 以上（VB／C# 智慧提示、建置、偵錯）、netcoredbg（.NET 偵錯）

## 安裝與執行

```bash
cd FakeVisualStudio
npm install        # 第一次執行；會下載 Electron、esbuild、node-pty（終端機）
npm start          # 打包前端後啟動
npm start -- /path/to/專案資料夾   # 直接開啟指定資料夾
```

其他指令：

```bash
npm test               # 單元測試
node build.mjs --watch # 修改前端程式時自動重新打包（搭配選單「檢視 → 重新載入視窗」）
```

## 打包成執行檔

執行檔產生在 `release` 資料夾（不必安裝 Node.js 就能執行）。第一次打包前先執行 `npm install`。

| 平台 | 指令 | 產生的檔案 |
|---|---|---|
| Windows | `npm run build:win` | 在 Windows 上：`FakeVisualStudio-3.1.0-Setup.exe`（安裝程式）、`-Portable.exe`（免安裝單一檔）、`-win-x64.zip`<br>在 Mac 上：`-Portable.exe` 與 `-win-x64.zip`（安裝程式需要在 Windows 上打包） |
| macOS | `npm run build:mac`（只能在 Mac 上） | `FakeVisualStudio-3.1.0-mac-arm64.dmg`、`.zip`（目前這台 Mac 的架構） |
| macOS（Apple Silicon＋Intel） | `npm run build:mac-all` | arm64 與 x64 各一份 |

`npm run build` 只打包前端（開發用），不會產生執行檔。

說明：

- macOS 版使用臨時簽章（ad-hoc），在打包的那台 Mac 可以直接開；複製到別台 Mac 時，第一次請按右鍵 →「打開」，
  或到「系統設定 → 隱私權與安全性」允許
- Windows 版沒有數位簽章，第一次執行時 SmartScreen 會提示，按「其他資訊 → 仍要執行」
- Portable.exe 每次啟動要先解壓縮，比較慢；常用的話建議用安裝程式或解壓縮 zip
- 打包後的程式設定與開發版共用（同一個使用者資料夾），語言伺服器、中斷點等設定都會沿用

### 雙擊 .sln 用 FakeVisualStudio 開啟

打包後的程式會向系統登記可以開啟 `.sln`、`.slnx`、`.vbproj`、`.csproj`。

**macOS**

1. `npm run build:mac`，打開 `release` 裡的 `.dmg`，把 FakeVisualStudio 拖到「應用程式」資料夾
2. 從「應用程式」開啟 FakeVisualStudio 一次（讓系統登記）
3. 在 Finder 對任一個 `.sln` 按右鍵 →「取得資訊」→「打開檔案的應用程式」選 FakeVisualStudio →「全部更改…」
   （.vbproj、.csproj 想要的話也各做一次）
4. 之後雙擊就會用 FakeVisualStudio 開啟；程式已經開著時，會在原本的視窗開啟

如果選單裡找不到 FakeVisualStudio，可在終端機重新登記：

```bash
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f /Applications/FakeVisualStudio.app
```

**Windows**

在 Windows 上 `npm run build:win` 產生的安裝程式（Setup.exe）安裝後會自動登記，雙擊 `.sln` 就會開啟；
若之前設定過用其他程式開啟，對 `.sln` 按右鍵 →「開啟檔案」→「選擇其他應用程式」選 FakeVisualStudio 並勾選「一律使用」。
免安裝版（Portable.exe、zip）不會登記，但可以把 `.sln` 拖到程式圖示上開啟。

### 第 3 階段：方案與專案讀取

- **開啟方案或專案**（⇧⌘O / Ctrl+Shift+O）：`.sln`、`.slnx`、`.vbproj`、`.csproj`、`.fsproj`、`.njsproj`、`.phpproj`
  - 也可以在資料夾檢視雙擊 `.sln`，或點方案總管上方的提示列；命令列 `npm start -- 路徑/OrderSystem.sln`
  - 方案總管的結構與 Visual Studio 相同：方案 → 方案資料夾 → 專案 → 參考 / My Project / 資料夾 / 檔案
  - `Form1.Designer.vb`、`Form1.resx` 收在 `Form1.vb` 底下（依 DependentUpon，或 SDK 專案的命名慣例）
  - 舊式專案只列出專案檔裡有的檔案；找不到的檔案、無法載入的專案以 ⚠ 標示；連結的檔案（Link）有連結圖示
  - SDK 型專案（.NET 5 以後）自動包含資料夾內的檔案，參考改為「相依性」（架構、套件、專案）
  - 「顯示所有檔案」（眼睛圖示）：列出不在專案中的檔案（淡色斜體）與 bin、obj
  - 專案列右側的按鈕可直接編輯專案檔；存檔後方案總管自動重新整理
- **資料夾的專案檢視**：開啟一般資料夾時自動找出專案
  - **Maven**（pom.xml，多模組會巢狀顯示）、**Gradle**（settings.gradle / build.gradle）：相依性、Java 套件檢視（`com.abc.mes`），`src/main/java`、`src/main/resources`、`src/test/java` 分開列出，略過 target、build
  - **Node.js**（package.json）：dependencies / devDependencies、npm 指令碼，略過 node_modules
  - **PHP**（composer.json）：require / require-dev、composer 指令碼，略過 vendor
  - 沒有 .sln 的 .vbproj / .csproj 也會列為專案
- 方案總管上方的按鈕可在「專案檢視」與「資料夾檢視」間切換（會記住選擇）

### 第 4 階段：方案與專案編輯

在方案總管或資料夾檢視按**右鍵**，或用鍵盤：F2 重新命名、Delete（⌘⌫）刪除、⌘X / ⌘V 剪下貼上、⇧⌘A 新增項目。

- **新增項目**：依專案語言列出範本，預設名稱自動遞增（Form1 → Form2）
  - VB.NET：類別、模組、介面、Windows Form、使用者控制項（Form 會產生 `.vb`、`.Designer.vb`、`.resx` 三個檔）
  - C#：類別、介面、列舉、Windows Form；命名空間依專案 RootNamespace 與資料夾推算
  - Java：類別、介面、列舉、record，自動帶入 package；Node.js：模組、Express 路由；PHP：檔案、類別
  - 共通：HTML、CSS、JSON、XML、SQL、文字檔、Markdown、App.config、自訂檔名
  - .NET 檔案用 UTF-8（含 BOM）＋ CRLF，與 Visual Studio 新增的檔案一致
- **新增資料夾、重新命名、刪除、剪下貼上（搬移）**
  - 舊式專案（.NET Framework）同步更新 `<Compile Include>`、`<EmbeddedResource>`、`<DependentUpon>`、`<Folder Include>`
  - 改名 `Form1.vb` 時，`Form1.Designer.vb`、`Form1.resx` 與類別名稱一起改；刪除、搬移也會帶著相依檔
  - 刪除會移到垃圾桶（可復原）；「從專案中排除」只改專案檔、不刪檔；「顯示所有檔案」時可「加入至專案」
  - 已開啟的分頁會跟著換路徑，未儲存的修改會保留
  - Java：搬到其他套件資料夾時更新 package；「重新命名套件」會搬移檔案並更新整個專案的 import
- **方案**：新增專案（SDK 型 VB / C#：類別庫、主控台、Windows Forms；.NET 10 / 9 / 8）、加入現有專案、新增方案資料夾、從方案移除（專案檔不刪除）；組態區段與巢狀設定一起寫入
- **參考與套件**
  - .NET：專案參考、組件參考（可選 DLL，寫入 HintPath）、NuGet 套件（PackageReference）；使用 packages.config 的舊專案請用 Visual Studio 或 nuget.exe
  - npm（dependencies / devDependencies）、Composer（require / require-dev）、Maven（pom.xml）、Gradle（build.gradle）
  - 「查詢最新版」會向 NuGet、npm、Packagist、Maven Central 查詢；加入後請在終端機執行 `npm install` 等指令下載
- **只改需要的那幾行**：專案檔、方案檔都在原文上插入或刪除，保留縮排、CRLF、BOM、註解與屬性順序；在編輯器裡有未儲存的修改時會先請你存檔

### 第 5 階段：建置與執行

- 下方面板（⌘J 切換）：問題、輸出、終端機三個分頁，可拖拉調整高度
- 選單「建置」：建置（⇧⌘B）、重建、清除、執行（不偵錯）、執行目前檔案（⌥⌘N）、檢查目前檔案語法、執行工作…（⌥⌘T）、組態 Debug／Release
- 依目前檔案所屬專案自動選擇指令：

| 專案 | 建置 | 執行 |
|---|---|---|
| .sln / SDK 樣式 .vbproj / .csproj | `dotnet build -c Debug` | `dotnet run --project …`（啟始專案或第一個 Exe 專案） |
| 舊式 .vbproj / .csproj（.NET Framework） | Windows：用 vswhere 找到的 MSBuild；macOS 無法建置（會提示） | |
| Maven | `mvnw` 或 `mvn compile` | `exec:java`（以目前檔案的 main 類別） |
| Gradle | `gradlew` 或 `gradle build` | `run`（有 application 外掛時） |
| npm（npm／yarn／pnpm） | `build` 指令碼 | `start` 指令碼或 `node main` |
| composer | `composer install` | `php -S localhost:8000` |
| 單一檔案 | `node --check`、`php -l`、`javac` | `node`、`php`、`java`、`python`、`sh`、`powershell`、`cmd` |

- 建置輸出顯示在「輸出」分頁；執行（伺服器、互動程式）開在新的終端機分頁
- 錯誤清單：解析 MSBuild／dotnet、tsc、Maven、javac、Kotlin、PHP、Node 的錯誤訊息，顯示在「問題」分頁，點選跳到檔案位置，編輯器同時畫出紅色波浪線
- 狀態列左下顯示錯誤／警告數（點選開問題分頁）、執行中的工作數；右下可切換 Debug／Release
- 方案總管右鍵：專案「建置／重建／清除／執行／執行工作…／設定為啟始專案」（啟始專案以粗體顯示），方案「建置方案／重建方案／清除方案」；雙擊 npm／composer 指令碼直接執行
- 終端機：macOS 用登入 shell（zsh），Windows 用 PowerShell；可開多個，用下拉選單切換。建置工作在 Windows 用 cmd.exe 執行
- 執行前會先全部儲存；停止會結束整個程序樹
- 找不到指令（例如沒裝 dotnet、mvn、php）時，輸出會提示要安裝哪個工具

### 第 6 階段：智慧提示、偵錯、Git

**VB.NET／C# 智慧提示（內建 Roslyn 語言服務）**

- 第一次開啟 .vb／.cs 檔會詢問是否建置語言服務（使用 .NET SDK 內附的 Roslyn，不必另外下載套件，約 1 分鐘，只需一次）。
  之後也可以點狀態列右下角的 LSP 圖示 →「建置 VB／C# 語言服務」
- 功能：自動完成（打 `.`、`As ` 時自動跳出）、參數提示（含中文說明）、滑鼠提示、錯誤與警告波浪線（中文訊息）、
  移至定義（F12）、尋找所有參考（⇧F12）、重新命名（F2，VB 與 C# 專案互相參考也會一起改）、格式化文件
- 自動讀取 .sln／.slnx 與 .vbproj／.csproj：SDK 樣式與舊式專案、專案參考、NuGet 套件（建置過一次後）、
  VB 的 Imports、Option Strict／Explicit／Infer、C# 的 ImplicitUsings
- .NET Framework 專案（WinForms 等）：macOS 會下載 .NET Framework 4.8 參考組件來辨識型別；
  下載失敗時只檢查語法，自動完成等仍可使用
- Big5 檔案：未開啟的檔案若不是 UTF-8，以設定的 `fallbackEncoding`（預設 Big5）讀取
- 原始碼在 `tools/roslyn`，建置結果放在使用者資料夾的 `roslyn`；更新程式後會自動提示重新建置

**偵錯（選單「偵錯」、側邊欄「執行與偵錯」）**

- 開始偵錯 F5（暫停時為繼續）、啟動但不偵錯 Ctrl+F5、停止 ⇧F5、重新啟動 ⇧⌘F5、
  不進入函式 F10、逐步執行 F11、跳離函式 ⇧F11、全部中斷 F6、切換中斷點 F9
- 點行號左邊的空白處設中斷點（右鍵可設定條件或停用），編輯時中斷點會跟著移動，關閉程式後仍保留
- 變數（可展開物件與陣列）、監看式、呼叫堆疊（點選切換框架）、中斷點清單、例外狀況中斷設定
- 暫停時滑鼠停在變數上會顯示值；下方「偵錯主控台」（⇧⌘Y）顯示程式輸出，並可輸入運算式求值
- 偵錯對象：目前開啟的 .js 檔 → npm 專案的進入點（main 或 start 指令碼）→ .NET 啟始專案
- **Node.js**：內建，不需安裝其他東西
- **VB.NET／C#（.NET 5 以上）**：會先建置，再用 [netcoredbg](https://github.com/Samsung/netcoredbg)（開放原始碼）偵錯。
  第一次會請你選擇 netcoredbg 執行檔：
  - Windows：官方 `netcoredbg-win64.zip`
  - macOS Apple Silicon：官方沒有 arm64 版本，請用社群編譯版（例如 GitHub 上的 netcoredbg-macOS-arm64），
    第一次執行若被擋下，到「系統設定 → 隱私權與安全性」允許
  - 也可以放在 PATH 中，或使用者資料夾的 `netcoredbg` 子資料夾，會自動找到
- 不支援：.NET Framework 專案（netcoredbg 只支援 .NET Core／.NET 5+，請用 Ctrl+F5 執行）、PHP、Java 的偵錯

**Git（側邊欄「原始檔控制」⌃⇧G、選單「Git」）**

- 分成「合併衝突／暫存的變更／變更」，每個檔案可開啟差異、暫存、取消暫存、捨棄；輸入訊息後 ⌘Enter 提交
  （沒有暫存時可一鍵全部暫存並提交），也可以修改上一次提交（amend）
- 差異比較分頁：並排或內嵌、上一個／下一個變更；工作樹那一邊可以直接編輯存檔（Big5 檔案也能正確比較）
- 編輯器行號旁的變更標記（綠＝新增、藍＝修改、紅三角＝刪除），點一下可還原這段變更
- 檔案總管與方案總管用顏色與字母標示狀態（M 修改、A 新增、U 未追蹤、D 刪除、! 衝突）
- 狀態列左下顯示分支與領先／落後的提交數，點選切換或建立分支（含遠端分支）
- 拉取、推送、擷取、同步，輸出顯示在「輸出」分頁；需要帳號密碼時請先在終端機執行一次（之後會記住）
- 檔案與整個存放庫的提交歷程記錄，可和目前的檔案比較
- 資料夾還不是存放庫時可直接「初始化存放庫」；提交前若沒設定名稱與 Email，會提示 `git config` 指令

## 語言伺服器設定

選單「檔案 → 偏好設定 → 語言伺服器設定…」會在編輯器裡開啟 `languageServers.json`，把要用的伺服器 `enabled` 改成 `true`、填好 `command` 後存檔即生效。

| 語言 | 建議的伺服器 | 安裝 | 設定 |
|---|---|---|---|
| PHP | Intelephense | `npm install -g intelephense` | `"command": "intelephense", "args": ["--stdio"]` |
| Java | Eclipse JDT LS | `brew install jdtls`（需 JDK 21 以上） | `"command": "jdtls"` |
| C#（替代） | OmniSharp | 從 GitHub 下載 omnisharp-roslyn | 停用 `roslyn`，設定 `"command": "/完整路徑/OmniSharp", "args": ["-lsp"]` |
| VB.NET／C# | 內建 Roslyn（`roslyn` 項目，預設啟用） | 需要 .NET SDK 6 以上，第一次使用時自動建置 | 不必設定 |
| JS / Node.js | 不需要，Monaco 已內建 | | |

注意事項：

- 狀態列的 LSP 圖示：✓ 執行中、旋轉 啟動或索引中、✕ 錯誤（點選可重新啟動、看記錄）、⊘ 此語言未設定
- 從 Dock 啟動時，程式會自動向登入 shell 取得 PATH（nvm、Homebrew 安裝的指令才找得到）
- 外部語言伺服器（PHP、Java 等）讀取「未開啟」的檔案時一律當成 UTF-8；Big5 檔裡的中文在伺服器端可能是亂碼（不影響已開啟的檔案與存檔）。內建的 Roslyn 會自動判斷
- 記錄檔在 userData 的 `logs/lsp-<名稱>.log`

## 快速鍵

| 功能 | macOS | Windows |
|---|---|---|
| 開啟方案或專案 | ⇧⌘O | Ctrl+Shift+O |
| 開啟資料夾 | ⌥⇧⌘O | Ctrl+Alt+Shift+O |
| 開啟檔案 | ⌘O | Ctrl+O |
| 新增項目 | ⇧⌘A | Ctrl+Shift+A |
| 方案總管：重新命名 / 刪除 | F2 / ⌘⌫ | F2 / Delete |
| 儲存 / 全部儲存 | ⌘S / ⌥⌘S | Ctrl+S / Ctrl+Alt+S |
| 關閉分頁 | ⌘W | Ctrl+W |
| 切換分頁 | Ctrl+Tab | Ctrl+Tab |
| 快速開檔 | ⌘P | Ctrl+P |
| 移至檔案中的符號 | ⌘T | Ctrl+T |
| 在檔案中尋找 / 取代 | ⇧⌘F / ⇧⌘H | Ctrl+Shift+F / Ctrl+Shift+H |
| 方案總管 | ⇧⌘E | Ctrl+Shift+E |
| 移至定義 / 尋找參考 / 重新命名 | F12 / ⇧F12 / F2 | F12 / Shift+F12 / F2 |
| 觸發建議 | Ctrl+Space | Ctrl+Space |
| 重新載入視窗 | ⇧⌘R | Ctrl+Shift+R |
| 尋找 / 取代 | ⌘F / ⌥⌘F | Ctrl+F / Ctrl+H |
| 移至行 | Ctrl+G（或 ⌘P 後輸入 `:`） | Ctrl+G |
| 切換註解 | ⌘/ | Ctrl+/ |
| 切換方案總管 | ⌘B | Ctrl+B |
| 自動換行 | ⌥Z | Alt+Z |
| 建置 | ⇧⌘B | Ctrl+Shift+B |
| 開始偵錯／繼續 / 啟動但不偵錯 / 停止 | F5 / Ctrl+F5 / ⇧F5 | F5 / Ctrl+F5 / Shift+F5 |
| 不進入函式 / 逐步執行 / 跳離函式 | F10 / F11 / ⇧F11 | F10 / F11 / Shift+F11 |
| 切換中斷點 / 偵錯主控台 | F9 / ⇧⌘Y | F9 / Ctrl+Shift+Y |
| 原始檔控制 | ⌃⇧G | Ctrl+Shift+G |
| 執行目前檔案 / 執行工作 | ⌥⌘N / ⌥⌘T | Ctrl+Alt+N / Ctrl+Alt+T |
| 終端機 / 新增終端機 | Ctrl+` / Ctrl+Shift+` | Ctrl+` / Ctrl+Shift+` |
| 問題 / 輸出 / 切換下方面板 | ⇧⌘M / ⇧⌘U / ⌘J | Ctrl+Shift+M / Ctrl+Shift+U / Ctrl+J |

## 圖示

原圖在 `image/logo2.jpeg`（橫幅），取中央的方形區域、上下以模糊背景補齊，做成 macOS 風格的圓角方形，產生：

- `assets/icon.png`：macOS Dock 與視窗圖示（1024×1024，四周留邊，大小與其他 Dock 圖示一致）
- `assets/icon.icns`：macOS 打包用
- `assets/icon.ico`：Windows 視窗與打包用（16～256 多尺寸）
- `assets/logo.png`：歡迎頁用（256×256）

換圖時把新圖放進 `image/`，再請 Claude 重新產生即可。

## 程式結構

```
main.js                 Electron 主程序：視窗、選單、app:// 協定、IPC
preload.js              提供給前端的 API（contextBridge）
build.mjs               esbuild 打包前端與 Monaco worker → dist/renderer
src/main/encoding.js    編碼與換行偵測、編碼轉換
src/main/fileService.js 列目錄、讀檔、存檔（只允許已開啟的資料夾）
src/main/store.js       最近開啟、視窗大小、使用者設定（存在 userData/state.json）
src/main/searchService.js 跨檔搜尋、取代、快速開檔的檔案清單
src/main/lspManager.js  啟動 / 停止語言伺服器，stdio 訊息轉送，languageServers.json
src/main/shellEnv.js    macOS 取得登入 shell 的 PATH
src/main/solution.js    讀取 .sln / .slnx / .vbproj / .csproj，產生方案總管樹
src/main/workspace.js   資料夾的專案檢視：Maven、Gradle、npm、composer
src/main/projectEdit.js 專案檔 / 方案檔 / 套件清單的最小改動編輯
src/main/templates.js   新增項目與新專案範本
src/main/ops.js         新增、改名、搬移、刪除、參考、套件等操作
src/main/buildTasks.js  依專案類型產生建置／執行工作
src/main/terminal.js    終端機與建置工作（node-pty；沒有時用簡易模式）
src/main/git.js         Git 指令（狀態、暫存、提交、分支、差異內容）
src/main/debug.js       偵錯：DAP 用戶端、內建 Node.js 偵錯（CDP）、工作階段管理
src/shared/problems.js  解析建置輸出的錯誤與警告
src/shared/lineDiff.js  逐行比較（編輯器的變更標記）
scripts/dist.js         打包執行檔（npm run build:win / build:mac）
scripts/afterPack.js    打包後整理 node-pty 原生檔（electron-builder）
src/shared/symbols.mjs  大綱解析（VB.NET、C#、Java、PHP、JS/TS）
src/shared/textSearch.js 搜尋 / 取代共用邏輯
src/renderer/           前端：index.html、styles.css、app.js、tree.js、popup.js、languages.js、
                        search.js（搜尋面板）、quickOpen.js（快速開檔）、outline.js（大綱）、
                        completion.js（關鍵字、程式片段、VB 自動補 End）、lsp.js（LSP 用戶端）、
                        solutionTree.js（方案總管）、explorerActions.js（右鍵選單與操作）、dialog.js（對話框）、
                        panel.js（問題／輸出／終端機面板）、scm.js（原始檔控制）、quickDiff.js（變更標記）、
                        gitDeco.js（樹狀檢視的 Git 標示）、debugView.js（偵錯介面）
tools/roslyn/           VB.NET／C# 語言服務（C#，以 .NET SDK 內附的 Roslyn 建置）
test/                   單元測試
```

設定檔位置：macOS `~/Library/Application Support/FakeVisualStudio/state.json`，
Windows `%APPDATA%\FakeVisualStudio\state.json`。無法判斷編碼時的預設值 `fallbackEncoding`（預設 `cp950`）可在此修改。

## 後續階段

1. ~~基礎編輯器~~
2. ~~編輯增強：跨檔搜尋取代、快速開檔、大綱、LSP 接口~~
3. ~~方案與專案讀取：.sln、.vbproj/.csproj、pom.xml/Gradle、package.json、composer.json~~
4. ~~方案與專案編輯：新增/改名/刪除檔案並同步專案檔~~
5. ~~建置與執行：終端機、dotnet/msbuild/mvn/gradle/npm/php、錯誤清單~~
6. ~~智慧提示（Roslyn）、偵錯（Node.js、.NET）、Git~~
