# AGENTS.md — 北京轨道交通时间图（Web 版）工程协作规范

> 本文件面向所有参与开发的 AI Agent 与开发者，定义了不可违背的架构红线、性能纪律、视觉规范与提交习惯。完整设计以 [doc/tech-spec.md](./doc/tech-spec.md) 为唯一权威参考。

---

## 1. 核心架构红线（不可违背）

1. **矢量编译 WebGL2 零卡顿底图 + 结构化数据驱动动态叠加层**
   - **禁止**把整张 `.ai` / PDF 导出为位图瓦片，也**禁止**把数万 SVG DOM 节点直接挂载进浏览器主线程（会造成缩放/拖拽卡顿）。
   - 离线由 Rust（`crates/svg-to-webgl`，基于 `usvg + lyon_tessellation`）将 `source/BJMINI.ai` 的原始 OCG 矢量图层预三角化并 `u16` 量化为极轻量二进制 GPU 网格（`public/data/map_base.bin.gz` 与 `public/data/map_times.bin.gz`），运行时由纯手写 WebGL2 渲染器零 DOM 直绘，并同步支持世界空间跟随移动的 `田字格` 着色器与 GPU `colorClass` 暗黑模式平滑插值。
   - 拓扑路网（`public/data/network.json`）、平日/双休日二进制时刻表（`timetable_weekday.bin` / `timetable_weekend.bin`）、路线双 Pass 高亮丝带、原稿四叶草/花边徽章耗时标牌、M3 点击脉冲与 0-GC Instanced SDF 实时列车全部由结构化数据驱动叠加在同一 WebGL2 画布上。
   - 品牌装饰资产（`public/favicon.svg` 原稿花边徽章、`public/assets/beijing-calligraphy.svg` 书法矢量）以轻量 SVG 形式供顶层 HTML/CSS UI 使用。
2. **底栏必须在网页最顶层（严禁画进 Canvas/WebGL）**
   - 原 PDF 底部横幅重构为**最顶层原生 HTML/CSS UI**（桌面端还原 `.ai` 浅蓝灰窗棂 + “北京”书法 + 跨缝凸出 BIRT 徽章 + 深靛蓝窗棂控制栏；移动端自动适配为 **Material Design 3 Navigation Bar + 可拖拽三段式 Bottom Sheet**），包含图例与注意事项弹窗入口。
3. **声明式高可扩展性**
   - 所有线路元数据、市郊铁路、站位人工校验覆写均外置在 `data/`（`lines.config.json`、`suburban.json`、`station-overrides.json`），新开线路或更新时刻表只需编辑配置或执行 `pnpm sync:timetables` / `pnpm build:data`。
4. **严格分层与互斥规则**
   - 所有视觉图层均须独立可控。
   - **「区间用时层」**与**「实时车辆层」严格互斥**（二选一或同时关闭）；在状态机层强约束，禁止两层同时常驻叠加造成视觉混乱。
   - **例外**：处于「路线规划结果态」时，推荐路线沿途的**每一个相邻区间耗时**及**长距离换乘 / 出站虚拟换乘耗时**必须使用原稿风格四叶草盾牌 / 花边圆章清晰标注在路线上。
5. **配色、M3 动态取色与字体纪律**
   - **单一原稿配色 + 暗黑模式**：严格还原 `.ai` 原稿线路与图元配色，**不引入多主题色卡切换**；完整支持亮色 / 暗黑模式（Dark Mode）平滑过渡（暗底采用低眩光深蓝灰并做暗色线路微提亮补偿）。
   - **M3 动态线路取色**：站点卡片、时刻表弹窗、路线面板通过 `@material/material-color-utilities`（`SchemeTonalSpot`）实时提取当前选中线路颜色生成高可读 M3 色阶，在换乘站切换不同线路时界面配色同步联动过渡。
   - **100% 开源字体（SIL OFL 1.1）**：禁止分发微软雅黑、Bahnschrift 等商业字体。UI 统一使用 `SmileySans-Oblique`（得意黑）、`Source Han Sans SC` / `Noto Sans SC`（思源黑体）与 `DINish` / `Barlow Semi Condensed`（启用 `tabular-nums` 等宽数字）；地图文字由离线 Rust 管线烘焙为纯几何网格，不分发任何商业字体文件。

