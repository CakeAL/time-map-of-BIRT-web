# 北京轨道交通时间图（Web 版）方案

> 本文档记录最终落地定型架构：采用 **「离线 Rust（`usvg + lyon_tessellation`）矢量网格预编译 + 纯手写 WebGL2 零 DOM 120fps 渲染 + 声明式结构化数据驱动动态叠加层」**，彻底避免位图糊边与数万 SVG DOM 节点卡顿；结合 **世界空间跟随田字格、零 GC 高帧率列车引擎、高度还原原稿的顶层原生 Dock / 移动端 M3 Navigation Bar、`Beijing-Subway-Tools` 一键同步时刻表、M3 动态线路取色（`@material/material-color-utilities`）与声明式 `data/` 可扩展配置**，实现兼具 100% 原稿设计灵魂、极致流畅性能与极简维护成本的纯静态 GitHub Pages 应用。

---

## 1. 核心目标与设计原则

1. **纯数据驱动的程序化绘制（保留原 PDF 风格，不整图贴 SVG）**：
   - 只存储每条线路的线段/圆角几何数据、站点与换乘拓扑、样式规范以及极少数必要装饰插图（如指北针、徽章、小巧思、“北京”书法组件）；
   - 浏览器端基于数据实时程序化渲染全部线路、车站、换乘结构、区间用时六边形标牌、虚拟换乘虚线与背景田字格，严格复刻原 `.ai` / PDF 的设计语言，同时获得无限锐利缩放与动态交互能力。
2. **极致性能（第一工程优先级）**：
   - 全端（桌面高刷屏、iOS Safari、安卓/微信内置浏览器）稳跑 **60–120 fps**；
   - 首屏核心包 **~250–450 KB（Brotli/gzip）**，首帧渲染 **`< 80 ms`**，时刻表数据分片懒加载 + IndexedDB 本地缓存；
   - 渲染热循环（`requestAnimationFrame`）坚持 **SOA 扁平 `TypedArray` + 零 GC 对象分配**，同屏驱动 **1,000+ 辆实时列车** CPU 开销 **`< 0.15 ms/帧`**。
3. **顶层原生网页 TabBar / Dock（非画布绘制，桌面与手机全适配）**：
   - 原 PDF 底部深靛蓝信息横幅（含“北京”书法、窗棂底纹、标题、图例、注意事项、市郊时刻表入口）**剥离出 WebGL 画布**，重构为网页最顶层的原生 HTML/CSS UI 栏；
   - 桌面端为低侵入式悬浮/吸底控制栏，移动端无缝切换为符合人体工学的 **M3 底部 Navigation Bar + 可拖拽三段式 Bottom Sheet**。
4. **严格分层控制与互斥模式**：
   - 各视觉图层独立可控；其中 **「区间用时层」** 与 **「实时车辆层」严格互斥**（二选一或均关闭），避免视觉信息过载。
5. **真实时刻表驱动的全网实时列车（对标 Railbox / `Beijing-Subway-Tools`）**：
   - 接入 `Beijing-Subway-Tools` 同源的真实时刻表与**每条边的物理距离**；
   - 严格区分 **平日（工作日）** 与 **双休日**，精准识别 **全程车 / 区间车（小交路、半程末班车）/ 快慢车**；
   - 支持 **00:00–24:00 任意时钟拖动**（含跨午夜末班车）与 **多档倍速流逝**（如 `1× / 5× / 10× / 20× / 60×`），列车在时刻表对应时刻严格停靠对应站点；
   - 支持按 **`站点 × 线路 × 方向 × 平日/双休日`** 查询完整发车时刻表（清晰标注区间车终点）。
6. **起终点路径规划与全分段耗时展示**：
   - 任选起终点计算推荐路径，在地图上高亮路线并**在每一个相邻区间都标出区间耗时（明确包含长距离换乘站与出站换乘的步行/换乘耗时）**，同时给出总用时、总里程与拟乘车次。
7. **配色、暗黑模式、开源字体与 M3 规范动效**：
   - **单一官方配色（不做多色卡切换）**：线路与图元配色严格还原原 `.ai` 文件，同时完整支持 **亮色 / 暗黑模式（Dark Mode）** 平滑切换；
   - **100% 开源字体**：沿用原稿开源字体 `得意黑`，并将微软雅黑与 `Bahnschrift` 替换为风格高度一致的 SIL OFL 开源字体；
   - **全链路 Material Design 3（M3）动效**：所有交互（如站点点击弹性扩大与脉冲光环、图层平滑过渡、面板弹簧展开）均符合 M3 Motion 物理曲线。

---

## 2. 技术栈总览（为什么这套性能最高）

