# 新线开通与时刻表标准更新流程

本指南汇总每次北京轨道交通**新线开通、新车站启用、车站更名或时刻表大改版**时，在本项目中完成端到端数据更新的标准操作步骤。

> **隐私与版权红线**：`source/` 与 `.cache/` 目录均已被 `.gitignore` 忽略，**严禁**将 `.ai` 原稿、Excel 源表或上游缓存文件提交至 Git 仓库，仅提交配置文件、构建脚本、`public/data/*` 脱敏产物与测试/文档变更。

---

## 步骤 1：更新 `source/` 原始底图与用时表

将新版原稿文件覆盖放入 `source/`（不会进入 Git）：
- `source/BJMINI.ai`：新版 Illustrator 矢量底图（保留原始图层命名）。
- `source/北京地铁时间数据库.xlsx`：新版区间实测用时表（新线请确认存在对应工作表，如 `M22`）。

> **说明**：所有构建脚本（`build-svg-layers.ts`、`build-network.ts`、`extract-brand-assets.ts`）已通过 [`scripts/lib/bjmini-pdf.ts`](../scripts/lib/bjmini-pdf.ts) 的 `readAiOcgMap()` 按中文图层名动态解析 OCG ID（`线路图标`、`小物件`、`线路`、`市郊系统站点`、`虚拟换乘`、`地铁系统站点`、`出入口`、`站名`、`快捷时间`、`特殊小巧思`、`徽章`、`图例`、`指北针`），重新导出 `.ai` 后即使 Illustrator 重排了对象编号也无需手工修改脚本。

---

## 步骤 2：拉取上游最新时刻表数据

