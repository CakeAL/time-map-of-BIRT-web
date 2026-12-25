<div align="center">
  <img src="./public/favicon.svg" alt="BIRT 徽标" width="76" height="76" />
  <h1>北京轨道交通时间图 · Web 版</h1>
  <p><strong>Time Map of Beijing Internal Railway Transit (BIRT) — Interactive WebGL2 Edition</strong></p>
  <p>
    <a href="https://cakeal.github.io/time-map-of-BIRT-web/">在线体验（GitHub Pages）</a>
    ·
    <a href="#核心特性">核心特性</a>
    ·
    <a href="#5-安装为-web-应用pwa">安装为应用</a>
    ·
    <a href="#技术架构">技术架构</a>
    ·
    <a href="#本地开发与构建">本地开发</a>
    ·
    <a href="#开源协议与版权声明">开源协议</a>
  </p>
  <p>
    <img alt="Code License: GPL-3.0" src="https://img.shields.io/badge/Code-GPL--3.0-blue.svg" />
    <img alt="Map Assets: CC BY-NC-SA 4.0" src="https://img.shields.io/badge/Map%20Assets-CC%20BY--NC--SA%204.0-orange.svg" />
    <img alt="Fonts: SIL OFL 1.1" src="https://img.shields.io/badge/Fonts-SIL%20OFL%201.1-green.svg" />
    <img alt="WebGL2 120fps" src="https://img.shields.io/badge/Renderer-Pure%20WebGL2%20%7C%20120fps-0b173b.svg" />
    <img alt="PWA Installable" src="https://img.shields.io/badge/PWA-Installable-5a0fc8.svg" />
  </p>
</div>

---

基于 **@西直门城楼** 原作《北京轨道交通时间图》重构的高性能交互式 Web 应用。  
拒绝笨重 PDF 与卡顿 SVG DOM —— 离线通过 Rust 将原稿矢量预三角化为极轻量 GPU 网格，运行时由纯手写 **TypeScript + WebGL2** 引擎零 DOM 直绘，并在同一画布上融合 **全网多策略路线规划、官方票价计算、实时列车时刻表仿真与 Material Design 3 动态色彩交互**。支持一键 **「添加到 Web 应用」**，作为 PWA 安装到安卓 / iOS / macOS / Windows 主屏幕或桌面，像原生 App 一样全屏打开。

## 核心特性

### 1. 原稿级矢量渲染与暗黑模式
- **零位图瓦片、零 SVG DOM 负担**：离线使用 Rust（`usvg + lyon_tessellation + flate2`）以 `0.01` 高精曲线容差将 `BJMINI.ai` 原稿编译为 `BMG2` 二进制 GPU 网格（`map_base.bin.gz` 391 KB、`map_times.bin.gz` 169 KB），圆圈与任意缩放均无多边形棱角。
- **世界空间建筑田字格**：手写着色器还原原稿 `OCG 95` 1.0pt 中性田字格，随视角平滑平移缩放。
- **原稿配色 + 暗黑模式平滑过渡**：严格保留原稿线路配色，GPU 着色器按图元语义色类（底纸、墨黑文字、英文副标、铁路红标、彩色线路）做暗黑模式高可读平滑插值。
- **3-Bit GPU Stencil + Scissor 路线直绘**：路线规划时直接通过 3-Bit Stencil 高亮原稿线路、车站、四叶草/6 瓣用时盾牌、换乘花边圆章与站名文字，并结合路线包围盒 `gl.SCISSOR_TEST` 硬件裁剪大幅降低片元填充开销。
- **点击真矢量原地放大**：点击任意车站（普通站、双箭头换乘站、6 瓣市郊/火车站花环）直接原地弹性放大该站原稿矢量，呼吸脉冲后自动停驻回落至 0% GPU 空闲休眠。