| 模块 | 最终选型 | 极致性能与工程理由 |
| :--- | :--- | :--- |
| **矢量底图离线编译** | **Rust (`crates/svg-to-webgl`: `usvg + lyon_tessellation`) -> `BMG1` `u16` 量化网格** | 直接解析 `BJMINI.ai` OCG 矢量图层（底图 `map_base.bin.gz` 与区间用时 `map_times.bin.gz`），离线预三角化并附带语义 `colorClass`；彻底告别 32,000+ SVG DOM 节点重排卡顿，实现无限倍率矢量锐利与 60–120 fps 零抖动平移缩放。 |
| **渲染引擎** | **纯手写 TypeScript + WebGL2**（零 Three.js/PixiJS，每帧 **5–8 Draw Calls**） | 单画布统一绘制：世界空间跟随移动的解析 `田字格`、`BMG1` 矢量底图与互斥区间用时层（含 GPU `colorClass` 暗黑模式平滑插值）、2-Pass 无缝路线高亮丝带、5× 超采样原稿四叶草/花边耗时标牌、M3 站点弹性脉冲与 0-GC Instanced SDF 实时列车。 |
| **声明式扩展管线** | **`data/*.json` + `scripts/sync-bst.ts` + `pnpm build:data`** | 线路清单/配色（`data/lines.config.json`）、市郊铁路（`data/suburban.json`）、站位精校覆写（`data/station-overrides.json`）全部外置；新开线路或更新时刻表只需更新配置并运行 `pnpm sync:timetables` 或 `pnpm build:data`，并自动执行“零折线异常”拓扑校验。 |
| **算路与列车仿真** | **纯 TypeScript + 扁平 `TypedArray`** | 全网 449 站、536 边，纯 TS 路由规划仅需 `1–3 ms`；`timetable_weekday.bin`（~90 KB gz）与 `timetable_weekend.bin`（~65 KB gz）按需懒加载，热循环 0 GC 驱动全网 1,000+ 辆实时列车。 |
| **UI 与动态取色** | **Svelte 5 (Runes)** + **`@material/material-color-utilities` (`SchemeTonalSpot`)** | 零 Svelte 弃用警告；桌面底栏 1:1 复刻原 `.ai` 浅蓝灰窗棂 + “北京”书法 + 跨缝 BIRT 徽章 + 深靛蓝控制条；站点卡、时刻表（M3 画圈标注区间车）与路线面板随所选线路实时动态取色；移动端提供标准 M3 Navigation Bar 与三段式可拖拽 Bottom Sheet。 |
| **托管与部署** | **Vite 6** + **GitHub Pages** | 纯静态产物直出，`source/` 与 `.cache/` 不入库，GitHub Actions 自动校验并发布。 |

---

## 3. 总体系统架构

```mermaid
flowchart LR
    subgraph SRC["数据源（离线构建期输入）"]
        AI["BJMINI.ai / MINI_standard.ai<br/>抽取初始线段折点、站位与极少插图"]
        XLSX["北京地铁时间数据库.xlsx<br/>基准平滑时间与区间校核"]
        BST["Beijing-Subway-Tools<br/>平日/双休日真实时刻表 + 边物理距离 + 区间车"]
        FONT["100% 开源字体 (OFL)<br/>思源黑体 + DINish/Barlow + 得意黑"]
    end

    subgraph BUILD["离线数据编译器 (scripts/build-data)"]
        EXT["1. 拓扑与线段编译<br/>折点 + 圆角弧长表 + 边距离 + 长换乘耗时"]
        TTB["2. 时刻表二进制压缩<br/>Weekday/Weekend + 区间车 Trip 索引"]
        GLY["3. 开源字体 MTSDF 烘焙<br/>横/竖排字形 -> 无损 WebP 图集"]
        SPR["4. 极少必要插图打包<br/>指北针/徽章/小巧思 -> 轻量精灵图"]
    end

    subgraph STATIC["GitHub Pages 静态产物"]
        CORE["首屏核心包 (~250-450 KB gzip)<br/>network_geo.bin + style.json<br/>+ glyphs_mtsdf.webp + sprites.webp"]
        TT_BIN["按需/后台懒加载 (~250-450 KB gzip)<br/>timetable_weekday.bin<br/>timetable_weekend.bin"]
    end

    subgraph RUNTIME["浏览器运行时 (Zero Backend · 60-120 fps)"]
        subgraph GL["WebGL2 底层全屏画布 (5-6 Draw Calls)"]
            DC1["DC1: 程序化田字格背景 (0 KB)"]
            DC2["DC2: 程序化 SDF 线路 (圆角/市郊双线/虚线/流光)"]
            DC3["DC3: 程序化 SDF 站点 / 换乘胶囊 / 长换乘标识 / M3 脉冲"]
            DC4["DC4: 极少必要装饰插图精灵"]
            DC5["DC5: MTSDF 站名 + 区间用时六边形盾牌 / 路线耗时标牌"]
            DC6["DC6: Instanced SDF 实时车辆 (全程/区间车区分)"]
        end

        subgraph CORE_JS["高性能数据与仿真内核 (SOA TypedArray · 0 GC)"]
            STATE["分层状态机<br/>(区间用时层 ⊕ 实时车辆层 互斥)"]
            SIM["时刻表驱动列车引擎<br/>(00:00-24:00 任意时钟 + 多倍速 + 精准到站)"]
            ROUTE["路线规划引擎<br/>(RAPTOR / K-Shortest + 全分段与换乘耗时)"]
        end

        subgraph UI["网页最顶层原生 UI (Svelte 5 + M3 · 非画布绘制)"]
            TAB["桌面底栏 / 手机 M3 TabBar<br/>(延续原图深靛蓝+窗棂+北京徽章风格)"]
            SHEET["路线搜索 / 时刻表查询面板 / 图例与注意事项 / 图层抽屉"]
        end
    end

    AI & XLSX & BST --> EXT --> CORE
    BST --> TTB --> TT_BIN
    FONT --> GLY --> CORE
    AI --> SPR --> CORE

    CORE --> GL & CORE_JS
    TT_BIN -.-> SIM & ROUTE
    UI <--> STATE & SIM & ROUTE
    STATE & SIM & ROUTE --> GL
```