从 [`Mick235711/Beijing-Subway-Tools`](https://github.com/Mick235711/Beijing-Subway-Tools) 同步最新 `.json5` 文件到 `.cache/bst/`：

```bash
# 一键拉取最新 main 分支（若网络较慢，可先用 gh api 拉取变动文件到临时目录后加 --dir）
pnpm sync:timetables -- --no-build

# 或者从本地目录同步
pnpm sync:timetables -- --no-build --dir /path/to/data/beijing
```

脚本会自动打印 `.cache/bst/` 中**尚未注册**的新线路文件（如 `line22.json5`），提示下一步加入 `data/lines.config.json`。

若上游修改了 `.json5` 语法（如省略 `derive_from.name`、新增 `real_start` / `real_end` 等字段），请先在 [`scripts/build-timetables.ts`](../scripts/build-timetables.ts) 中补齐对应解析逻辑。

---

## 步骤 3：更新声明式配置与人工核验规则

按本次开通/改名内容逐项检查以下文件：

1. **注册新线路（[`data/lines.config.json`](../data/lines.config.json)）**
   - 确认 `aiColor` **严格等于 `source/BJMINI.ai` 中该线轨道的外描边 Hex 色值**（供 `mergeColorPolylines` 自动切片，勿直接照抄官网色值导致找不到轨道）。
   - 为暗黑模式提供高可读的 `darkColor`。
   - 示例：
     ```json
     { "code": "M22", "bstFile": "line22.json5", "name": "22号线", "shortName": "22", "aiColor": "#BF719B", "darkColor": "#DF8FB9", "style": "metro" }
     ```
2. **车站更名与坐标覆写**
   - [`data/station-overrides.json`](../data/station-overrides.json)：同步修改已覆写站点的键名（如 `通州北关` → `运河商务区`）。
   - [`scripts/build-network.ts`](../scripts/build-network.ts) 中的 `NAME_ALIASES`：补充旧站名或底图简称别名，确保匹配稳健。
3. **长距离换乘时长覆写（[`scripts/build-network.ts`](../scripts/build-network.ts)）**
   - 若上游 `metadata.json5` 的换乘分钟数与原稿 `BJMINI.ai` 徽章或实地核验不一致（尤其是非右上角偏置的徽章），在 `TRANSFER_MINUTE_OVERRIDES` 中显式指定：
     ```ts
     const TRANSFER_MINUTE_OVERRIDES: Record<string, number> = {
       '管庄|M1|M22': 10,
       '管庄|M22|M1': 10,
       '北运河东|M6|M22': 15,
       '北运河东|M22|M6': 15,
     };
     ```
4. **临近火车站标签（[`scripts/build-network.ts`](../scripts/build-network.ts)）**
   - 在 `RAILWAY_ADJACENT_MAP` 中维护 `地铁站名 -> 临近国铁站名`（注意必须与 BST 中的地铁站名完全一致，例如 M3 的 `朝阳站`）：
     ```ts
     '北运河东': '北京通州站',
     '石门': '顺义站',
     ```
   - 站点详情卡 [`src/ui/StationCard.svelte`](../src/ui/StationCard.svelte) 会自动将 `nearRailwayName` 渲染为 `临近xx站` 标签（换乘枢纽站同时保留换乘类型标签与 `临近xx站` 标签）。
5. **UI 线路徽章与英文副标题**
   - [`src/ui/LineExplorerModal.svelte`](../src/ui/LineExplorerModal.svelte)：在 `LINE_EN_NAME`（及非纯数字线 `LINE_CODE_HINT`）中补充新线名称。
   - [`src/ui/LineBadge.svelte`](../src/ui/LineBadge.svelte)：若 [`src/ui/aiLineLogos.ts`](../src/ui/aiLineLogos.ts) 暂无该线原稿矢量字形，会自动使用 `Barlow Semi Condensed` 文字兜底渲染。
6. **票价规则核对（[`src/core/fareCalculator.ts`](../src/core/fareCalculator.ts)）**
   - 普通并网地铁无需改动，里程公式 `6 + ceil((km - 32) / 20)` 自动覆盖新最高票价（如 22 号线开通后 `燕山 ↔ 平谷` 自动算出 ¥12）。
   - 若新增**不并网独立计费**线路（如机场线、有轨电车、市郊铁路），须将其加入 `SEPARATE_FARE_LINES`。

---

## 步骤 4：全量重编数据产物

```bash
# 1. 重新编译拓扑路网、坐标切片、OCG 徽章锚定与换乘规则
pnpm build:network

# 2. 重新编译平日/双休日二进制时刻表
pnpm build:timetables

# 3. 重新编译矢量底图与区间用时层（若 Rust 编译器已构建可加 SKIP_CARGO_BUILD=1 跳过 cargo）
SKIP_CARGO_BUILD=1 pnpm build:svg
```

> 仅当原稿底栏图例、BIRT 徽章或指北针美术本身有改版时，才需要额外运行 `pnpm build:brand`。

**构建日志必查指标**：
- `interpolated: 0`（无未匹配被迫插值的车站）
- `fallback: 0`（无回退成直线的轨道边）
- `Zig-zag anomalies: 0`（无站序折返/错位）
- `anchored X/Y OCG 101 badge coords`（尽量接近 100%；若出现个别漏锚定，排查是否有市郊跨线压住地铁徽章）

---

## 步骤 5：更新回归测试并完成验证

1. 在 [`tests/core.test.ts`](../tests/core.test.ts) 中同步更新/新增断言：
   - 总线路数（`net.lines.length`）；
   - 更名站不存在旧名、存在新名及正确换乘线列表；
   - 新线站数、关键换乘耗时（如 `600s` / `900s`）、临近火车站 `nearRailwayName`、最高票价（如 `¥12`）；
   - 原本跨过未开通站的双区间（如 `M14` 原 `大望路—金台路`）拆回独立区间后的耗时断言。
2. 执行完整校验：
   ```bash
   pnpm check && pnpm test && pnpm build
   ```
3. 在 [`doc/timetable-updates.md`](../doc/timetable-updates.md) 追加本次更新摘要与实测产物大小。

---

## 步骤 6：原子化提交

确认 `git status` 不包含 `source/`、`.cache/` 或临时文件后，提交变更：

```bash
git add data/ scripts/ src/ public/data/ tests/ doc/
git commit -m "feat(路网): 接入 XX号线、同步最新时刻表与底图"
```
