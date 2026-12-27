# 北京轨道交通时间图（Web 版）技术架构规范

> 本文档记录项目**当前已定型并落地运行**的真实架构：采用 **「离线 Rust（`usvg + lyon_tessellation`）矢量网格预编译为 `BMG2.gz` + 纯手写 WebGL2 零 DOM 渲染 + 双位 GPU Stencil 直绘原稿矢量 + 声明式数据驱动动态叠加层」**，运行时由 **Svelte 5 Runes + `@material/material-color-utilities`** 驱动顶层原生 UI，并内置按需空闲休眠（静止 0% GPU）、0-GC 实时列车仿真、多策略算路与最短并网里程计费。

---

## 1. 核心目标与设计原则

1. **原稿级矢量渲染（无位图瓦片、无万级 SVG DOM）**
   - 离线由 Rust 工具链（`crates/svg-to-webgl`）直接将 `source/BJMINI.ai` 的原始 OCG 矢量图层预三角化为紧凑二进制网格 `BMG2.gz`（`map_base.bin.gz` 与 `map_times.bin.gz`）；
   - 运行时通过纯手写 WebGL2 引擎零 DOM 直绘，并同步支持世界空间跟随移动的程序化田字格与基于 `colorClass` 的 GPU 暗黑模式平滑插值。
2. **极致性能与空闲 0% GPU**
   - 主包 JS **`79.0 KB` gzip**、CSS **`7.4 KB` gzip**，4 个重型弹窗全部按需懒加载拆包，整站 `dist/` 总计 **`~1.0 MB`**；
   - `requestAnimationFrame` 采用**按需驱动空闲休眠**：相机阻尼、过渡动画与脉冲结算完成且未播放实时车辆时自动停帧，空闲 GPU 占用归零；
   - 列车仿真与路线端点胶囊同步均坚持**预分配 SOA `TypedArray` / 直接 DOM 引用，热循环零 GC**。
3. **顶层原生 HTML/CSS 控制栏（严禁画入 Canvas）**
   - 桌面端 1:1 还原 `.ai` 浅蓝灰窗棂 + “北京”书法 + 跨缝 BIRT 徽章 + 深靛蓝窗棂控制栏；
   - 移动端（`< 768px`）自动切换为 **M3 Navigation Bar + 可拖拽 Bottom Sheet**，并严格分离 `touch-action`（仅画布与拖拽手柄 `none`，各弹窗/列表声明 `pan-y` / `pan-x`），同时兼容手机触控与 macOS 触控板双指滚动。
4. **严格分层互斥与路线聚焦**
   - **「区间用时层」**与**「实时车辆层」**在 `layerStore.svelte.ts` 状态机层严格互斥（二选一或均关闭）；
   - 路线规划激活时，通过 **2-bit GPU Stencil** 直接高亮原稿线路、原稿车站与原稿四叶草 / 6 瓣用时盾牌，无需重绘 2D 替代贴图。
5. **单一原稿配色 + 暗黑模式 + 100% 开源字体**
   - 忠实还原原稿线路与图元配色（不提供多主题色卡），支持亮色 / 暗黑模式平滑插值；
   - 仅分发 SIL OFL 1.1 开源子集化 WOFF2 字体（`SmileySans-Oblique`、`Barlow Semi Condensed`），正文字体回退系统无衬线字体，地图文字离线烘焙为纯几何网格。

---

## 2. 技术栈总览

| 层级 | 当前选型 | 说明 |
| :--- | :--- | :--- |
| **离线矢量编译器** | Rust (`crates/svg-to-webgl`): `usvg` + `lyon_tessellation` + `flate2` | 输出 `BMG2`（调色板 + color runs + zigzag varint 坐标差分 + HWM 索引流）并 gzip 压缩 |
| **离线数据管线** | `tsx` 脚本（`scripts/`）+ 声明式 `data/*.json` | 编译 `network.json.gz`、`timetable_weekday.bin.gz`、`timetable_weekend.bin.gz` 与品牌资产 |
| **前端框架与状态** | Svelte 5.63（Runes）+ TypeScript 7.1 | 响应式细粒度状态管理，重型弹窗动态 `import()` 拆包 |
| **动态色彩系统** | `@material/material-color-utilities` (`SchemeTonalSpot`) | 依据当前选中线路色实时生成 M3 色阶，换乘站切换线路同步过渡 |
| **渲染引擎** | 纯手写 WebGL2 + GLSL 300 es（零 Three.js / PixiJS） | 世界空间田字格、`BMG2` 矢量网格、2-bit Stencil 路线高亮、原地放大站点矢量、0-GC Instanced SDF 列车 |
| **构建与测试** | Vite 8.4 + Vitest 5.1 | `pnpm check` + `pnpm test` + `pnpm build` 毫秒级校验与构建 |

