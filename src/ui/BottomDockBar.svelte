<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { MobileTab, SpeedOption } from '../core/types';
  import { formatClockHMS } from './formatters';

  interface Props {
    activeTrainCount: number;
    onResetView: () => void;
    onOpenRoute: () => void;
    onOpenTimetable: () => void;
  }

  let { activeTrainCount, onResetView, onOpenRoute, onOpenTimetable }: Props = $props();

  const speeds: SpeedOption[] = [1, 5, 10, 20, 60, 120];

  function handleClockInput(e: Event) {
    const val = Number((e.currentTarget as HTMLInputElement).value);
    appState.setClockSec(val);
  }

  function handleMobileTab(tab: MobileTab) {
    appState.activeMobileTab = tab;
    if (tab === 'route') {
      appState.showRoutePanel = true;
      appState.showTimetableModal = false;
      appState.showLegendDialog = false;
      appState.showLayerDrawer = false;
    } else if (tab === 'timetable') {
      onOpenTimetable();
    } else if (tab === 'legend') {
      appState.showLegendDialog = true;
      appState.showRoutePanel = false;
      appState.showTimetableModal = false;
      appState.showLayerDrawer = false;
    } else {
      appState.showRoutePanel = false;
      appState.showTimetableModal = false;
      appState.showLegendDialog = false;
    }
  }
</script>