### 2. 真实时刻表、实时列车与全网特色交路
- **严格分层互斥**：「区间用时层」与「实时车辆层」状态机强互斥，避免视觉叠加杂乱；开启路线规划时，沿途区间用时与长/虚拟换乘耗时自动清晰呈现。
- **平日 / 双休日（及市郊特殊开行日）独立时刻表**：二进制紧凑分包（`52 KB` / `35 KB` gzip）后台懒加载 + IndexedDB 持久化缓存，不阻塞首屏。
- **00:00–24:00 任意时钟与多倍速播放**（`1× / 5× / 10× / 20× / 60× / 120×`），正确处理跨午夜末班车回绕；到达时刻表节点时列车精准停靠对应站点。
- **精确时刻输入与快捷微调**：时钟支持直接键入 `HH:MM` 精确跳转、鼠标滚轮 / `±` 按钮按分钟微调（按住 `Shift` 为 10 秒级），桌面端按 `空格` 键一键播放 / 暂停。
- **全网特色运行形态完整还原**：
  - **区间车 / 回库车**：全空心白底胶囊 + 线路主题色车头方向点，环线支持跨接缝无缝续圈跟踪，官方风格时刻表清晰区分「全程环行」与「蓝圆清客回库 / 彩色圈小交路」。
  - **大站快车与越行**：天蓝光晕 + `>>` 双箭头胶囊，越行站不减速不停靠，追踪条实时显示「通过 XX（不停靠）」与下一停靠站。
  - **房-9 跨线直通车**：早晚高峰 18 列在郭公庄无缝缝合为 24 站连续直通车（`阎村东 ⇄ 国家图书馆`），在 9 号线运行期间保持房山线橙色车身 + 9 号线 `#A9C421` 主题色轮廓，时刻表按官方苏庄站海报样式以**实心紫圆**标注。
  - **4 条市郊铁路（城市副中心线 / S2 / 怀密线 / 通密线）**：含 12306 真实车次标牌、大站停靠时长（如 `S111` 北京西站 19:44 到 / 20:00 发停 16 分钟）及平行双轨独立落位。

### 3. 多策略与多段路程规划、高清截图导出、官方票价与单线纵览
- **多策略与多段路程规划（A → B → C → D）**：支持「时间最短」「少换乘」「少步行换乘」「备选方案」与出发时刻/平日双休切换；可连续点击 **「添加下一站」**（或在地图站点卡片点击 **「下一站」**）持续串联任意多段行程，自动按真实时刻表逐程衔接到达/出发时刻、支持反转全程与逐站/末站删除晋升，并在地图上清晰标注起点、编号途经站与终点大头针。
- **高清路线截图一键下载**：零外部依赖纯 Canvas 2D 离线合成 2× 高清 PNG 长截图，自动截取聚焦整条路线的矢量实景图并叠绘起/途/终标注，附完整多段行程清单、发到时刻与票价/超时明细（长路线绝不截断）。
- **非营运时段状态标注**：无衔接班次时准确区分并标注「已结束营运 · 末班 HH:MM」「未开行 · 首班 HH:MM」「暂歇 · 下班 HH:MM」与「暂无时刻表」；规划出有效路线后自动隐藏顶部站点卡片避免遮挡。
- **路线模式「仅显示所乘车辆」开关（默认开启）**：规划出路线后自动开启实时车辆层，并屏蔽无关车次干扰，聚焦当前规划路线要坐的车；移动端自动避让时钟条，清除路线或清空端点后恢复进入路线前的互斥图层选择（若路线期间手动切层则尊重用户选择）。
- **官方最短并网里程与 4 小时超时计费**：同一行程不出闸的地铁并网段（含多段运转）统一按进出站最短物理路径计费，连续停留超过 4 小时按《北京市城市轨道交通车票使用规则》自动加收 **¥3 超时费**（大兴机场线超 4 小时加收 **¥10**，首都机场线免超时费），同时区分不并网独立计费线路并展示计费明细。
- **原稿风格单线区间浏览器**：1:1 还原原稿花瓣线路徽章与矢量字形，桌面端为横向原稿示意图，移动端自动切换为三列对齐竖排时间轴（含市郊 6 瓣徽标、支线切换、首都机场线单向环线与 M3 容器变换动效）。

### 4. Material Design 3 动态色彩与全端交互
- 通过 `@material/material-color-utilities`（`SchemeTonalSpot`）实时提取当前选中线路颜色动态生成 M3 色阶，换乘站切换线路时界面配色同步过渡。
- 桌面端 1:1 还原原稿浅蓝灰/深靛蓝窗棂底栏、跨缝 BIRT 徽标与暖米白/冷白标题配色；移动端自动适配 M3 Navigation Bar 与可拖拽 Bottom Sheet，全面兼容 macOS 触控板双指平移/捏合缩放与手机触控滚动手势。
- **图例与署名弹窗**：完整还原 12 项原稿纯矢量图例、实时车辆图例、5 条注意事项及原稿标题色彩层次，附原作者 `@西直门城楼`、Web 版制作与 GitHub 仓库直达链接。
- **按需空闲休眠**：静止无动画时 `requestAnimationFrame` 自动休眠，空闲 GPU 占用归零。

### 5. 安装为 Web 应用（PWA）
在「图层与显示」抽屉底部点击 **「添加到 Web 应用」**，即可把时间图保存为设备上的独立应用快捷方式：