---

## 3. 总体系统架构

```mermaid
flowchart LR
    subgraph SRC["离线输入（source/ 已 gitignore）"]
        AI["BJMINI.ai 原稿矢量"]
        XLSX["北京地铁时间数据库.xlsx"]
        BST["Beijing-Subway-Tools 公开时刻表"]
    end

    subgraph BUILD["离线编译管线"]
        RS["crates/svg-to-webgl (Rust)<br/>usvg + lyon -> BMG2.gz"]
        TS["scripts/*.ts + data/*.json<br/>拓扑 / 时刻表 / 品牌资产"]
    end

    subgraph DIST["public/ 静态产物（整站 ~1.0 MB）"]
        MESH["map_base.bin.gz (228 KB)<br/>map_times.bin.gz (90 KB)"]
        NET["network.json.gz (49 KB)<br/>32线 / 453站 / 538边 / 266换乘"]
        TT["timetable_weekday.bin.gz (52 KB)<br/>timetable_weekend.bin.gz (35 KB)"]
        ASSETS["assets/* (SVG/WebP)<br/>fonts/*.woff2 (57 KB)"]
    end

    subgraph RT["浏览器运行时（Zero Backend · 按需空闲休眠）"]
        subgraph CORE["src/core/ 数据与仿真内核"]
            DL["dataLoader.ts<br/>gzip 解压 + IndexedDB 缓存 + 惰性索引"]
            STORE["layerStore.svelte.ts<br/>互斥状态机 + 时钟 + 路由/模态状态"]
            RP["routePlanner.ts<br/>多策略状态空间 Dijkstra + 停运判定"]
            FC["fareCalculator.ts<br/>最短并网里程计费 + 独立计费线"]
            SIM["trainSimulator.ts<br/>SOA TypedArray 0-GC 列车仿真"]
        end

        subgraph ENG["src/engine/ WebGL2 引擎"]
            CAM["CameraSpring.ts<br/>弹簧 Fly-to / 阻尼惯性 / 触控板双指平移"]
            GRID["SpatialGrid.ts<br/>O(1) 空间拾取"]
            GL["WebGLMapRenderer.ts + shaders.ts<br/>田字格 / BMG2 / Stencil 高亮 / SDF 列车"]
        end

        subgraph UI["src/ui/ 顶层原生 UI (Svelte 5 + M3)"]
            DOCK["BottomDockBar.svelte<br/>桌面原稿底栏 / 手机 M3 TabBar"]
            ROUTE_UI["SearchRoutePanel.svelte<br/>搜索联想 / 方案对比 / 已结束营运标注"]
            PINS["RouteEndpointPins.svelte<br/>0-GC 起终点胶囊"]
            CARD["StationCard.svelte<br/>出路线自动隐藏"]
            PILL["TrainTrackerPill.svelte<br/>追踪胶囊 + 横轴"]
            LAZY["按需懒加载弹窗:<br/>LayerDrawer / LineExplorerModal<br/>StationTimetableModal / LegendInfoDialog"]
        end
    end

    AI --> RS --> MESH
    AI & XLSX & BST --> TS --> NET & TT & ASSETS

    NET & MESH --> GL
    TT -.->|懒加载 + IDB 缓存| DL --> SIM & RP
    FC --> RP
    STORE <--> UI & SIM & RP & GL
    CAM & GRID --> GL
```

---

## 4. 数据层与二进制编码

