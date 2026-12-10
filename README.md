# ChrisFM

私人 AI 网易云硬件电台 —— 把你的网易云音乐红心曲库蒸馏成一台 24/7 在线的桌面硬件电台，支持网页端与 Windows 独立客户端（含 3:4 主窗 / 540×300 迷你窗 / 540×38 顶部单行极简条）。

## 核心设计理念

- **95/5 纯黑白暗房与 3 种手动信号突出色**：整机采用黑曜石单色暗房（`#060606`–`#f3f3f3`）与零常规边框的全字符浮现式 ASCII 结构线（`┌─` / `│` / `├─` / `└─`），背景实时气象字符地形直接穿透文字呈现。唯一信号突出色 `--sig` 支持在设置中手动切换 **克莱因蓝 (`#3b7cff`，默认)**、**信号朱红 (`#ff3b1d`)**、**拉丝钛金 (`#d9ba73`)**，仅点亮实时状态点 `●`、FM 调频指针 `◈`、进度游标 `◈`、当前歌词前缀、主播开口声浪与红心收藏 `♥`；进度条与音量格保持纯粹粉笔白。
- **3 套内置字体实时切换**：离线打包 **Fusion Pixel 12px**（默认，像素级等宽锐利渲染）、**GNU Unifont**（经典点阵复古字体）与 **Maple Mono CN**（400 / 500 双字重圆润等宽），可在控制台中即时切换并自动重绘全部 ASCII 边框与画布组件。
- **7 站纯红心一维机械 FM 调频器**：从你的「我喜欢的音乐」曲库聚类蒸馏 5 个按能量从低到高排列的个人 2 字频点（`91.6`–`105.0 MHz`），两端锚定 `88.5 此刻`（全红心时段气象混播）与 `108.0 新声`（受控新歌探索），搭配机械惯性指针、100×100 活态点阵专辑封面、无外框单色声波进度条与同步逐行歌词。
- **三态 Windows 桌面窗口与 0% 后台功耗**：无边框 Electron 客户端支持 **3:4 比例锁定主窗**（`will-resize` 手动比例钳位）、**540×300 紧凑迷你窗**，以及 **540×38 顶部单行极简条（Slimbar）**（支持拖至屏幕顶边自动吸附、双击还原主窗、单行同步歌词 / 主播慢速打字播报）；进入极简条或隐藏至托盘时自动挂起所有画布动画循环，系统休眠唤醒后平滑恢复。
- **真实电台播报节奏与实时窗外同频**：接入彩云天气实况与逐小时雨雪/日落预报，实时驱动全幅 ASCII 气象场与主播串场语境，并内置「夜海潮汐 · 蓝沫」「交汇碎浪 · 蓝沫」字符海浪及「克莱因潮汐 · 5×7 笔画」「克莱因潮汐 · 原始丝缕」「克莱因碎浪 · 双相融合」三套 WebGL2 克莱因蓝浪花背景；支持电台自主动作（切台/切歌/拉黑/语频调节）、后台单曲档案丰富化、音频本地预载与灰色/试听曲自动替换。

## 快速开始

### 环境要求

- Node.js `>= 20`
- 本机可用的 `agy` CLI（用于品味蒸馏、频点命名、电台选曲与串场生成）
- 网易云音乐账号（启动后在界面内扫码登录即可同步红心与自建歌单）
- 豆包语音合成 2.0 Key（`DOUBAO_API_KEY`）与彩云天气 Key（`CAIYUN_API_KEY`）

### 安装与运行

```bash
git clone https://github.com/Kkverse404/ChrisFM.git
cd ChrisFM
npm install
```

复制配置示例并填入你自己的密钥（`.env` 与 `data/` 均已忽略，不会被提交）：

```bash
cp .env.example .env
```

启动方式：

- **网页版**：`npm start`（默认访问 `http://localhost:3790/`）
- **桌面开发模式**：`npm run desktop`
- **打包 Windows 客户端**：`npm run build:win`（产物生成在 `dist/win-unpacked/ChrisFM.exe`）
- **运行测试**：`npm test`

首次打开界面会自动弹出 3 步调频引导，依次设置昵称与常驻城市、选择中文（何安专属）或欧美双语主播并试听声线、扫码同步网易云红心歌单即可开播。

## 目录分工

- [`server/`](server/)：电台后端、网易云曲库同步、后台红心档案丰富化（`enrich.js`）、7 站红心频点蒸馏（`stations.js`）、实时天气接入、音频本地预载缓存、语音合成与 SSE 实时事件引擎；所有用户私人运行数据统一读写在本地 `data/` 目录。
- [`public/`](public/)：前端控制台界面、95/5 单色暗房与 3 字体 / 3 突出色样式体系、浮现式 ASCII 边框引擎（`ascii-chrome.js`）、全幅单色气象场引擎（`weather-fx.js`）、100×100 活态点阵封面 / 波形进度条 / 7 站机械 FM 调频器（`hardware-widgets.js`）以及慢速打字播报引擎（`ascii-type.js`）。
- [`electron/`](electron/)：Windows 桌面端外壳，负责内嵌本地服务生命周期、无边框 3:4 比例锁定主窗、540×300 迷你小窗、540×38 顶部单行极简条、系统休眠恢复监听、系统托盘与全局媒体键绑定。
- [`prompts/`](prompts/)：电台主播的底层口播人格、动作契约与语言边界约束。
- [`tests/`](tests/)：电台节奏与动作、7 站红心蒸馏、单曲档案丰富化、UI / 字体 / 95/5 视觉与 Electron 契约的自动化回归测试。
- [`scripts/`](scripts/)：桌面端快捷启动脚本。

## 致谢与许可

部分电台直播机制与外观灵感参考自 [Claudio-FM](https://github.com/bingyanglu/Claudio-FM)。界面离线内置三套开源字体：

- [Fusion Pixel 12px Monospaced](https://github.com/TakWolf/fusion-pixel-font)（默认像素等宽字体），遵循 SIL Open Font License 1.1（详见 [`public/fonts/OFL-FusionPixel.txt`](public/fonts/OFL-FusionPixel.txt)）
- [GNU Unifont](https://unifoundry.com/unifont/)（18.0.02 经典点阵全字库），遵循 GPLv2+ with Font Exception / SIL OFL 1.1
- [Maple Mono CN](https://github.com/subframe7536/maple-font)（400 / 500 双字重等宽字体），遵循 SIL Open Font License 1.1（详见 [`public/fonts/OFL.txt`](public/fonts/OFL.txt)）

项目代码基于 [MIT License](LICENSE) 开源。
