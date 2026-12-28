<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { MobileTab, SpeedOption } from '../core/types';
  import { formatClockHMS } from './formatters';
  import Icon from './Icon.svelte';

  interface Props {
    activeTrainCount: number;
    onResetView: () => void;
    onOpenRoute: () => void;
    onOpenTimetable: () => void;
  }

  let { activeTrainCount, onResetView, onOpenRoute, onOpenTimetable }: Props = $props();

  const speeds: SpeedOption[] = [1, 5, 10, 20, 60, 120];

  let editingExactTime = $state(false);
  let draftTime = $state('');

  function handleClockInput(e: Event) {
    const val = Number((e.currentTarget as HTMLInputElement).value);
    appState.setClockSec(val);
  }

  function handleExactTimeFocus() {
    editingExactTime = true;
    draftTime = formatClockHMS(appState.clockSec);
  }

  function handleExactTimeInput(e: Event) {
    const val = (e.currentTarget as HTMLInputElement).value;
    draftTime = val;
    if (!val || !val.includes(':')) return;
    const parts = val.split(':').map(Number);
    const h = parts[0] ?? 0;
    const m = parts[1] ?? 0;
    const s = parts[2] ?? 0;
    if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return;
    appState.setClockSec(h * 3600 + m * 60 + s);
  }

  function handleExactTimeBlur() {
    editingExactTime = false;
  }

  function nudgeClock(deltaSec: number) {
    appState.setClockSec(appState.clockSec + deltaSec);
  }

  function handleSliderWheel(e: WheelEvent) {
    e.preventDefault();
    e.stopPropagation();
    const dir = e.deltaY < 0 || e.deltaX > 0 ? 1 : -1;
    const stepSec = e.shiftKey ? 10 : e.altKey ? 300 : 60;
    nudgeClock(dir * stepSec);
  }

  function handleMobileTab(tab: MobileTab) {
    appState.activeMobileTab = tab;
    if (tab === 'route') {
      appState.showRoutePanel = true;
      appState.showLinesModal = false;
      appState.showTimetableModal = false;
      appState.showLegendDialog = false;
      appState.showLayerDrawer = false;
    } else if (tab === 'lines') {
      appState.openLineExplorer();
      appState.showRoutePanel = false;
      appState.showLayerDrawer = false;
    } else if (tab === 'timetable') {
      onOpenTimetable();
    } else if (tab === 'legend') {
      appState.showLegendDialog = true;
      appState.showLinesModal = false;
      appState.showRoutePanel = false;
      appState.showTimetableModal = false;
      appState.showLayerDrawer = false;
    } else {
      appState.showRoutePanel = false;
      appState.showLinesModal = false;
      appState.showTimetableModal = false;
      appState.showLegendDialog = false;
    }
  }
</script>