---

## 4. 核心数据模型（纯数据驱动底座）

全站核心数据全部结构化，**彻底脱离 `.ai` 源文件独立演进**（未来北京新增线路或微调站位，直接更新数据即可）：

### 4.1 几何与路网拓扑（`network_geo.bin` / 开发态 JSON）
- **线段（`Edge`）**：每对相邻站点之间只存控制折点与样式，画线和跑车共用同一数学曲线（**天然 0 像素误差**）：
  ```ts
  interface TrackEdge {
    id: number;
    lineId: number;
    fromStationId: number;
    toStationId: number;
    /** 折线顶点序列（含可选圆角半径 r），编译期预展开为“直线段 + 圆弧”原语并附带累积弧长表 */
    waypoints: Array<{ x: number; y: number; r?: number }>;
    /** 视觉线型：完全对应图一图例 */
    style: 'metro' | 'suburban_double' | 'airport' | 'tram' | 'virtual_transfer_dash';
    /** 来自 Beijing-Subway-Tools 的真实物理站间距（米） */
    distanceMeters: number;
    /** 基准区间耗时（秒，来自时间数据库/时刻表统计，供「区间用时层」展示） */
    nominalDurationSec: number;
    /** 区间用时六边形盾牌的建议锚点（默认取弧长中点，支持手工偏移避让） */
    timeBadgeAnchor?: { x: number; y: number };
  }
  ```
- **站点（`Station`）与换乘（`Transfer`）**：
  ```ts
  interface StationNode {
    id: number;
    name: string;
    pinyin: string;
    x: number;
    y: number;
    /** 严格对应图一图例中的所有车站形态 */
    symbolType:
      | 'metro_normal'          // 地铁车站（白心彩边圆）
      | 'metro_near_railway'    // 临近火车站的地铁车站（六边形特色徽）
      | 'metro_transfer'        // 地铁换乘车站（标准换乘胶囊）
      | 'metro_long_transfer'   // 换乘时间长的地铁换乘站
      | 'metro_line_long_xfer'  // 特定线路间长换乘的地铁换乘站
      | 'suburban_station';     // 市郊铁路车站
    /** 若为换乘胶囊，记录起止端点或旋转角度 */
    capsule?: { x1: number; y1: number; x2: number; y2: number };
    /** 站名排版（还原原图相对位置与竖排） */
    label: { dx: number; dy: number; anchor: 'l' | 'r' | 't' | 'b' | 'c'; vertical?: boolean };
  }

  interface TransferEdge {
    fromStationId: number;
    fromLineId: number;
    toStationId: number;
    toLineId: number;
    type: 'same_platform' | 'normal_in_station' | 'long_in_station' | 'out_of_station_virtual';
    /** 换乘步行耗时（秒），在路线规划结果中直接标注于地图换乘点 */
    walkSeconds: number;
    /** 若为出站虚拟换乘，附带虚线连接几何 */
    virtualDashPath?: Array<{ x: number; y: number }>;
  }
  ```