### 4.1 `BMG2` 矢量网格（`crates/svg-to-webgl`）
- 坐标系锁定 PDF 72 DPI 原点尺寸（`WORLD_W = 2267.87`、`WORLD_H = 2120.0`），默认容差 `0.06`；
- 顶点量化为 `u16`，并按 RGB 特征分类 `colorClass`（`0=exact` 原稿色、`1=paper` 底纸、`2=ink` 墨黑文字、`3=muted` 灰标、`4=railway` 铁路红标）+ 5-bit `alpha5`；
- **编码结构**：魔数 `BMG2` + `vertCount` / `indexCount` / `paletteCount` → RGBA 调色板 → `color_runs` RLE → zigzag varint `dx`/`dy` 差分流 → HWM（high-watermark）索引流 → `flate2` best gzip 压缩。
- **产物**：
  - `public/data/map_base.bin.gz`：`227.7 KB`（底图线路、站点、站名与标注）
  - `public/data/map_times.bin.gz`：`89.7 KB`（互斥「区间用时层」原稿四叶草/6 瓣盾牌网格）

### 4.2 结构化路网拓扑（`public/data/network.json.gz`，`49.3 KB`）
- 当前规模：**32 条线路、453 座车站、538 条区间边、266 条换乘关系**；
- 每条边包含 `waypoints`（折线坐标）、`arcLength`（弧长表，供列车 S 型加减速定位）、`distanceMeters`（真实物理距离）、`nominalDurationSec`、`displayMin`（与原稿一致的展示分钟数）；
- 所有线路定义、市郊铁路、站位精校覆写均外置在 `data/`：`lines.config.json`、`suburban.json`、`station-overrides.json`。

### 4.3 二进制时刻表（`timetable_weekday.bin.gz` `51.9 KB` / `timetable_weekend.bin.gz` `34.8 KB`）
- 后台静默/按需懒加载，并写入 IndexedDB 持久化缓存（`dataLoader.ts`）；
- 解码时构建惰性 `stationIndex`（`stationId -> lineCode -> direction -> StationDeparture[]`）；
- 完整支持：
  - **平日 / 双休日**（含 S2 周二至周四 / 周五至周一及节假日、S1/S5/S6 每日）独立时刻表；
  - **区间车 / 回库车**（`isShortTurn` / `isTerminusOnly`）、**大站快车与越行**（`isExpress` / `skipStationIds`）、**房-9 跨线直通车**（`isThrough` / `planName`）、**市郊铁路 12306 车次与大站停靠**（`trainNo` / `stoppingTimes`）；
  - **跨午夜回绕**（`24:00+` 秒数在 `00:xx` 时无缝激活）与**环线续圈衔接**（`loopCutoffStopIdx` / `loopNextTerminusId`）。

---

## 5. 运行时核心引擎

### 5.1 WebGL2 渲染管线（`src/engine/WebGLMapRenderer.ts` + `shaders.ts`）
1. **程序化世界空间田字格**：片元着色器随相机平移缩放实时绘制，暗黑模式平滑渐变。
2. **`BMG2` 底图与区间用时层**：GPU 端直接按 `colorClass` 执行亮/暗模式色彩插值，零 CPU 重建缓冲。
3. **2-bit GPU Stencil 路线高亮**：路线规划激活时，直接基于原稿网格与几何蒙版高亮目标线路、沿途站点、原稿四叶草/6 瓣用时盾牌与换乘花边圆章。
4. **原地真矢量站点放大 + 脉冲涟漪**：选中站点原地弹性放大并叠加对应线路色扩散脉冲。
5. **0-GC Instanced SDF 实时列车**：统一绘制全程车、白底空心区间车、天蓝光晕 `>>` 大站快车、9 号线 `#A9C421` 轮廓房-9 跨线车及市郊车次标牌。
6. **交互与相机（`CameraSpring.ts` + `SpatialGrid.ts`）**：
   - `O(1)` 空间网格拾取站点与列车；
   - 智能区分 macOS 触控板双指平移、捏合缩放与离散鼠标滚轮锚点缩放；
   - 手机多指捏合缩放、主指针清理防粘连、临界阻尼平滑跟车（消除高速倍速晃动）；
   - **按需休眠**：静止时停止 `rAF`，任何响应式状态或输入到达时通过 `wakeRenderLoop()` 唤醒。