<!-- Mobile floating M3 Clock Mini-Sheet when Live Trains mode is active (hidden while route sheet is open to avoid overlap) -->
{#if appState.showLiveTrains && !appState.showRoutePanel}
  <div class="mobile-clock-strip" role="region" aria-label="实时车辆时钟控制">
    <div class="m-clock-top">
      <button
        class="m-play-fab"
        onclick={() => (appState.isPlaying = !appState.isPlaying)}
        aria-label={appState.isPlaying ? '暂停' : '播放'}
      >
        <Icon name={appState.isPlaying ? 'pause' : 'play'} size={18} />
      </button>
      <label class="clock-picker" title="点击输入精确时刻（时:分:秒）">
        <input
          class="clock-readout-input tabular-nums"
          type="time"
          step="1"
          value={editingExactTime ? draftTime : formatClockHMS(appState.clockSec)}
          onfocus={handleExactTimeFocus}
          oninput={handleExactTimeInput}
          onblur={handleExactTimeBlur}
          aria-label="精确输入时间"
        />
      </label>
      <button
        class="m-chip"
        onclick={() => (appState.calendar = appState.calendar === 'weekday' ? 'weekend' : 'weekday')}
      >
        {appState.calendar === 'weekday' ? '平日' : '双休'}
      </button>
      <button
        class="m-chip tabular-nums"
        onclick={() => {
          const idx = speeds.indexOf(appState.speed);
          appState.speed = speeds[(idx + 1) % speeds.length];
        }}
      >
        {appState.speed}×
      </button>
      <span class="train-pill tabular-nums">{activeTrainCount} 车</span>
    </div>
    <div class="slider-row">
      <button
        class="nudge-btn"
        onclick={(e) => nudgeClock(e.shiftKey ? -10 : -60)}
        title="后退 1 分钟（Shift+点击 10 秒）"
        aria-label="后退 1 分钟"
      >−1分</button>
      <input
        class="time-slider"
        type="range"
        min="0"
        max="86399"
        step="1"
        value={Math.floor(appState.clockSec)}
        oninput={handleClockInput}
        aria-label="调整时间 00:00 至 24:00"
      />
      <button
        class="nudge-btn"
        onclick={(e) => nudgeClock(e.shiftKey ? 10 : 60)}
        title="前进 1 分钟（Shift+点击 10 秒）"
        aria-label="前进 1 分钟"
      >+1分</button>
    </div>
  </div>
{/if}

<!-- Desktop Top-Layer Bottom Dock faithfully restoring BJMINI.ai Figure 1 + Image 9 Emblem -->
<header class="desktop-dock-wrap" aria-label="主控制底栏">
  <!-- Protruding Image 9 Scalloped BIRT Monogram Emblem straddling the top seam! -->
  <button
    class="seam-emblem"
    onclick={() => (appState.showLegendDialog = true)}
    title="北京轨道交通时间图 · 图例与说明"
  >
    <img src="./favicon.svg" alt="BIRT 徽标" width="44" height="44" />
  </button>

  <div class={['desktop-dock', { 'live-open': appState.showLiveTrains }]}>
    <!-- Left Light-Lattice Panel with authentic extracted "北京" Calligraphy SVG -->
    <button
      class="brand-lattice-left"
      onclick={() => (appState.showLegendDialog = true)}
      title="查看图例示意、注意事项与版本信息"
    >
      <img
        src="./assets/beijing-calligraphy.svg"
        alt="北京"
        class="beijing-svg"
      />
    </button>

    <!-- Right Deep-Indigo Lattice Main Bar -->
    <div class="dock-indigo-body">
      <button
        class="title-block"
        onclick={() => (appState.showLegendDialog = true)}
        title="查看图例示意、注意事项与版本信息"
      >
        <span class="brand-title">北京轨道交通<span class="brand-warm">时间图</span></span>
        <span class="brand-sub tabular-nums"><span class="brand-warm">Time Map</span> of BIRT · v2.1.2612.1</span>
      </button>

      <!-- Mutually Exclusive M3 Segmented Control (区间用时 ⊕ 实时车辆) + Live Clock Deck -->
      <div class="dock-center">
        <div class="m3-segmented" role="group" aria-label="互斥图层模式">
          <button
            class={['seg-btn', { active: appState.showIntervalTimes }]}
            onclick={() => appState.toggleIntervalTimes()}
            title="开启/关闭区间用时层（与实时车辆互斥）"
          >
            <Icon name="timer" size={16} />
            <span>区间用时</span>
          </button>
          <button
            class={['seg-btn', { active: appState.showLiveTrains }]}
            onclick={() => appState.toggleLiveTrains()}
            title="开启/关闭时刻表实时车辆层（与区间用时互斥）"
          >
            <Icon name="train" size={16} />
            <span>实时车辆</span>
          </button>
        </div>

        {#if appState.showLiveTrains}
          <div class="clock-deck">
            <button
              class="dock-icon-btn play-btn"
              onclick={() => (appState.isPlaying = !appState.isPlaying)}
              title={appState.isPlaying ? '暂停时间流逝' : '继续时间流逝'}
            >
              <Icon name={appState.isPlaying ? 'pause' : 'play'} size={18} />
            </button>

            <div
              class="slider-group"
              onwheel={handleSliderWheel}
              title="拖动粗调 · 滚轮 ±1分钟（Shift+滚轮 ±10秒，Alt+滚轮 ±5分钟）· 点击时间可精确输入"
            >
              <div class="slider-meta">
                <label class="clock-picker" title="点击输入精确时刻（时:分:秒）">
                  <input
                    class="clock-readout-input tabular-nums"
                    type="time"
                    step="1"
                    value={editingExactTime ? draftTime : formatClockHMS(appState.clockSec)}
                    onfocus={handleExactTimeFocus}
                    oninput={handleExactTimeInput}
                    onblur={handleExactTimeBlur}
                    aria-label="精确输入时间"
                  />
                </label>
                <span class="train-count tabular-nums">
                  {appState.timetableLoading ? '加载时刻表…' : `${activeTrainCount} 辆运行中`}
                </span>
              </div>
              <div class="slider-row">
                <button
                  class="nudge-icon-btn"
                  onclick={(e) => nudgeClock(e.shiftKey ? -10 : -60)}
                  title="后退 1 分钟（Shift+点击 10 秒）"
                  aria-label="后退 1 分钟"
                >‹</button>
                <input
                  class="time-slider"
                  type="range"
                  min="0"
                  max="86399"
                  step="1"
                  value={Math.floor(appState.clockSec)}
                  oninput={handleClockInput}
                  aria-label="时间轴 00:00 到 24:00"
                />
                <button
                  class="nudge-icon-btn"
                  onclick={(e) => nudgeClock(e.shiftKey ? 10 : 60)}
                  title="前进 1 分钟（Shift+点击 10 秒）"
                  aria-label="前进 1 分钟"
                >›</button>
              </div>
            </div>

            <div class="cal-toggle" role="group" aria-label="时刻表日期类型">
              <button
                class={['cal-btn', { active: appState.calendar === 'weekday' }]}
                onclick={() => (appState.calendar = 'weekday')}
              >平日</button>
              <button
                class={['cal-btn', { active: appState.calendar === 'weekend' }]}
                onclick={() => (appState.calendar = 'weekend')}
              >双休</button>
            </div>

            <div class="speed-group" role="group" aria-label="时间流逝倍速">
              {#each speeds as sp}
                <button
                  class={['spd-btn tabular-nums', { active: appState.speed === sp }]}
                  onclick={() => (appState.speed = sp)}
                >{sp}×</button>
              {/each}
            </div>

            <button
              class="now-btn"
              onclick={() => appState.syncClockToNow()}
              title="同步当前北京时间"
            >
              此刻
            </button>
          </div>
        {/if}
      </div>

      <!-- Right M3 Action Controls -->
      <div class="dock-actions">
        <button
          class={['dock-btn', { active: appState.showRoutePanel }]}
          onclick={onOpenRoute}
          title="展开/收起路线规划面板"
        >
          <Icon name="directions" size={16} />
          <span>路线</span>
        </button>
        <button
          class={['dock-btn', { active: appState.showLinesModal }]}
          onclick={() => appState.openLineExplorer()}
          title="查看所有线路与原稿风格单线横轴"
        >
          <Icon name="lines" size={16} />
          <span>线路</span>
        </button>
        <button
          class={['dock-btn', { active: appState.showTimetableModal }]}
          onclick={onOpenTimetable}
          title="查看站点时刻表"
        >
          <Icon name="schedule" size={16} />
          <span>时刻表</span>
        </button>
        <button
          class={['dock-btn', { active: appState.showLayerDrawer }]}
          onclick={() => (appState.showLayerDrawer = !appState.showLayerDrawer)}
          title="控制地图图层"
        >
          <Icon name="layers" size={16} />
          <span>图层</span>
        </button>
        <button
          class={['dock-btn', { active: appState.showLegendDialog }]}
          onclick={() => (appState.showLegendDialog = true)}
          title="查看原图图例与注意事项"
        >
          <Icon name="info" size={16} />
          <span>图例</span>
        </button>
        <button
          class="dock-icon-btn"
          onclick={() => appState.toggleDarkMode()}
          title={appState.darkMode ? '切换浅色模式' : '切换暗黑模式'}
        >
          <Icon name={appState.darkMode ? 'light_mode' : 'dark_mode'} size={18} />
        </button>
        <button class="dock-icon-btn" onclick={onResetView} title="重置全图视角">
          <Icon name="my_location" size={18} />
        </button>
      </div>
    </div>
  </div>
</header>

<!-- Mobile Top-Layer Authentic Material Design 3 Navigation Bar -->
<nav class="mobile-tabbar" aria-label="移动端主导航">
  <button
    class={['m-tab', { active: appState.activeMobileTab === 'map' }]}
    onclick={() => handleMobileTab('map')}
  >
    <span class="m-tab-pill"><Icon name="map" size={22} /></span>
    <span class="m-tab-label">时间图</span>
  </button>
  <button
    class={['m-tab', { active: appState.activeMobileTab === 'route' }]}
    onclick={() => handleMobileTab('route')}
  >
    <span class="m-tab-pill"><Icon name="directions" size={22} /></span>
    <span class="m-tab-label">路线</span>
  </button>
  <button
    class={['m-tab', { active: appState.activeMobileTab === 'lines' }]}
    onclick={() => handleMobileTab('lines')}
  >
    <span class="m-tab-pill"><Icon name="lines" size={22} /></span>
    <span class="m-tab-label">线路</span>
  </button>
  <button
    class={['m-tab', { active: appState.activeMobileTab === 'timetable' }]}
    onclick={() => handleMobileTab('timetable')}
  >
    <span class="m-tab-pill"><Icon name="schedule" size={22} /></span>
    <span class="m-tab-label">时刻表</span>
  </button>
  <button
    class={['m-tab', { active: appState.activeMobileTab === 'legend' }]}
    onclick={() => handleMobileTab('legend')}
  >
    <span class="m-tab-pill"><Icon name="info" size={22} /></span>
    <span class="m-tab-label">图例</span>
  </button>
</nav>

<style>
  /* === Authentic .ai Figure 1 Bottom Dock Wrapper === */
  .desktop-dock-wrap {
    position: fixed;
    left: 14px;
    right: 14px;
    bottom: 12px;
    z-index: 40;
    height: 68px;
  }

  .seam-emblem {
    position: absolute;
    left: 112px;
    top: -16px;
    z-index: 44;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    filter: drop-shadow(0 4px 10px rgba(6, 15, 42, 0.35));
    transition: transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .seam-emblem:hover {
    transform: scale(1.1) rotate(8deg);
  }

  .desktop-dock {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: stretch;
    border-radius: 20px;
    overflow: hidden;
    box-shadow:
      0 12px 34px rgba(6, 13, 38, 0.36),
      0 1px 0 rgba(255, 255, 255, 0.16) inset;
    border: 1px solid rgba(173, 198, 255, 0.24);
  }

  /* Authentic Left Light Blue-Grey Beijing Lattice extracted directly from BJMINI.ai MC0 */
  .brand-lattice-left {
    width: 134px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px 16px 4px 12px;
    border: 0;
    border-right: 2px solid rgba(255, 255, 255, 0.72);
    cursor: pointer;
    background-color: #d6e6f6;
    background-image: var(--bg-lattice-light);
    background-size: 86px 85px;
    background-repeat: repeat;
    background-position: left center;
    transition: filter 180ms var(--m3-easing-standard);
  }

  .brand-lattice-left:hover {
    filter: brightness(1.04);
  }

  .beijing-svg {
    height: 46px;
    width: auto;
    display: block;
    filter: drop-shadow(0 1px 2px rgba(10, 25, 68, 0.16));
  }

  /* Authentic Right Deep-Indigo Beijing Lattice extracted directly from BJMINI.ai MC0 */
  .dock-indigo-body {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 12px 0 24px;
    color: var(--on-surface-bar);
    background-color: #0b173b;
    background-image: var(--bg-lattice-dark);
    background-size: 86px 87px;
    background-repeat: repeat;
    background-position: left center;
  }

  .title-block {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    flex-shrink: 0;
  }

  .brand-title {
    font-family: var(--font-display);
    font-size: 17px;
    font-weight: 700;
    letter-spacing: 0.6px;
    color: #ebf3f8;
    line-height: 1.1;
    white-space: nowrap;
  }

  .brand-warm {
    color: #faebd9;
  }

  .brand-sub {
    font-size: 10px;
    color: #e7f1f9;
    line-height: 1;
    white-space: nowrap;
  }

  .dock-center {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
    justify-content: center;
  }

  .m3-segmented {
    display: inline-flex;
    background: rgba(255, 255, 255, 0.09);
    border: 1px solid rgba(196, 214, 255, 0.22);
    border-radius: 999px;
    padding: 3px;
    gap: 2px;
    flex-shrink: 0;
  }

  .seg-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 34px;
    padding: 0 13px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: rgba(230, 238, 255, 0.86);
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: all 220ms var(--m3-easing-standard);
  }

  .seg-btn:hover {
    background: rgba(255, 255, 255, 0.11);
  }

  .seg-btn.active {
    background: #d8e5ff;
    color: #0b173b;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
  }

  .clock-deck {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 10px;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.09);
    border: 1px solid rgba(196, 214, 255, 0.18);
    animation: m3Expand 240ms var(--m3-easing-emphasized-decel);
    min-width: 0;
  }

  @keyframes m3Expand {
    from {
      opacity: 0;
      transform: scale(0.94) translateY(4px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }

  .slider-group {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: clamp(148px, 16vw, 240px);
    flex-shrink: 1;
    min-width: 120px;
  }

  .slider-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    line-height: 1.05;
    white-space: nowrap;
  }

  .clock-picker {
    display: inline-flex;
    align-items: center;
    cursor: pointer;
  }

  .clock-readout-input {
    border: 0;
    background: transparent;
    color: #ffffff;
    font-family: var(--font-num);
    font-size: 13.5px;
    font-weight: 700;
    letter-spacing: 0.4px;
    padding: 0 2px;
    margin: 0;
    border-radius: 5px;
    border-bottom: 1px dashed rgba(216, 229, 255, 0.45);
    outline: none;
    color-scheme: dark;
    cursor: pointer;
    transition: background 150ms, border-color 150ms;
  }

  .clock-readout-input:hover,
  .clock-readout-input:focus {
    background: rgba(255, 255, 255, 0.14);
    border-bottom-color: #8cb4ff;
  }

  .clock-readout-input::-webkit-calendar-picker-indicator {
    display: none;
  }

  .slider-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .nudge-icon-btn,
  .nudge-btn {
    border: 0;
    background: rgba(255, 255, 255, 0.12);
    color: #e6eeff;
    cursor: pointer;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background 150ms, transform 120ms;
  }

  .nudge-icon-btn {
    width: 18px;
    height: 18px;
    padding: 0;
    border-radius: 999px;
    font-size: 13px;
    font-weight: 700;
    line-height: 1;
  }

  .nudge-btn {
    height: 24px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
  }

  .nudge-icon-btn:hover,
  .nudge-btn:hover {
    background: rgba(255, 255, 255, 0.24);
  }

  .nudge-icon-btn:active,
  .nudge-btn:active {
    transform: scale(0.92);
  }

  .train-count {
    font-size: 10.5px;
    color: #a6c8ff;
    white-space: nowrap;
  }

  .time-slider {
    flex: 1;
    min-width: 0;
    width: 100%;
    height: 20px;
    accent-color: #8cb4ff;
    cursor: pointer;
    margin: 0;
    touch-action: pan-x;
  }

  .cal-toggle,
  .speed-group {
    display: inline-flex;
    background: rgba(0, 0, 0, 0.28);
    border-radius: 999px;
    padding: 2px;
    gap: 2px;
  }

  .cal-btn,
  .spd-btn {
    border: 0;
    background: transparent;
    color: rgba(226, 236, 255, 0.8);
    font-size: 11px;
    font-weight: 600;
    padding: 4px 7px;
    border-radius: 999px;
    white-space: nowrap;
    cursor: pointer;
    transition: all 180ms var(--m3-easing-standard);
  }

  .cal-btn.active,
  .spd-btn.active {
    background: #5b87ff;
    color: #ffffff;
  }

  .now-btn {
    height: 28px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid rgba(196, 214, 255, 0.25);
    background: rgba(255, 255, 255, 0.1);
    color: #eef3ff;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }

  .dock-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .dock-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 36px;
    padding: 0 11px;
    border-radius: 999px;
    border: 1px solid rgba(196, 214, 255, 0.18);
    background: rgba(255, 255, 255, 0.08);
    color: #eef3ff;
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: all 180ms var(--m3-easing-standard);
  }

  .dock-btn:hover,
  .dock-icon-btn:hover {
    background: rgba(255, 255, 255, 0.18);
  }

  .dock-btn.active {
    background: #d8e5ff;
    color: #0b173b;
    border-color: transparent;
  }

  .dock-icon-btn {
    width: 36px;
    height: 36px;
    padding: 0;
    border-radius: 999px;
    border: 1px solid rgba(196, 214, 255, 0.18);
    background: rgba(255, 255, 255, 0.08);
    color: #eef3ff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 180ms var(--m3-easing-standard);
  }

  .play-btn {
    width: 32px;
    height: 32px;
    background: #d8e5ff;
    color: #0b173b;
    border: 0;
  }

  .mobile-tabbar,
  .mobile-clock-strip {
    display: none;
  }

  @media (max-width: 1580px) {
    .desktop-dock.live-open .title-block {
      display: none;
    }
  }

  @media (max-width: 1440px) {
    .desktop-dock.live-open .dock-btn {
      width: 34px;
      height: 34px;
      padding: 0;
      justify-content: center;
    }

    .desktop-dock.live-open .dock-btn span {
      display: none;
    }

    .desktop-dock.live-open .dock-icon-btn {
      width: 34px;
      height: 34px;
    }
  }

  @media (max-width: 1120px) {
    .title-block {
      display: none;
    }

    .speed-group {
      display: none;
    }
  }

  @media (max-width: 767px) {
    .desktop-dock-wrap {
      display: none;
    }

    .mobile-clock-strip {
      position: fixed;
      left: 8px;
      right: 8px;
      bottom: calc(74px + env(safe-area-inset-bottom, 0px));
      z-index: 42;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 10px;
      border-radius: 18px;
      background: rgba(11, 23, 59, 0.94);
      -webkit-backdrop-filter: blur(18px);
      backdrop-filter: blur(18px);
      border: 1px solid rgba(173, 198, 255, 0.24);
      color: #fff;
      box-shadow: 0 10px 28px rgba(5, 10, 30, 0.34);
      animation: m3Expand 260ms var(--m3-easing-emphasized-decel);
    }

    .m-clock-top {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      flex-wrap: nowrap;
    }

    .m-play-fab {
      width: 32px;
      height: 32px;
      flex-shrink: 0;
      border-radius: 999px;
      border: 0;
      background: #d8e5ff;
      color: #0b173b;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }

    .mobile-clock-strip .clock-picker {
      flex-shrink: 0;
    }

    .mobile-clock-strip .clock-readout-input {
      font-size: 12.5px;
      max-width: 90px;
    }

    .m-chip {
      flex-shrink: 0;
      border: 1px solid rgba(196, 214, 255, 0.24);
      background: rgba(255, 255, 255, 0.12);
      color: #fff;
      border-radius: 999px;
      padding: 4px 8px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
    }

    .train-pill {
      margin-left: auto;
      min-width: 0;
      font-size: 10.5px;
      color: #a6c8ff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Genuine M3 Expressive Navigation Bar */
    .mobile-tabbar {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 45;
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      padding: 6px 6px calc(6px + env(safe-area-inset-bottom, 0px));
      background-color: #0b173b;
      background-image: var(--bg-lattice-dark);
      background-size: 86px 87px;
      background-repeat: repeat;
      background-position: center;
      border-top: 1px solid rgba(173, 198, 255, 0.2);
      box-shadow: 0 -8px 28px rgba(5, 10, 28, 0.3);
    }

    .m-tab {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      width: 100%;
      min-width: 0;
      min-height: 52px;
      padding: 0 2px;
      border: 0;
      background: transparent;
      color: rgba(210, 224, 255, 0.72);
      cursor: pointer;
      -webkit-tap-highlight-color: transparent;
    }

    .m-tab-pill {
      width: min(56px, calc(100% - 8px));
      max-width: 100%;
      height: 30px;
      border-radius: 999px;
      display: grid;
      place-items: center;
      transition:
        background 240ms var(--m3-easing-standard),
        transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1);
    }

    .m-tab:active .m-tab-pill {
      transform: scale(0.92);
    }

    .m-tab.active {
      color: #ffffff;
    }

    .m-tab.active .m-tab-pill {
      background: #d8e5ff;
      color: #0b173b;
    }

    .m-tab-label {
      font-size: 11px;
      font-weight: 600;
      line-height: 1.15;
      letter-spacing: 0.1px;
      white-space: nowrap;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }

  @media (max-width: 390px) {
    .mobile-clock-strip {
      bottom: calc(70px + env(safe-area-inset-bottom, 0px));
      padding: 8px;
    }

    .mobile-clock-strip .clock-readout-input {
      font-size: 12px;
      max-width: 82px;
    }

    .m-chip {
      padding: 4px 6px;
      font-size: 10.5px;
    }

    .nudge-btn {
      padding: 0 6px;
      font-size: 10.5px;
    }

    .mobile-tabbar {
      padding: 6px 4px calc(6px + env(safe-area-inset-bottom, 0px));
    }

    .m-tab {
      min-height: 48px;
      gap: 2px;
      padding: 0 1px;
    }

    .m-tab-pill {
      width: min(48px, calc(100% - 6px));
      height: 28px;
    }

    .m-tab-pill :global(svg) {
      width: 20px;
      height: 20px;
    }

    .m-tab-label {
      font-size: 10.5px;
    }
  }
</style>