### 4.2 真实时刻表二进制结构（`timetable_weekday.bin` & `timetable_weekend.bin`）
对标 **`Mick235711/Beijing-Subway-Tools`** 与 **Railbox** 的数据结构，编译为紧凑 `Uint32Array` / `Uint16Array` 扁平表：
- **日历类型**：独立分包 `weekday`（平日）与 `weekend`（双休日），支持按需切换与懒加载；
- **交路模式（`Pattern`）与区间车区分**：
  - 每条线路每个方向拆分若干 `Pattern`（例如 4 号线-大兴线：`安河桥北→天宫院 [全程]`、`安河桥北→公益西桥 [区间车]`、`中关村→新宫 [早高峰小交路]`；市郊 S1：`站站停` / `大站快车`）；
  - 每个 `Pattern` 明确标记 `isShortTurn: boolean`、`isExpress: boolean`、`terminusStationId` 及停靠站序 `stationIds[]`；
- **班次（`Trip`）与时间点**：
  - 所有时刻统一编码为**距当日 `00:00:00` 的秒数**（支持 `0..93600`，即 `00:00` 至次日 `02:00`，自然处理跨午夜末班车，如 `24:15` 在时钟 `00:15` 时无缝映射激活）；
  - 仅存储每趟车的 `(patternId, departTimesSec[])`（或 `startSec + deltaSec[]` 差分压缩），全网数万趟车压后仅 **~250–450 KB gzip**；
- **反向索引（为站点时刻表查询提供 O(1) 响应）**：
  - 离线预建 `stationLineDirIndex[(stationId, lineId, direction)] -> SortedList<DepartureEntry>`，点击站点即可毫秒级渲染完整的分小时发车时刻表（含全程/区间车标识）。

---

## 5. 极致性能 WebGL2 程序化渲染引擎

### 5.1 6 个 Draw Call 全解析绘制（无三角网格臃肿包袱）
每一帧渲染仅触发 **5–6 次 Draw Call**，所有交互状态全部通过 **1D 状态纹理（`u_featureStateTex`）+ Uniform** 控制，**零重建顶点缓冲**：

1. **DC 1 — 程序化背景与田字格（0 KB 资产）**：单张全屏三角形，片元着色器基于世界坐标与缩放级别动态渲染清晰田字格，亮/暗色模式毫秒无缝渐变。
2. **DC 2 — 程序化 SDF 线路层**：
   - 离线将每条 `TrackEdge` 的折点与圆角编译为定长原语表（直线胶囊 `Segment` + 圆弧 `Arc`）；
   - GPU 使用 **Instanced Quad + 解析距离场（Exact SDF）** 绘制实线、市郊铁路双线、出站换乘虚线；
   - **路线激活时**：未选中线路平滑压暗至 ~15% 透明度，推荐路径所在精确子区间高亮并叠加柔和 M3 方向流光脉冲。
3. **DC 3 — 程序化 SDF 站点、换乘符号与 M3 点击动效**：
   - Instanced SDF 绘制图一图例中的 6 类车站符号（圆点、六边形火车站标、换乘胶囊、长换乘标识、市郊站标）；
   - **M3 点击扩大动效**：选中站点由弹簧阻尼曲线驱动 `scale`（`1.0 → 1.38 → 1.22`）并叠加双层 `smoothstep` 扩散波纹光环，在 120Hz 屏幕丝般顺滑。
4. **DC 4 — 极少必要插图精灵层**：
   - 仅包含 `指北针`、`徽章`、`特殊小巧思`、`小物件` 等无法程序化的少量插图，打包为单张轻量 WebP 精灵图集（`~50–80 KB`）。
5. **DC 5 — 多字体无损 MTSDF 文字与时间标牌层**：
   - 绘制全部站名（支持横排与竖排）以及：
     - **「区间用时层」开启时**：在各线段锚点绘制原稿风格的**六边形区间用时盾牌**（SDF 六边形底 + MTSDF 数字）；
     - **「路线规划结果态」下**：**强制在推荐路线的每一个相邻区间与长距离/出站换乘点绘制高亮耗时标牌**（例如 `3分`、`换乘 7分`），自动避让站点与周边文字。
6. **DC 6 — 实时车辆层（仅在开启「实时车辆层」时激活）**：
   - Instanced SDF 胶囊列车，单实例仅占 24 字节 `(x, y, angle, colorIdx, flags, scale)`；
   - **视觉区分全程车与区间车**：全程车为实心高饱和线路色胶囊带车头高光点；**区间车**采用专属双色/空心描边条纹胶囊（或在近景缩放时浮现微型终点站标签如 `→公益西桥`），一眼辨别；
   - **高亮拟乘列车**：路径规划后，用户将乘坐的那几趟车叠加持续呼吸光晕与高优先级渲染层级。

### 5.2 零 GC 实时列车仿真内核（`00:00–24:00` 精准到站）
- **数据结构**：预分配固定容量 `Float32Array`（如支持最多 2,048 辆同屏活跃列车），热循环内**零堆内存分配**。
- **任意时钟跳转（O(log N) 激活）**：
  - 维护按发车时间排序的活跃窗口指针；无论用户把时钟条拖到 `07:42`、`13:15` 还是 `23:55`，或以 `1× / 5× / 10× / 20× / 60×` 倍速快进，均在 `< 0.1 ms` 内筛选出当前在途列车。