| 平台 / 浏览器 | 安装方式 |
| :--- | :--- |
| **安卓 / Windows / macOS** · Chrome、Edge、Samsung Internet | 点击按钮直接弹出浏览器原生安装对话框 |
| **iPhone / iPad** · Safari（及 iOS 版 Chrome / Edge） | 按钮展开引导：「分享」→「添加到主屏幕」 |
| **macOS** · Safari 17+（macOS 14 及以上） | 按钮展开引导：「文件」→「添加到程序坞…」 |
| **Firefox** | 安卓版：菜单 →「添加到主屏幕」；桌面版暂不支持安装，会提示改用 Chrome / Edge / Safari |

- **独立窗口全屏运行**：基于 [`manifest.webmanifest`](./public/manifest.webmanifest) 以 `standalone` 模式启动，无地址栏干扰；以应用方式打开时按钮自动隐藏并显示「已作为应用运行」。
- **原稿徽章应用图标**：由 `favicon.svg` 原稿 BIRT 花边徽章生成 `192 / 512` 常规图标、安卓自适应 `maskable` 图标与 iOS `apple-touch-icon`。
- **本地优先秒开 + 后台增量检测更新**：
  - 轻量 [`sw.js`](./public/sw.js) 对带哈希的 JS/CSS/字体/图标采用 **Cache-First**，对应用壳与数据采用 **Stale-While-Revalidate**；同时 [`cachedAsset.ts`](./src/core/cachedAsset.ts) 将路网、双底图与双时刻表全量持久化到 IndexedDB，配合冷启动骨架页，二次打开 PWA 无需等待 GitHub Pages 网络往返即可秒开。
  - 每次启动后在后台以轻量 `HEAD` / `ETag` 静默检查 GitHub Pages 是否有新版应用或新版路网/时刻表数据：底图网格支持无缝热更新，应用壳或路网更新时在顶部弹出轻巧的 **「刷新更新」** 提示条（Service Worker 仅在生产构建中注册，不影响 `pnpm dev` 热更新）。

> 安装 PWA 需要通过 **HTTPS**（或 `localhost`）访问，[GitHub Pages 在线版](https://cakeal.github.io/time-map-of-BIRT-web/) 可直接安装。
> 本地验证安装与离线缓存时，请运行 `pnpm build && pnpm preview`；开发服务器 `pnpm dev` 不会注册 Service Worker。

---

## 技术架构

```text
time-map-of-BIRT-web/
├── crates/svg-to-webgl/       # Rust 离线矢量预三角化编译器 (usvg + lyon_tessellation -> BMG2.gz)
├── data/                      # 声明式可扩展线路配置 (lines.config.json / suburban.json / station-overrides.json)
├── scripts/                   # 离线构建脚本 (路网提取 / 时刻表编译 / 矢量分层 / 品牌资产提取 / BST 同步)
├── public/
│   ├── data/                  # 离线产物：map_base.bin.gz, map_times.bin.gz, network.json.gz, timetable_*.bin.gz
│   ├── assets/                # 原稿装饰与图例纯矢量 SVG / WebP 资产
│   ├── fonts/                 # 100% 开源子集化 WOFF2 字体 (SmileySans-Oblique / Barlow Semi Condensed)
│   ├── icons/                 # PWA 应用图标 (192 / 512 / maskable / apple-touch-icon)
│   ├── manifest.webmanifest   # PWA 应用清单
│   └── sw.js                  # 本地优先 + 后台静默更新检查 Service Worker
├── src/
│   ├── core/                  # IndexedDB 本地优先缓存、纯 TS 多段算路引擎、官方票价计算、0-GC 实时列车仿真器、高清截图导出、PWA 状态
│   ├── engine/                # 纯手写 WebGL2 渲染器、GLSL 300 es 着色器、临界阻尼/M3 弹簧相机、空间网格
│   └── ui/                    # Svelte 5 Runes 顶层 UI 组件、M3 Expressive 弹簧动效与动态取色系统
├── tests/                     # Vitest 核心不变量与回归测试
└── doc/tech-spec.md           # 详细技术架构设计文档
```

| 指标 | 当前实测 |
| :--- | :--- |
| 前端首屏主包体积 | JS **`61.9 KB`** gzip · CSS **`4.2 KB`** gzip（7 个次级面板/弹窗、`m3Dynamic` 色阶引擎与截图导出器全部按需懒加载拆包） |
| 整站静态资源磁盘体积 | **`~1.6 MB`**（`dist/` `1660 KB`，含 `0.01` 高精双 `BMG2.gz` 网格、路网、双时刻表、开源字体与 PWA 图标） |
| 路网规模 | **32 条线路 · 453 站 · 539 区间边 · 266 条换乘关系** |
| 渲染与仿真管线 | 纯 WebGL2（零图形框架依赖），3-Bit Stencil + Scissor 硬件裁剪，移动端 DPR 自适应上限 `2.0`，列车仿真 pattern 边预绑定 0-GC 热循环，静止 0% GPU 休眠 |
| 技术栈 | TypeScript 7.1 · Svelte 5.63 · Vite 8.4 · WebGL2 · PWA (Web App Manifest + Service Worker) · Rust (`usvg` + `lyon` + `flate2`) · Vitest 5.1 |

---

## 本地开发与构建

### 环境要求
- Node.js `>= 22`
- pnpm `>= 10`
- *(仅重新编译离线地图网格时需要)* Rust toolchain + `pdftocairo`

### 安装与运行
```bash
# 安装依赖
pnpm install

# 启动本地开发服务器
pnpm dev

# 类型检查 + 单元测试 + 生产构建
pnpm check && pnpm test && pnpm build

# 预览生产构建产物
pnpm preview
```

### 更新时刻表与扩展新线路
所有线路元数据与市郊铁路配置均外置在 [`data/`](./data/) 目录中，维护成本极低：

```bash
# 从 Beijing-Subway-Tools 同步最新公开时刻表
pnpm sync:timetables

# 重新编译路网与二进制时刻表（需 source/ 下的原始 .ai / Excel 数据时执行全量 build:data）
pnpm build:timetables
```

> **隐私与版权提示**：[`source/`](./.gitignore) 目录已被 `.gitignore` 忽略，**切勿**将 `.ai` 原稿、商业字体或未脱敏原始文件提交至 Git 仓库。

---

## 开源协议与版权声明

本项目同时包含**原创软件源代码**与**改编自原作的地图视觉衍生品、开源字体及公开时刻表数据**，因此采用**分区多协议**授权（详请查阅 [`LICENSE`](./LICENSE) 与 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)）：