---

## 2. 极致性能红线

1. **渲染预算**：纯手写 TypeScript + WebGL2，不引入 Three.js / PixiJS 等重型图形框架；每帧严格控制在 **5–6 Draw Calls**；目标全端稳跑 **60–120 fps**。
2. **热循环零 GC**：`requestAnimationFrame` 渲染循环、相机弹簧更新、实时列车插值更新中**严禁每帧创建临时对象/数组**，统一使用预分配的 SOA 扁平 `TypedArray` + `gl.bufferSubData`。
3. **体积与加载预算**：
   - 首屏核心包（UI + 引擎 + 路网几何 + 样式 + 开源 MTSDF 图集 + 少量精灵）目标 **`<= 450 KB` gzip**，首帧 **`< 80 ms`**；
   - 真实时刻表按平日/双休日拆分为独立二进制分包，**后台懒加载 + IndexedDB 持久化缓存**，绝不阻塞首屏渲染。
4. **纯 TS + `TypedArray` 算路**：全网 ~448 站下优先纯 TS（可放 Web Worker），无需为运行时算路引入重型 WASM 胶水代码。

---

## 3. 时刻表、实时列车与路线规划规范

1. **数据源对齐**：参考 `Mick235711/Beijing-Subway-Tools` 与 Railbox 逻辑，融合 `source/北京地铁时间数据库.xlsx`，确保包含：
   - **平日（Weekday）**与**双休日（Weekend）**独立时刻表；
   - **区间车（小交路/半程末班车）与全程车/快慢车**明确区分（数据结构、地图车辆样式、时刻表列表与路线详情均须清晰标识）；
   - **每条边的物理距离（米）**，用于路线总里程展示与物理加减速仿真。
2. **时钟与精准到站**：
   - 支持 **`00:00–24:00` 任意时刻跳转**（正确处理 `24:00+` 跨午夜末班车回绕）与多倍速时间流逝（`1× / 5× / 10× / 20× / 60× / 120×`）；
   - 到达时刻表中的到/发时刻时，列车**必须精准停靠于对应站点坐标**；站间采用弧长参数化 + S 型加减速缓动沿线路精确运行。
3. **站点时刻表查询**：点击任意站点可按 `站点 × 线路 × 方向 × 平日/双休日` 查阅分小时时刻表、高亮下一班车与倒计时，点击具体班次可在地图上直接追踪该车。

---

## 4. Material Design 3（M3）交互与动效规范

- 全站 UI 与画布交互统一采用 M3 Expressive / Standard Motion 物理弹簧与缓动曲线（禁止生硬线性动画）：
  - 点击站点：弹性扩大（Scale Spring）+ 扩散脉冲光环 + 自动避让顶部/底部 UI 的平滑 Fly-to 居中；
  - 图层互斥切换与暗黑模式：220–260 ms 平滑插值过渡；
  - 移动端：触摸热区 ≥ 48×48 dp，适配 `env(safe-area-inset-bottom)`，支持双指阻尼缩放与三段式 Bottom Sheet 跟手惯性吸附。

---

## 5. Git 工作流与仓库卫生

1. **小步提交（Commit Every Step）**：每完成一个独立的里程碑或功能子步骤，验证通过后立即执行一次原子化 `git commit`，使用 Conventional Commits 风格（`docs:`、`chore:`、`feat:`、`fix:`、`perf:`、`refactor:`、`test:`）。
2. **绝不提交私密/版权资产**：`source/` 目录已由 `.gitignore` 忽略，**严禁**提交 `.ai` 原稿、源 Excel 或任何商业字体文件；离线编译器产出的轻量脱敏数据与开源字体资源方可入库。
3. **每步提交前自检**：
   - 前端改动前必跑类型检查与构建（`pnpm check` / `pnpm build`）及对应单元测试（`pnpm test`）；
   - 数据编译脚本改动必跑拓扑一致性与孤立站/断边校验。