- **精准到站数学保障**：
  - 设某趟车在站 $A$ 发车时刻为 $t_0$，在下一站 $B$ 到达时刻为 $t_1$，在站 $B$ 停站发车时刻为 $t_2$：
    - 当 $t \in [t_1, t_2]$：**列车严格停驻在站 $B$ 坐标 `(x_B, y_B)`**（确保到达时刻表中的时刻时，车辆分毫不差就在该站！），可伴随细腻的停站开门呼吸微动效；
    - 当 $t \in (t_0, t_1)$：进度 $u = (t - t_0)/(t_1 - t_0)$，经物理 S 型加减速缓动曲线 $s = \text{easeInOutCubic}(u)$（模拟出站匀加速、区间巡航、进站制动）映射至该条 `TrackEdge` 的预计算**累积弧长表**，二分查表直接得出精确位置 `(x, y)` 与轨道切线朝向角 `angle`。

---

## 6. 顶层原生 UI、互斥分层、时刻表与 M3 交互设计

### 6.1 底部 Bar 重构为网页顶层 UI（非画布绘制 · 全端适配）
原 PDF 底部横幅（见图一）承载了品牌识别、图例、注意事项与时刻表入口，在 Web 版中**彻底改为最顶层 HTML/CSS 原生界面**，既继承原稿的视觉仪式感，又具备真正的交互能力：

- **视觉继承**：延续图一标志性的 **深靛蓝底色（`#0B173B` 基准）+ 微妙窗棂几何暗纹（纯轻量 SVG CSS Pattern，`< 2 KB`）+ 左侧“北京”书法与轨道徽章**，并在暗黑模式下自然融入 M3 Surface Container 色阶。
- **桌面端形态（底部悬浮 / 吸底 Dock Bar，高度 ~64–72 px）**：
  - **左侧**：微缩“北京”书法徽标 + `北京轨道交通时间图` 标题（点击展开版本、作者与 CC BY-NC-SA 4.0 版权信息）；
  - **中部（核心互斥模式与时钟控制器）**：
    - M3 Segmented Button 一键切换 **`区间用时`** | **`实时车辆`**（或再次点击取消，进入纯净路网）；
    - 切至 **`实时车辆`** 时，中间栏平滑弹簧展开（M3 Container Transform）为**时钟控制条**：`平日 / 双休日` 切换胶囊 + `00:00–24:00` 可拖动时间滑块 + 实时 `HH:MM:SS`（等宽数字不抖动）+ 播放/暂停 + 倍速选择（`1×` 实时、`5×`、`10×`、`20×`、`60×`、`120×`）；
  - **右侧**：图层管理按钮、**图例示意 & 注意事项**（点击弹出精致 M3 Dialog，完整保留图一中的全部 12 项图例、注意事项及市郊时刻表指引）、深色模式开关、视角复位按钮。
- **移动端形态（`< 768 px` 自动切换为 M3 移动端布局）**：
  - 底部切换为标准 **Material Design 3 Navigation Bar（TabBar）**，4 个高触控热区标签（≥ 48×48 dp，适配底部安全区）：
    1. **`地图/模式`**：快速切换 `区间用时 / 实时车辆` 互斥模式、弹出精简浮动时间轴胶囊与图层开关；
    2. **`路线`**：呼出三段式可拖拽 M3 Bottom Sheet 进行起终点规划与分段耗时/换乘详情查看；
    3. **`时刻表`**：直接按站点/线路/方向查询平日与双休日发车时刻表（支持一键定位列车）；
    4. **`图例与说明`**：展示原图品牌头图（“北京”书法 + 窗棂）、全量 12 项图例示意、注意事项与版本信息。
  - **顶部轻浮层**：移动端顶部保留极简 M3 Search Bar（点选/搜索任意站）；开启「实时车辆层」时，底部 TabBar 上方停靠一条极窄可折叠的**时钟迷你条**（时间拖动 + 播放/倍速），不遮挡核心地图视野。

### 6.2 分层系统与互斥规则
提供独立图层控制面板，状态机保证逻辑清晰无冲突：