### 5.2 零 GC 列车仿真（`src/core/trainSimulator.ts`）
- 预分配扁平 `Float32Array` 缓冲与 `activeTripIds`，每帧通过 `gl.bufferSubData` 批量上传；
- 到发时刻严格停靠对应站点坐标，区间内经 S 型缓动映射至弧长表得出 `(x, y, angle)`；
- 自动处理环线跨接缝续圈追踪（`findLoopContinuation`）、快车越行不停靠（`isPassingSkipped` / `nextStoppingStationId`）与待避/停靠提示。

### 5.3 多策略路线规划与计费（`src/core/routePlanner.ts` + `fareCalculator.ts`）
- **状态空间 Dijkstra（`(stationId, lineCode)`）**：毫秒级输出 Top 3–4 条方案（「时间最短」「少换乘」「少步行换乘」「备选方案」），支持从起点直接出站步行直达（如太平桥 → 复兴门）；
- **真实时刻表衔接**：二分查找每段乘车最近的合法班次，严格过滤早终到区间车、环线清客回库车、反向错接班次与跳过终点的大站快车，并支持环线跨接缝衔接；
- **非营运时段状态精确标注**（`LegServiceStatus`）：
  - `ended`：今日有效衔接班次均已发车 → `已结束营运 · 末班 HH:MM`（方案 tab 同步提示 `含已停运段` / `已结束营运`）
  - `not_started`：早于首班车 → `未开行 · 首班 HH:MM`
  - `gap`：日间长班距（如市郊铁路）→ `暂歇 · 下班 HH:MM`
  - `no_timetable`：该站线暂无时刻表 → `暂无时刻表`
- **最短并网里程统一最低票价**：
  - 导出 `SEPARATE_FARE_LINES`（西郊线 `M29`、亦庄 T1 `T1`、首都机场线 `M34`、大兴机场线 `M35`、市郊铁路 `SR_*`）；
  - `RoutePlanner.getShortestIntegratedDistance` 在并网地铁边上做缓存 Dijkstra，每段连续并网行程均按最短物理里程计费，与北京地铁实际闸机一致（同一 OD 不同并网路径统一收取最低票价），独立计费线保持分段明细展示。

---

## 6. 顶层原生 UI、交互与移动端适配（`src/ui/`）

| 组件 | 加载策略 | 核心职责 |
| :--- | :--- | :--- |
| `BottomDockBar.svelte` | 首屏 | 桌面端 1:1 还原原稿浅蓝灰/深靛蓝窗棂底栏、跨缝 BIRT 徽章与暖米白强调标题；移动端 M3 Navigation Bar + 实时车辆时钟迷你条 |
| `SearchRoutePanel.svelte` | 首屏 | 起终点搜索联想（`untrack` 隔离 `activeInput` 防误清 + 回车/Esc）、自定义出发时刻 + `此刻` 复位、平日/双休日切换、方案对比、`仅显示所乘车辆` 开关、停运/未开行胶囊标注、逐站原稿样式展开；移动端可拖拽 Bottom Sheet |
| `StationCard.svelte` | 首屏 | 选中站点快捷卡（M3 动态线路取色）；当起终点规划出有效路线时自动清空 `selectedStationId` 隐藏卡片，避免遮挡路线 |
| `RouteEndpointPins.svelte` | 首屏 | 0-GC 直接 DOM 同步的起终点胶囊标签 |
| `TrainTrackerPill.svelte` | 首屏 | 实时追踪列车顶部胶囊（含越行/停靠/预计到终点提示与横滑迷你轴） |
| `LayerDrawer.svelte` | 懒加载 | 互斥层开关（区间用时 ⊕ 实时车辆）、背景田字格、市郊铁路车辆、亮/暗黑模式 |
| `LineExplorerModal.svelte` | 懒加载 | 32 条线路总览网格 + 单线详情（**桌面端横向示意图，移动端 `< 768px` 三列网格竖排时间轴**，含支线切换、市郊 6 瓣徽标与无缝拼接主干） |
| `StationTimetableModal.svelte` | 懒加载 | 站点 × 线路 × 方向 × 日历分小时时刻表（画圈小交路、蓝圆清客回库、紫圆房-9 跨线、天蓝大站快车、虚线方框待避停留、点击追踪）+ 移动端紧凑布局 |
| `LegendInfoDialog.svelte` | 懒加载 | 完整 12 项原稿纯矢量图例、实时车辆图例、5 条注意事项；横幅严格还原 `#ebf3f8` / `#faebd9` / `#e7f1f9` / `#cedbec` 原稿配色，并单列原作者 `@西直门城楼`、`Web版制作：我后面有块蛋糕` 及 `GitHub` 外链按钮 |