<!-- Mobile floating mini-clock strip when Live Trains mode is active -->
{#if appState.showLiveTrains}
  <div class="mobile-clock-strip" role="region" aria-label="实时车辆时钟控制">
    <div class="m-clock-top">
      <button
        class="icon-pill"
        onclick={() => (appState.isPlaying = !appState.isPlaying)}
        aria-label={appState.isPlaying ? '暂停' : '播放'}
      >
        {appState.isPlaying ? '⏸' : '▶'}
      </button>
      <span class="clock-readout tabular-nums">{formatClockHMS(appState.clockSec)}</span>
      <button
        class="chip-mini"
        onclick={() => (appState.calendar = appState.calendar === 'weekday' ? 'weekend' : 'weekday')}
      >
        {appState.calendar === 'weekday' ? '平日' : '双休日'}
      </button>
      <button
        class="chip-mini tabular-nums"
        onclick={() => {
          const idx = speeds.indexOf(appState.speed);
          appState.speed = speeds[(idx + 1) % speeds.length];
        }}
      >
        {appState.speed}×
      </button>
      <span class="train-pill tabular-nums">{activeTrainCount} 车</span>
    </div>
    <input
      class="time-slider"
      type="range"
      min="0"
      max="86399"
      step="15"
      value={Math.floor(appState.clockSec)}
      oninput={handleClockInput}
      aria-label="调整时间 00:00 至 24:00"
    />
  </div>
{/if}

<!-- Desktop Top-Layer Bottom Dock Bar (replaces Figure 1 PDF banner cleanly as native UI) -->
<header class="desktop-dock" aria-label="主控制底栏">
  <!-- Brand block preserving Figure 1 light lattice + "北京" + BIRT monogram + deep indigo heritage -->
  <button
    class="brand-strip"
    onclick={() => (appState.showLegendDialog = true)}
    title="查看图例示意、注意事项与版本信息"
  >
    <span class="beijing-emblem">
      <span class="beijing-calligraphy">北京</span>
    </span>
    <span class="brand-meta">
      <span class="brand-title">北京轨道交通时间图</span>
      <span class="brand-sub tabular-nums">Time Map of BIRT · v2.1.2612.1</span>
    </span>
  </button>

  <!-- Center: Mutually Exclusive Mode Switcher (区间用时 ⊕ 实时车辆) + Expandable Live Clock -->
  <div class="dock-center">
    <div class="m3-segmented" role="group" aria-label="互斥图层模式">
      <button
        class="seg-btn"
        class:active={appState.showIntervalTimes}
        onclick={() => appState.toggleIntervalTimes()}
        title="开启/关闭区间用时六边形标牌（与实时车辆互斥）"
      >
        <span class="seg-dot hex"></span>
        区间用时
      </button>
      <button
        class="seg-btn"
        class:active={appState.showLiveTrains}
        onclick={() => appState.toggleLiveTrains()}
        title="开启/关闭时刻表实时车辆层（与区间用时互斥）"
      >
        <span class="seg-dot train"></span>
        实时车辆
      </button>
    </div>

    {#if appState.showLiveTrains}
      <div class="clock-deck">
        <button
          class="dock-btn play-btn"
          onclick={() => (appState.isPlaying = !appState.isPlaying)}
          title={appState.isPlaying ? '暂停时间流逝' : '继续时间流逝'}
        >
          {appState.isPlaying ? '⏸' : '▶'}
        </button>

        <div class="slider-group">
          <div class="slider-meta">
            <span class="clock-readout tabular-nums">{formatClockHMS(appState.clockSec)}</span>
            <span class="train-count tabular-nums">
              {appState.timetableLoading ? '加载时刻表…' : `${activeTrainCount} 辆运行中`}
            </span>
          </div>
          <input
            class="time-slider"
            type="range"
            min="0"
            max="86399"
            step="15"
            value={Math.floor(appState.clockSec)}
            oninput={handleClockInput}
            aria-label="时间轴 00:00 到 24:00"
          />
        </div>

        <div class="cal-toggle" role="group" aria-label="时刻表日期类型">
          <button
            class="cal-btn"
            class:active={appState.calendar === 'weekday'}
            onclick={() => (appState.calendar = 'weekday')}
          >平日</button>
          <button
            class="cal-btn"
            class:active={appState.calendar === 'weekend'}
            onclick={() => (appState.calendar = 'weekend')}
          >双休</button>
        </div>

        <div class="speed-group" role="group" aria-label="时间流逝倍速">
          {#each speeds as sp}
            <button
              class="spd-btn tabular-nums"
              class:active={appState.speed === sp}
              onclick={() => (appState.speed = sp)}
            >{sp}×</button>
          {/each}
        </div>

        <button class="dock-btn now-btn" onclick={() => appState.syncClockToNow()} title="同步当前北京时间">
          此刻
        </button>
      </div>
    {/if}
  </div>

  <!-- Right Action Buttons -->
  <div class="dock-actions">
    <button class="dock-btn" onclick={onOpenRoute} class:active={appState.showRoutePanel}>
      路线
    </button>
    <button class="dock-btn" onclick={onOpenTimetable} class:active={appState.showTimetableModal}>
      时刻表
    </button>
    <button
      class="dock-btn"
      onclick={() => (appState.showLayerDrawer = !appState.showLayerDrawer)}
      class:active={appState.showLayerDrawer}
    >
      图层
    </button>
    <button
      class="dock-btn"
      onclick={() => (appState.showLegendDialog = true)}
      class:active={appState.showLegendDialog}
    >
      图例
    </button>
    <button
      class="dock-btn icon-only"
      onclick={() => appState.toggleDarkMode()}
      title={appState.darkMode ? '切换浅色模式' : '切换暗黑模式'}
    >
      {appState.darkMode ? '☀' : '☾'}
    </button>
    <button class="dock-btn icon-only" onclick={onResetView} title="重置全图视角">
      ⌖
    </button>
  </div>
</header>

<!-- Mobile Top-Layer Material Design 3 Navigation Bar (TabBar) -->
<nav class="mobile-tabbar" aria-label="移动端主导航">
  <button
    class="m-tab"
    class:active={appState.activeMobileTab === 'map'}
    onclick={() => handleMobileTab('map')}
  >
    <span class="m-tab-pill">🗺</span>
    <span class="m-tab-label">时间图</span>
  </button>
  <button
    class="m-tab"
    class:active={appState.activeMobileTab === 'route'}
    onclick={() => handleMobileTab('route')}
  >
    <span class="m-tab-pill">🧭</span>
    <span class="m-tab-label">路线</span>
  </button>
  <button
    class="m-tab"
    class:active={appState.activeMobileTab === 'timetable'}
    onclick={() => handleMobileTab('timetable')}
  >
    <span class="m-tab-pill">🕒</span>
    <span class="m-tab-label">时刻表</span>
  </button>
  <button
    class="m-tab"
    class:active={appState.activeMobileTab === 'legend'}
    onclick={() => handleMobileTab('legend')}
  >
    <span class="m-tab-pill">ℹ</span>
    <span class="m-tab-label">图例</span>
  </button>
</nav>

<style>
  /* === Desktop Bottom Dock Bar (Figure 1 Deep Indigo + Lattice Heritage) === */
  .desktop-dock {
    position: fixed;
    left: 12px;
    right: 12px;
    bottom: 12px;
    z-index: 40;
    height: 64px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 12px 0 0;
    border-radius: 18px;
    background:
      radial-gradient(circle at 24px 24px, rgba(255, 255, 255, 0.045) 2px, transparent 2.5px) 0 0 / 24px 24px,
      linear-gradient(135deg, #0b173b 0%, #10204d 55%, #0a1433 100%);
    color: var(--on-surface-bar);
    box-shadow:
      0 10px 30px rgba(6, 12, 34, 0.34),
      0 1px 0 rgba(255, 255, 255, 0.12) inset;
    border: 1px solid rgba(164, 189, 255, 0.22);
    overflow: hidden;
    transition: background 260ms var(--m3-easing-standard);
  }

  .brand-strip {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 100%;
    padding: 0 14px 0 0;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    flex-shrink: 0;
    text-align: left;
  }

  .beijing-emblem {
    height: 100%;
    padding: 0 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    background:
      repeating-linear-gradient(45deg, rgba(16, 42, 102, 0.09) 0 4px, transparent 4px 12px),
      repeating-linear-gradient(-45deg, rgba(16, 42, 102, 0.09) 0 4px, transparent 4px 12px),
      linear-gradient(180deg, #e7effb 0%, #d4e2f6 100%);
    border-right: 2px solid rgba(255, 255, 255, 0.4);
  }

  .beijing-calligraphy {
    font-family: var(--font-display);
    font-size: 24px;
    font-weight: 700;
    letter-spacing: 2px;
    color: #162b66;
    line-height: 1;
  }

  .brand-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .brand-title {
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.5px;
    color: #ffffff;
    line-height: 1.1;
  }

  .brand-sub {
    font-size: 10.5px;
    color: rgba(214, 226, 255, 0.72);
    line-height: 1;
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
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 999px;
    padding: 3px;
    gap: 2px;
    flex-shrink: 0;
  }

  .seg-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 13px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: rgba(230, 238, 255, 0.82);
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: all 220ms var(--m3-easing-standard);
  }

  .seg-btn:hover {
    background: rgba(255, 255, 255, 0.1);
  }

  .seg-btn.active {
    background: #dbe6ff;
    color: #0b173b;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  }

  .seg-dot {
    width: 8px;
    height: 8px;
    display: inline-block;
  }

  .seg-dot.hex {
    background: currentColor;
    clip-path: polygon(50% 0%, 95% 25%, 95% 75%, 50% 100%, 5% 75%, 5% 25%);
  }

  .seg-dot.train {
    width: 12px;
    height: 7px;
    border-radius: 999px;
    background: currentColor;
  }

  .clock-deck {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 10px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.14);
    animation: m3Expand 240ms var(--m3-easing-emphasized-decel);
    min-width: 0;
  }

  @keyframes m3Expand {
    from {
      opacity: 0;
      transform: scale(0.95) translateY(4px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }

  .slider-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: clamp(138px, 14vw, 210px);
    flex-shrink: 0;
  }

  .slider-meta {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    font-size: 11px;
    line-height: 1.1;
    white-space: nowrap;
  }

  .clock-readout {
    font-size: 13.5px;
    font-weight: 700;
    color: #ffffff;
    letter-spacing: 0.4px;
    white-space: nowrap;
  }

  .train-count {
    font-size: 10.5px;
    color: #9dc1ff;
    white-space: nowrap;
  }

  .time-slider {
    width: 100%;
    height: 4px;
    accent-color: #7ea8ff;
    cursor: pointer;
    margin: 0;
  }

  .cal-toggle,
  .speed-group {
    display: inline-flex;
    background: rgba(0, 0, 0, 0.25);
    border-radius: 8px;
    padding: 2px;
    gap: 2px;
  }

  .cal-btn,
  .spd-btn {
    border: 0;
    background: transparent;
    color: rgba(226, 236, 255, 0.78);
    font-size: 11px;
    font-weight: 600;
    padding: 4px 6px;
    border-radius: 6px;
    white-space: nowrap;
    cursor: pointer;
    transition: all 180ms var(--m3-easing-standard);
  }

  .cal-btn.active,
  .spd-btn.active {
    background: #4e7dff;
    color: #ffffff;
  }

  .dock-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .dock-btn {
    height: 36px;
    padding: 0 10px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.08);
    color: #eef3ff;
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: all 180ms var(--m3-easing-standard);
  }

  .dock-btn:hover {
    background: rgba(255, 255, 255, 0.16);
  }

  .dock-btn.active {
    background: #dbe6ff;
    color: #0b173b;
    border-color: transparent;
  }

  .dock-btn.icon-only,
  .play-btn {
    width: 36px;
    padding: 0;
    font-size: 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .now-btn {
    height: 28px;
    padding: 0 8px;
    font-size: 11px;
  }

  /* === Mobile M3 Navigation Bar & Mini Clock === */
  .mobile-tabbar,
  .mobile-clock-strip {
    display: none;
  }

  @media (max-width: 1380px) {
    .brand-meta {
      display: none;
    }
  }

  @media (max-width: 1120px) {
    .speed-group {
      display: none;
    }
  }

  @media (max-width: 767px) {
    .desktop-dock {
      display: none;
    }

    .mobile-clock-strip {
      position: fixed;
      left: 10px;
      right: 10px;
      bottom: calc(70px + env(safe-area-inset-bottom, 0px));
      z-index: 42;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 12px;
      border-radius: 16px;
      background: rgba(11, 23, 59, 0.94);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(164, 189, 255, 0.25);
      color: #fff;
      box-shadow: 0 8px 20px rgba(6, 12, 34, 0.3);
    }

    .m-clock-top {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .icon-pill,
    .chip-mini {
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(255, 255, 255, 0.12);
      color: #fff;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }

    .train-pill {
      margin-left: auto;
      font-size: 11px;
      color: #9dc1ff;
    }

    .mobile-tabbar {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 45;
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      padding: 6px 8px calc(6px + env(safe-area-inset-bottom, 0px));
      background: linear-gradient(180deg, #0c1940 0%, #091230 100%);
      border-top: 1px solid rgba(164, 189, 255, 0.22);
      box-shadow: 0 -6px 24px rgba(5, 10, 28, 0.28);
    }

    .m-tab {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      min-height: 48px;
      border: 0;
      background: transparent;
      color: rgba(214, 226, 255, 0.72);
      cursor: pointer;
    }

    .m-tab-pill {
      width: 52px;
      height: 28px;
      border-radius: 999px;
      display: grid;
      place-items: center;
      font-size: 16px;
      transition: background 220ms var(--m3-easing-standard);
    }

    .m-tab.active {
      color: #ffffff;
    }

    .m-tab.active .m-tab-pill {
      background: rgba(126, 168, 255, 0.28);
    }

    .m-tab-label {
      font-size: 11px;
      font-weight: 600;
    }
  }
</style>