| 图层项 | 默认状态 | 说明与约束 |
| :--- | :---: | :--- |
| **区间用时层** | 默认开启 | 在各相邻站点区间显示原稿风格的六边形时间标牌。**与「实时车辆层」严格互斥**。 |
| **实时车辆层** | 默认关闭 | 依据真实时刻表动态渲染全网全程车/区间车，并自动展开时钟与倍速控制条。**开启时自动关闭「区间用时层」**。 |
| **地铁线路与站点** | 常驻开启 | 核心轨道、标准车站与换乘结构（支持路线聚焦时淡化无关线路）。 |
| **市郊铁路** | 开启 | S1 / S2 / S5 / S6 线路、双线样式与市郊车站。 |
| **站名标签** | 开启 | 语义缩放 + 手动三档字号（标准 / 适中 / 大字）。 |
| **出站虚拟换乘与长换乘标记** | 开启 | 清晰标示出站换乘虚线、长换乘标识及参考换乘耗时。 |
| **快捷标识与标靶** | 可选 | 原稿中的快捷时间标靶提示。 |
| **底图田字格与装饰小巧思** | 开启 | 田字格背景、指北针、徽章与小物件。 |

### 6.3 站点时刻表查询（对标 Railbox）
点击地图上任意站点（触发 M3 弹性扩大 + 脉冲光环 + Fly-to 居中），在站点信息卡中点击「查看时刻表」（或通过 TabBar 直接进入）：
1. **顶部筛选器**：
   - 线路切换 Chips（若为换乘站，按原稿线路色展示各条经停线路）；
   - 运行方向 Tab（例如 `开往 牡丹园` / `开往 新宫`；环线显示 `内环` / `外环`）；
   - 日期类型开关：**`平日（工作日）`** / **`双休日`**（默认按当前系统日期自动选中）。
2. **分小时时刻表视图**：
   - 按 `05`、`06` … `23`、`00` 小时行整齐排列发车分钟（等宽字体 `tabular-nums`）；
   - **区间车 / 快车高亮区分**：区间车发车时刻旁带彩色微型徽章（如 `区·公益西桥` / 不同角标色），悬浮或点击显示该班次完整停靠站清单与各站到达时刻；
   - 自动滚动并高亮**当前地图时钟之后的下一班车**及精确倒计时；
   - 点击时刻表中任意班次，立即在地图上**锁定并追踪这趟列车**（若当前未开启实时车辆层，自动平滑切换开启并跳转至对应时刻）。

### 6.4 路线规划与全区间耗时标注
- **多策略推荐**：任选起终点，在 `< 3 ms` 内返回 Top 3–5 条推荐路径（默认**时间最短**，备选**少换乘**、**少长距离步行换乘**）：
  - 若开启「实时车辆层」或启用时刻表算路，使用 **RAPTOR** 基于当前地图时钟与平日/双休日时刻表计算**真实候车 + 乘车 + 换乘衔接时间**（并自动避开停运或无法到达目标站的区间车！）；
  - 静态模式下使用时间依赖 **Dijkstra + Yen's K-Shortest** 毫秒级出结果。
- **地图路线全分段耗时标注（核心要求）**：
  - 选中任意推荐方案后，除高亮路径外，渲染器自动在路线沿途**每一个相邻区间**显示该段耗时（如 `2分`、`3分`），并**在每一个换乘节点（特别是长距离站内换乘与出站虚拟换乘点）醒目标出换乘耗时**（如 `长换乘 7分` / `出站换乘 9分`）；
  - 路线卡片同步列出：总预计用时、**总里程（基于每条边真实物理距离求和，精确到 `0.1 km`）**、分段乘坐线路、区间车提醒与具体拟乘班次。

---

## 7. 配色（单套原稿 + 暗黑模式）、开源字体与 M3 动效规范

### 7.1 配色策略：忠实原稿 + 原生暗黑模式
- **取消多主题色卡切换**：全网线路颜色、车站描边、换乘符号色严格采纳原 `.ai` 文件的最终定稿色彩，确保辨识度与原作品高度一致。
- **完整支持亮色 / 暗黑模式（Dark Mode）**：
  - 支持 `跟随系统` / `浅色` / `深色` 切换，通过 WebGL2 调色板 Uniform 与 CSS M3 Token 在 1 帧内平滑过渡；
  - **亮色模式**：还原原稿纯净浅底 + 柔和青灰田字格 + 深色站名 + 标志性深靛蓝底部 Bar；
  - **暗黑模式**：底图转为护眼深蓝灰（`#0E131F`，呼应原图深靛蓝基因，非刺眼纯黑），田字格降低明度，站名转为高可读浅灰白并加暗色描边防压线，暗色线路（如深蓝、深紫类线路）自动应用基于 HCT 色彩空间的轻度提亮修正（`L*` 补偿），保证暗底上的 WCAG AA 级对比度。

### 7.2 100% 开源字体替换方案
彻底移除专有商业字体，全套采用 **SIL OFL 1.1 完全开源字体**（支持零版权顾虑的网页加载与离线 MTSDF 烘焙）：

