<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import type { FontScalePreset } from '../core/types';
  import Icon from './Icon.svelte';
  import { buildM3StyleVars } from './theme/m3Dynamic';

  const fontOpts: Array<{ id: FontScalePreset; label: string }> = [
    { id: 'standard', label: '标准' },
    { id: 'medium', label: '适中' },
    { id: 'large', label: '大字' },
  ];

  const m3Style = $derived(buildM3StyleVars('#0B173B', appState.darkMode));
</script>

{#if appState.showLayerDrawer}
  <aside class="layer-drawer" style={m3Style} aria-label="图层与显示设置">
    <div class="drawer-head">
      <div class="head-title">
        <Icon name="layers" size={19} />
        <h3>图层与显示</h3>
      </div>
      <button class="close-btn" onclick={() => (appState.showLayerDrawer = false)} aria-label="关闭">
        <Icon name="close" size={18} />
      </button>
    </div>

    <div class="section-label">互斥数据层（二选一或全关）</div>
    <div class="mutex-grid">
      <button
        class={['mutex-card', { active: appState.showIntervalTimes }]}
        onclick={() => appState.toggleIntervalTimes()}
      >
        <Icon name="timer" size={20} />
        <strong>区间用时层</strong>
        <span>原稿四叶区间耗时</span>
      </button>
      <button
        class={['mutex-card', { active: appState.showLiveTrains }]}
        onclick={() => appState.toggleLiveTrains()}
      >
        <Icon name="train" size={20} />
        <strong>实时车辆层</strong>
        <span>时刻表驱动全程/区间车</span>
      </button>
    </div>

    <div class="section-label">画布辅助图层</div>
    <div class="toggle-list">
      <label class="toggle-row">
        <span>随图移动背景田字格</span>
        <input class="m3-switch" type="checkbox" bind:checked={appState.showGrid} />
      </label>
      <label class="toggle-row">
        <span>实时车辆包含市郊铁路</span>
        <input class="m3-switch" type="checkbox" bind:checked={appState.showSuburbanRail} />
      </label>
    </div>

    <div class="section-label">路线标牌字号</div>
    <div class="seg-row">
      {#each fontOpts as opt}
        <button
          class={['seg-chip', { active: appState.fontScale === opt.id }]}
          onclick={() => (appState.fontScale = opt.id)}
        >
          {opt.label}
        </button>
      {/each}
    </div>

    <div class="section-label">主题外观（原稿配色 + 暗黑模式）</div>
    <div class="seg-row">
      <button
        class={['seg-chip', { active: !appState.darkMode }]}
        onclick={() => appState.setDarkMode(false)}
      >
        <Icon name="light_mode" size={15} />
        <span>亮色模式</span>
      </button>
      <button
        class={['seg-chip', { active: appState.darkMode }]}
        onclick={() => appState.setDarkMode(true)}
      >
        <Icon name="dark_mode" size={15} />
        <span>暗黑模式</span>
      </button>
    </div>
  </aside>
{/if}

<style>
  .layer-drawer {
    position: fixed;
    right: 16px;
    bottom: 92px;
    z-index: 44;
    width: 316px;
    max-width: calc(100vw - 24px);
    padding: 18px;
    border-radius: 28px;
    background: var(--md-surface-container);
    color: var(--md-on-surface);
    box-shadow: 0 18px 44px rgba(6, 12, 34, 0.26);
    border: 1px solid var(--md-outline-variant);
    animation: m3PopUp 260ms var(--m3-easing-emphasized-decel);
  }

  @keyframes m3PopUp {
    from {
      opacity: 0;
      transform: translateY(14px) scale(0.95);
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

  .head-title {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--md-primary);
  }

  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--md-on-surface);
  }

  .close-btn {
    width: 34px;
    height: 34px;
    border-radius: 999px;
    border: 0;
    background: var(--md-surface-highest);
    color: var(--md-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .section-label {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--md-on-surface-variant);
    margin: 14px 0 8px;
    letter-spacing: 0.3px;
  }

  .mutex-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .mutex-card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    padding: 12px;
    border-radius: 18px;
    border: 1.5px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface);
    text-align: left;
    cursor: pointer;
    transition: all 220ms var(--m3-easing-standard);
  }

  .mutex-card strong {
    font-size: 13px;
  }

  .mutex-card span {
    font-size: 11px;
    color: var(--md-on-surface-variant);
  }

  .mutex-card.active {
    border-color: var(--md-primary);
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
  }

  .mutex-card.active span {
    color: var(--md-on-primary-container);
    opacity: 0.85;
  }

  .toggle-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 4px 12px;
    border-radius: 18px;
    background: var(--md-surface-low);
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
    padding: 8px 0;
    cursor: pointer;
  }

  .m3-switch {
    appearance: none;
    width: 44px;
    height: 24px;
    border-radius: 999px;
    background: var(--md-surface-highest);
    border: 1.5px solid var(--md-outline);
    position: relative;
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .m3-switch::after {
    content: '';
    position: absolute;
    left: 3px;
    top: 3px;
    width: 15px;
    height: 15px;
    border-radius: 999px;
    background: var(--md-outline);
    transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1), background 200ms;
  }

  .m3-switch:checked {
    background: var(--md-primary);
    border-color: var(--md-primary);
  }

  .m3-switch:checked::after {
    transform: translateX(20px);
    background: var(--md-on-primary);
  }

  .seg-row {
    display: flex;
    gap: 6px;
  }

  .seg-chip {
    flex: 1;
    height: 38px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border-radius: 999px;
    border: 1px solid var(--md-outline-variant);
    background: var(--md-surface-low);
    color: var(--md-on-surface);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: all 200ms var(--m3-easing-standard);
  }

  .seg-chip.active {
    background: var(--md-primary-container);
    color: var(--md-on-primary-container);
    border-color: var(--md-primary);
  }

  @media (max-width: 767px) {
    .layer-drawer {
      left: 12px;
      right: 12px;
      width: auto;
      bottom: calc(82px + env(safe-area-inset-bottom, 0px));
    }
  }
</style>