| 范围 | 协议 | 说明 |
| :--- | :--- | :--- |
| **软件源代码**<br>(`src/`, `scripts/`, `crates/`, `tests/`, 配置文件) | [**GNU GPLv3**](./LICENSE) (`GPL-3.0-only`) | 自由使用、修改与分发，衍生软件须同样以 GPL-3.0 开源 |
| **地图衍生几何与视觉资产**<br>(`public/data/map_*.bin.gz`, `public/assets/*`, `public/favicon.svg`, `public/icons/*`) | [**CC BY-NC-SA 4.0**](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans) | 衍生自 **@西直门城楼** 原作《北京轨道交通时间图》，**严禁商业用途**，须保留原作者署名并以相同方式共享 |
| **自托管开源字体**<br>(`public/fonts/*.woff2`) | [**SIL OFL 1.1**](https://openfontlicense.org/) | 包含 SmileySans（得意黑）与 Barlow Semi Condensed |
| **时刻表与路网结构数据**<br>(`public/data/network.json.gz`, `timetable_*.bin.gz`) | 公开数据整理 | 融合 [`Mick235711/Beijing-Subway-Tools`](https://github.com/Mick235711/Beijing-Subway-Tools) 与公开北京地铁 / 12306 时刻表 |

---

## 致谢

- **[@西直门城楼](https://space.bilibili.com/54041288)**：《北京轨道交通时间图》视觉与信息设计原作者（CC BY-NC-SA 4.0）
- **[我后面有块蛋糕](https://space.bilibili.com/13161874)**：Web 版交互重构与渲染引擎开发（[GitHub 仓库](https://github.com/CakeAL/time-map-of-BIRT-web)）
- **[Mick235711/Beijing-Subway-Tools](https://github.com/Mick235711/Beijing-Subway-Tools)** & **[Railbox](https://app.railbox.cn/)**：北京轨道交通时刻表、换乘步行距离与交路数据参考
- **SmileySans（得意黑）** & **Barlow Semi Condensed**：SIL OFL 1.1 开源字体作者
- **Material Design 3 (`@material/material-color-utilities`)**、**Svelte 5**、**Vite**、**usvg** 与 **lyon_tessellation** 开源社区

> *免责声明：本站展示的区间用时、换乘耗时、票价与模拟列车位置均基于公开时刻表与图纸数据推算，仅供参考，实际出行请以车站现场广播与官方实时信息为准。*