| 原 `.ai` 字体 | 用途 | 最终开源替代方案（OFL 1.1） | 风格还原度与工程优势 |
| :--- | :--- | :--- | :--- |
| **`SmileySans-Oblique`（得意黑）** | 主标题、特殊标识 | **直接沿用 `SmileySans-Oblique`（得意黑）** | 原稿本身即为开源字体，100% 原汁原味。 |
| **`MicrosoftYaHei`（微软雅黑）** | 站名（含横排与竖排）、说明正文 | **`Source Han Sans SC` / `Noto Sans SC`（思源黑体）**（备选：`LXGW Neo XiHei`） | 现代中性无衬线黑体，字重齐全，原生支持完整简繁字符与中文竖排字形；与微软雅黑屏幕观感最接近且 100% 开源合规。 |
| **`Bahnschrift`** | 线路编号、区间用时数字、时刻表与底部时钟 | **`DINish`**（首选）或 **`Barlow Semi Condensed`** | `Bahnschrift` 本身源自德国 DIN 1451；`DINish` 为同源开源复刻，`Barlow` 亦属工业圆角窄体体系，均原生支持 **`tabular-nums`（等宽数字）**，时钟与时刻表动态跳动绝不左右抖动。 |

### 7.3 Material Design 3 动效规范（Motion Tokens）
全部动效（包括 WebGL 画布动画与 Svelte DOM 界面动画）统一由同一套 M3 Motion 物理曲线驱动，拒绝生硬的匀速直线过渡：

| 交互场景 | M3 曲线 / 物理参数 | 视觉表现 |
| :--- | :--- | :--- |
| **点击站点** | Expressive Spatial Spring（`stiffness: 500, damping: 28`） | 站点圆点/换乘胶囊弹性放大回弹 + 双层扩散脉冲光环 + 相机避让 UI 面板的平滑阻尼 Fly-to。 |
| **互斥图层切换**（区间用时 ⊕ 实时车辆） | Standard Easing（`220 ms`）+ 微缩放（`0.92 ↔ 1.0`） | 旧层柔和淡出缩小，新层同步淡入显现，同时底栏时钟条以 M3 Container Transform 弹簧展开/收起。 |
| **路线高亮与分段耗时浮现** | Emphasized Decelerate（`350 ms`） | 无关线路压暗，推荐路径由起点向终点沿弧长轻盈点亮，各区间与长换乘耗时盾牌依次级联弹出。 |
| **底部 TabBar / Bottom Sheet / Dialog** | M3 Standard Spring + 触摸跟手惯性阻尼 | 移动端三段式 Sheet 物理吸附，支持速度预测（Fling）无缝展开/收起；按钮遵循 M3 Ripple 与 State Layer 反馈。 |
| **暗黑模式切换** | Standard Easing（`260 ms`） | WebGL 背景/田字格/调色板 Uniform 与外层 HTML CSS 变量逐帧同步插值，无闪白撕裂。 |

---

## 8. 性能预算与 GitHub Pages 部署策略

| 资源项 | 预估传输体积（Brotli/gzip） | 加载时机 |
| :--- | :---: | :--- |
| Svelte 5 + WebGL2 渲染器 + 算路/列车引擎 + M3 UI | ~95–130 KB | 首屏核心 |
| `network_geo.bin`（线段折点/弧长表/边距离/448 站/换乘）+ `style.json` | ~45–75 KB | 首屏核心 |
| 开源字体无损 MTSDF 图集（`glyphs_mtsdf.webp` + 度量表） | ~120–180 KB | 首屏核心 |
| 必要装饰插图精灵（`sprites.webp`：指北针/徽章/小巧思） | ~40–70 KB | 首屏核心 |
| **首屏总传输体积** | **~300–455 KB** | **首帧 `< 80 ms`，零后端直出** |
| 真实时刻表分包（`timetable_weekday.bin` / `timetable_weekend.bin`） | 各 ~150–250 KB | 后台静默懒加载 + IndexedDB 持久化缓存 |
| **运行时目标** | **5–6 Draw Calls · 60–120 fps · 列车热更新 `< 0.15 ms/帧`** | 兼容桌面主流浏览器、iOS Safari、微信 WebView |

- **GitHub Pages 极简部署流**：`source/` 原稿不入库；离线数据编译脚本输出轻量静态产物到 `public/data/`；GitHub Actions 仅执行纯前端 Vite 构建（耗时 ~15 秒）并发布至 GitHub Pages。

---

## 9. 推荐工程结构

