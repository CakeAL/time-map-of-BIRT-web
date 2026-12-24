# Third-Party Notices & Asset Licenses

This repository uses **split licensing** so that original software source code and third-party / derivative creative assets each comply strictly with their respective licenses.

---

## 1. Original Software Source Code — GNU GPLv3 (`GPL-3.0-only`)

All original source code in this repository — including `src/`, `scripts/`, `crates/svg-to-webgl/`, `tests/`, `index.html`, and build/configuration files — is licensed under the **GNU General Public License v3.0**. See [`LICENSE`](./LICENSE) for the full license text.

---

## 2. Map-Derived Visual & Geometry Assets — `CC BY-NC-SA 4.0`

The following files are derivative works compiled or extracted from **《北京轨道交通时间图》（Time Map of Beijing Internal Railway Transit）** by **@西直门城楼** (https://space.bilibili.com/54041288):

- `public/data/map_base.bin.gz`
- `public/data/map_times.bin.gz`
- `public/assets/*`
- `public/favicon.svg`
- `public/icons/*` (PWA app icons rasterized from `public/favicon.svg`)

In strict accordance with the original author's license, these derivative map assets remain licensed under **Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0)**:

- License text: https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode
- Human-readable summary (中文): https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans
- **NonCommercial (NC)**: You may not use these map visual/geometry assets for commercial purposes.
- **Attribution (BY)**: Credit must be given to the original author **@西直门城楼**.
- **ShareAlike (SA)**: Any remix, transformation, or build upon these map assets must be distributed under the same CC BY-NC-SA 4.0 license.

---

## 3. Self-Hosted Open-Source Fonts — `SIL OFL 1.1`

No proprietary/commercial fonts are bundled or distributed in this repository. All bundled web fonts under `public/fonts/` are licensed under the **SIL Open Font License 1.1**:

- **SmileySans (得意黑)** — `public/fonts/SmileySans-Oblique.woff2`
  - Upstream: https://github.com/atelier-anchor/smiley-sans
  - License: SIL OFL 1.1
- **Barlow Semi Condensed** — `public/fonts/BarlowSemiCondensed-SemiBold.woff2`, `public/fonts/BarlowSemiCondensed-Bold.woff2`
  - Upstream: https://github.com/jpt/barlow
  - License: SIL OFL 1.1

---

## 4. Public Transit Timetable & Network Data Acknowledgments

Structured topology, transfer walking metadata, and compiled timetables under `data/` and `public/data/` (`network.json.gz`, `timetable_weekday.bin.gz`, `timetable_weekend.bin.gz`) reference and incorporate publicly available Beijing rail transit operational schedules, including:

- **Beijing-Subway-Tools** by Mick235711: https://github.com/Mick235711/Beijing-Subway-Tools
- Publicly published Beijing Subway / Beijing MTR / China Railway 12306 Beijing Suburban Railway timetables.

---

## 5. Major Open-Source Libraries Used

### Runtime / Frontend
- **Svelte 5** — MIT License (https://github.com/sveltejs/svelte)
- **@material/material-color-utilities** — Apache-2.0 License (https://github.com/material-foundation/material-color-utilities)

### Offline Vector Compiler (`crates/svg-to-webgl`)
- **usvg** — MPL-2.0 License (https://github.com/linebender/resvg)
- **lyon_tessellation** — MIT / Apache-2.0 Dual License (https://github.com/nical/lyon)
- **flate2** — MIT / Apache-2.0 Dual License (https://github.com/rust-lang/flate2-rs)

### Build & Test Tooling
- **Vite** — MIT License
- **Vitest** — MIT License
- **TypeScript** — Apache-2.0 License
- **json5** — MIT License
- **tsx** — MIT License
