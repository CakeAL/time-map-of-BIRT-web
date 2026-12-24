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
- **零位图瓦片、零 SVG DOM 负担**：离线使用 Rust（`usvg + lyon_tessellation + flate2`）将 `BJMINI.ai` 原稿编译为 `BMG2` 二进制 GPU 网格（`map_base.bin.gz` 227.7 KB、`map_times.bin.gz` 89.7 KB），任意缩放依然矢量级锐利。
- **世界空间建筑田字格**：手写着色器还原原稿 `OCG 95` 1.0pt 中性田字格，随视角平滑平移缩放。
- **原稿配色 + 暗黑模式平滑过渡**：严格保留原稿线路配色，GPU 着色器按图元语义色类（底纸、墨黑文字、英文副标、铁路红标、彩色线路）做暗黑模式高可读平滑插值。
- **双位 GPU Stencil 路线直绘**：路线规划时无需重绘假线条与糊贴图，直接通过双位 Stencil 高亮原稿线路、原稿车站与原稿四叶草/6 瓣用时盾牌及换乘花边圆章。
- **点击真矢量原地放大**：点击任意车站（普通站、双箭头换乘站、6 瓣市郊/火车站花环）直接原地弹性放大该站原稿矢量，并配对应线路主题色的持续呼吸涟漪。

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

### 3. 多策略路线规划、官方票价与单线区间纵览
- **多策略算路**：支持「时间最短」「少换乘」「少步行换乘」「备选方案」，支持自定义出发时刻（默认此刻 + 一键复位「此刻」）与「平日 / 双休日」切换，明示纯乘车换乘耗时与「另候车 X 分」。
- **非营运时段状态标注**：无衔接班次时准确区分并标注「已结束营运 · 末班 HH:MM」「未开行 · 首班 HH:MM」「暂歇 · 下班 HH:MM」与「暂无时刻表」；规划出有效路线后自动隐藏顶部站点卡片避免遮挡。
- **路线模式「仅显示所乘车辆」开关（默认开启）**：规划出路线后自动开启实时车辆层，并屏蔽无关车次干扰，聚焦当前规划路线要坐的车；移动端自动避让时钟条，不遮挡路线结果，清除路线后恢复进入路线前的互斥图层选择。
- **官方最短并网里程计费**：地铁并网段统一按最短物理路径计费（同一 OD 不同并网方案同价，与实际闸机一致），完整区分独立计费线路（首都机场线、大兴机场线、西郊线、亦庄 T1 线、市郊铁路）并展示分段明细。
- **原稿风格单线区间浏览器**：桌面端为横向原稿示意图，移动端自动切换为三列对齐竖排时间轴（完整显示站名、英文名、换乘徽标与区间里程，含市郊 6 瓣徽标、支线切换与一键定位）。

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
- **离线可用**：轻量 [`sw.js`](./public/sw.js) 采用网络优先策略——联网时加载最新版本并更新缓存，断网时回退到已缓存的页面、脚本、字体、矢量底图与时刻表数据（Service Worker 仅在生产构建中注册，不影响 `pnpm dev` 热更新）。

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
│   └── sw.js                  # 网络优先离线缓存 Service Worker
├── src/
│   ├── core/                  # 数据加载与缓存、纯 TS 算路引擎、官方票价计算、0-GC 实时列车仿真器、PWA 安装状态
│   ├── engine/                # 纯手写 WebGL2 渲染器、GLSL 300 es 着色器、临界阻尼/M3 弹簧相机、空间网格
│   └── ui/                    # Svelte 5 Runes 顶层 UI 组件与 M3 动态取色系统
├── tests/                     # Vitest 核心不变量与回归测试
└── doc/tech-spec.md           # 详细技术架构设计文档
```

| 指标 | 当前实测 |
| :--- | :--- |
| 前端主包体积 | JS **`85.1 KB`** gzip · CSS **`8.1 KB`** gzip（4 个弹窗按需懒加载拆包） |
| 整站静态资源磁盘体积 | **`~1.1 MB`**（`dist/` `1110 KB`，含双 `BMG2.gz` 网格、路网、双时刻表、开源字体与 PWA 图标） |
| 路网规模 | **32 条线路 · 453 站 · 538 区间边 · 266 条换乘关系** |
| 渲染管线 | 纯 WebGL2（不依赖 Three.js / PixiJS），2-bit Stencil 直绘，热循环 0-GC，静止 0% GPU 休眠 |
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