```text
time-map-of-BIRT-web/
├── doc/
│   └── tech-spec.md                    # 本文档（最终架构与设计规范）
├── source/                             # 本地原稿与源表（.gitignore 忽略）
├── scripts/
│   ├── extract-from-ai.py              # 从 BJMINI.ai 抽取初始线段折点、站点与少量插图
│   ├── import-subway-tools.py          # 同步解析 Beijing-Subway-Tools 时刻表与边距离
│   └── build-assets.ts                 # 编译 network_geo.bin / timetable_*.bin / 开源 MTSDF
├── data/
│   ├── tracks.json                     # 结构化线路线段与圆角数据（脱离 AI 可独立维护）
│   ├── stations.json                   # 448 站坐标、图元类型与站名排版
│   ├── transfers.json                  # 站内/长换乘/出站虚拟换乘耗时
│   └── style.json                      # 原稿定稿配色、暗黑修正色阶与线宽规范
├── public/
│   └── data/                           # 供前端零拷贝直读的压缩二进制与图集产物
├── src/
│   ├── engine/
│   │   ├── WebGLMapRenderer.ts         # 纯 WebGL2 5-6 DC 程序化 SDF 引擎
│   │   ├── CameraSpring.ts             # M3 弹簧 Fly-to、阻尼惯性缩放、视口安全区避让
│   │   ├── SpatialGrid.ts              # O(1) 站点/线段拾取空间网格
│   │   └── shaders/                    # grid / sdf_track / sdf_station / mtsdf_text / sdf_train
│   ├── core/
│   │   ├── LayerStore.svelte.ts        # 分层状态机（含 区间用时 ⊕ 实时车辆 互斥逻辑）
│   │   ├── TimetableEngine.ts          # 平日/双休日时刻表加载、O(1) 站表查询、区间车识别
│   │   ├── TrainSimulator.ts           # SOA TypedArray 零 GC 列车运动仿真（00:00-24:00 + 倍速）
│   │   └── RoutePlanner.ts             # RAPTOR + K-Shortest（输出全区间耗时、长换乘耗时与总里程）
│   ├── ui/
│   │   ├── theme/m3Tokens.ts           # M3 亮/暗色 Token + Expressive Motion 物理参数
│   │   ├── BottomDockBar.svelte        # 顶层原生底部 Bar（桌面 Dock / 手机 M3 TabBar）
│   │   ├── TimeControlBar.svelte       # 00:00-24:00 时钟滑块、平日/双休日与多倍速控制
│   │   ├── SearchRouteSheet.svelte     # 起终点搜索、推荐路线卡与全分段耗时/里程详情
│   │   ├── StationTimetableModal.svelte# 对标 Railbox 的站点/线路/方向时刻表（标注区间车）
│   │   ├── LayerControlDrawer.svelte   # 图层管理与互斥模式切换面板
│   │   └── LegendInfoDialog.svelte     # 完整复刻图一的图例示意、注意事项与版权信息
│   └── App.svelte
└── .github/workflows/deploy.yml        # GitHub Pages 自动构建部署
```

---

## 10. 分阶段落地路线图

1. **M1 — 数据抽取与程序化底座（核心数据闭环）**
   - 编写抽取与整合脚本：从 `BJMINI.ai` 提取线路折点/站点/少量必要插图，融合 `北京地铁时间数据库.xlsx` 与 `Beijing-Subway-Tools`（平日/双休日时刻表、区间车交路、边物理距离）；
   - 使用开源字体（`得意黑` + `思源黑体` + `DINish`/`Barlow`）烘焙无损 MTSDF 图集，输出全套紧凑静态二进制产物。
2. **M2 — 极致性能 WebGL2 程序化引擎与亮/暗模式**
   - 实现 5–6 Draw Calls 解析 SDF 渲染（田字格、地铁/市郊/虚拟换乘线型、6 类站点符号、六边形区间用时盾牌、MTSDF 横/竖排文字、装饰插图）；
   - 实现 M3 站点点击弹性放大与脉冲光环、避让 UI 面板的 Fly-to 相机、语义缩放以及原稿配色 + 暗黑模式无缝切换。
3. **M3 — 顶层原生 TabBar、互斥分层与实时列车/时刻表系统**
   - 实现桌面底部 Dock + 移动端 M3 Navigation Bar & Bottom Sheet（还原图一深靛蓝+窗棂+“北京”品牌栏，内置图例与注意事项弹窗）；
   - 打通 **「区间用时层 ⊕ 实时车辆层」互斥状态机**；
   - 上线零 GC 真实时刻表列车仿真（`00:00–24:00` 任意时钟、多倍速流逝、到点精准停站、全程/区间车视觉区分）与对标 Railbox 的站点时刻表查询面板。
4. **M4 — 全分段路线规划与极致打磨上线**
   - 接入 **RAPTOR + K-Shortest** 算路引擎，实现路线高亮、**每区间耗时与长距离换乘耗时全标牌展示**、总里程计算与拟乘车次追踪；
   - 完成 60–120 fps 真机性能压测（含 iOS Safari / 手机端触摸手势）、IndexedDB 离线缓存与 GitHub Pages 自动发布。