**滚动与手势纪律**：
- `src/app.css` 仅保留 `overscroll-behavior: none`，**禁止**在 `html, body, #app` 上设置 `touch-action: none`（否则会按规范与后代取交集拦截全部内部滚动）；
- 地图画布 `.map-canvas` 与 Bottom Sheet 手柄 `.sheet-handle-row` 独占 `touch-action: none`；
- 所有内部滚动容器统一设置 `flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y;`（横滑容器使用 `pan-x`），并屏蔽移动端单线详情的 `onAxisWheel` 横向劫持。

---

## 7. 实测体积与性能指标

| 资源 / 指标 | 当前实测 |
| :--- | :--- |
| 首屏主 JS（`dist/assets/index-*.js`） | `262.7 KB` raw / **`79.0 KB` gzip** |
| 首屏主 CSS（`dist/assets/index-*.css`） | `37.9 KB` raw / **`7.4 KB` gzip** |
| 底图与用时矢量网格（`BMG2.gz`） | `map_base.bin.gz` **`227.7 KB`** · `map_times.bin.gz` **`89.7 KB`** |
| 路网拓扑（`network.json.gz`） | **`49.3 KB`** |
| 时刻表懒加载分包 | `weekday` **`51.9 KB`** · `weekend` **`34.8 KB`** |
| 开源 WOFF2 字体（`public/fonts/`） | `SmileySans-Oblique` `40.2 KB` · `BarlowSemiCondensed` `8.3 + 8.4 KB` |
| 整站 `dist/` 总磁盘体积 | **`1024.8 KB`（`~1.0 MB`）** |
| 空闲渲染功耗 | 静止自动停帧，**0% GPU** |

---

## 8. 工程目录结构

```text
time-map-of-BIRT-web/
├── AGENTS.md                  # 协作规范与架构红线
├── README.md                  # 项目介绍与快速上手
├── THIRD_PARTY_NOTICES.md     # 多协议与第三方资产版权声明
├── doc/
│   ├── tech-spec.md           # 本文档（当前定型架构）
│   ├── timetable-updates.md   # 路网开通与时刻表更新记录
│   └── line-update-guide.md   # 新线开通与时刻表标准更新流程
├── crates/svg-to-webgl/       # Rust 离线矢量预三角化编译器 (BMG2.gz)
├── data/                      # 声明式配置 (lines.config.json / suburban.json / station-overrides.json)
├── scripts/                   # build-network / build-timetables / build-svg-layers / extract-brand-assets / sync-bst / lib/bjmini-pdf
├── public/
│   ├── data/                  # map_base / map_times / network / timetable_{weekday,weekend} (.gz)
│   ├── assets/                # 原稿 SVG / WebP 装饰与图例图标
│   ├── fonts/                 # 子集化 SIL OFL 1.1 WOFF2 字体
│   └── favicon.svg
├── src/
│   ├── App.svelte             # 应用编排、画布手势与需求驱动 rAF 循环
│   ├── app.css                # 主题 Token、全局滚动基线与字体声明
│   ├── core/                  # dataLoader / fareCalculator / layerStore.svelte / routePlanner / trainSimulator / types
│   ├── engine/                # CameraSpring / SpatialGrid / WebGLMapRenderer / shaders
│   └── ui/                    # BottomDockBar / SearchRoutePanel / StationCard / LineExplorerModal / StationTimetableModal / LegendInfoDialog / LayerDrawer / TrainTrackerPill / RouteEndpointPins / Icon / aiSymbols / formatters / theme/m3Dynamic
└── tests/core.test.ts         # 路网、时刻表、仿真、跨线/环线、最短并网计费与停运标注回归测试
```
