<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { FontScalePreset } from '../core/types';

  const fontOpts: Array<{ id: FontScalePreset; label: string }> = [
    { id: 'standard', label: '标准' },
    { id: 'medium', label: '适中' },
    { id: 'large', label: '大字' },
  ];
</script>

{#if appState.showLayerDrawer}
  <aside class="layer-drawer" aria-label="图层与显示设置">
    <div class="drawer-head">
      <h3>图层与显示</h3>
      <button class="close-btn" onclick={() => (appState.showLayerDrawer = false)}>✕</button>
    </div>

    <div class="section-label">互斥数据层（二选一或全关）</div>
    <div class="mutex-grid">
      <button
        class="mutex-card"
        class:active={appState.showIntervalTimes}
        onclick={() => appState.toggleIntervalTimes()}
      >
        <strong>区间用时层</strong>
        <span>显示每站间六边形耗时</span>
      </button>
      <button
        class="mutex-card"
        class:active={appState.showLiveTrains}
        onclick={() => appState.toggleLiveTrains()}
      >
        <strong>实时车辆层</strong>
        <span>时刻表驱动全程/区间车</span>
      </button>
    </div>

    <div class="section-label">独立地图图层</div>
    <div class="toggle-list">
      <label class="toggle-row">
        <span>市郊铁路（S1 / S2 / S5 / S6）</span>
        <input type="checkbox" bind:checked={appState.showSuburbanRail} />
      </label>
      <label class="toggle-row">
        <span>站名标签（语义缩放）</span>
        <input type="checkbox" bind:checked={appState.showStationLabels} />
      </label>
      <label class="toggle-row">
        <span>出站虚拟换乘虚线</span>
        <input type="checkbox" bind:checked={appState.showVirtualTransfers} />
      </label>
      <label class="toggle-row">
        <span>背景田字格</span>
        <input type="checkbox" bind:checked={appState.showGrid} />
      </label>
    </div>

    <div class="section-label">字号档位</div>
    <div class="seg-row">
      {#each fontOpts as opt}
        <button
          class="seg-chip"
          class:active={appState.fontScale === opt.id}
          onclick={() => (appState.fontScale = opt.id)}
        >
          {opt.label}
        </button>
      {/each}
    </div>

    <div class="section-label">外观主题（原稿配色 + 暗黑模式）</div>
    <div class="seg-row">
      <button
        class="seg-chip"
        class:active={!appState.darkMode}
        onclick={() => appState.setDarkMode(false)}
      >☀ 亮色模式</button>
      <button
        class="seg-chip"
        class:active={appState.darkMode}
        onclick={() => appState.setDarkMode(true)}
      >☾ 暗黑模式</button>
    </div>
  </aside>
{/if}

<style>
  .layer-drawer {
    position: fixed;
    right: 14px;
    bottom: 88px;
    z-index: 44;
    width: 304px;
    max-width: calc(100vw - 24px);
    padding: 16px;
    border-radius: 22px;
    background: var(--m3-surface, rgba(255, 255, 255, 0.96));
    color: var(--m3-on-surface, #111827);
    box-shadow: 0 16px 40px rgba(8, 16, 40, 0.22);
    border: 1px solid var(--m3-outline, rgba(15, 23, 42, 0.1));
    backdrop-filter: blur(16px);
    animation: popUp 220ms var(--m3-easing-emphasized-decel);
  }

  :global(:root[data-theme='dark']) .layer-drawer {
    --m3-surface: rgba(20, 27, 45, 0.96);
    --m3-on-surface: #e6ecff;
    --m3-outline: rgba(164, 189, 255, 0.18);
  }

  @keyframes popUp {
    from {
      opacity: 0;
      transform: translateY(10px) scale(0.96);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  h3 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
  }

  .close-btn {
    width: 30px;
    height: 30px;
    border-radius: 999px;
    border: 0;
    background: rgba(128, 140, 170, 0.16);
    color: inherit;
    cursor: pointer;
  }

  .section-label {
    font-size: 11px;
    font-weight: 700;
    opacity: 0.65;
    margin: 12px 0 6px;
    letter-spacing: 0.4px;
  }

  .mutex-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .mutex-card {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 10px;
    border-radius: 14px;
    border: 1.5px solid rgba(100, 116, 155, 0.24);
    background: rgba(100, 116, 155, 0.08);
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .mutex-card strong {
    font-size: 12.5px;
  }

  .mutex-card span {
    font-size: 10.5px;
    opacity: 0.72;
  }

  .mutex-card.active {
    border-color: #2f60e8;
    background: rgba(47, 96, 232, 0.14);
  }

  .toggle-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
    padding: 4px 2px;
    cursor: pointer;
  }

  .toggle-row input {
    width: 17px;
    height: 17px;
    accent-color: #2f60e8;
  }

  .seg-row {
    display: flex;
    gap: 6px;
  }

  .seg-chip {
    flex: 1;
    height: 34px;
    border-radius: 10px;
    border: 1px solid rgba(100, 116, 155, 0.24);
    background: rgba(100, 116, 155, 0.08);
    color: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: all 180ms var(--m3-easing-standard);
  }

  .seg-chip.active {
    background: #1d4ed8;
    color: #fff;
    border-color: transparent;
  }

  @media (max-width: 767px) {
    .layer-drawer {
      left: 12px;
      right: 12px;
      width: auto;
      bottom: calc(74px + env(safe-area-inset-bottom, 0px));
    }
  }
</style>
