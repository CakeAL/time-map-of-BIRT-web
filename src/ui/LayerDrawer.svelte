<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import Icon from './Icon.svelte';
  import { buildM3StyleVars } from './theme/m3Dynamic';
  import { pwaInstall } from '../core/pwaInstall.svelte';
  import { m3EmphasizedAccel, m3Sheet } from './transitions';

  const m3Style = $derived(buildM3StyleVars('#0B173B', appState.darkMode));

  let showInstallSteps = $state(false);

  const installSteps: Record<typeof pwaInstall.platform, string[]> = {
    ios: [
      '在 Safari（或 iOS 版 Chrome / Edge）中点击「分享」按钮',
      '向下滑动，选择「添加到主屏幕」',
      '点击右上角「添加」，主屏幕即出现应用图标',
    ],
    'mac-safari': [
      '在菜单栏选择「文件」→「添加到程序坞…」（macOS 14 及以上）',
      '或点击工具栏「分享」按钮 →「添加到程序坞」',
      '确认名称后点击「添加」，即可在程序坞 / 启动台中打开',
    ],
    chromium: [
      '点击地址栏右侧的「安装」图标（显示器 + 箭头）',
      '或打开浏览器菜单 →「投放、保存和分享」→「安装页面为应用」（Edge：「应用」→「将此站点作为应用安装」）',
      '安卓：菜单 ⋮ →「添加到主屏幕」/「安装应用」',
    ],
    firefox: [
      '安卓版 Firefox：菜单 ⋮ →「添加到主屏幕」',
      '桌面版 Firefox 暂不支持安装网页应用，请改用 Chrome、Edge 或 Safari 打开本页',
    ],
    other: [
      '打开浏览器菜单，选择「添加到主屏幕」或「安装应用」',
      '如未找到该选项，请改用 Chrome、Edge 或 Safari 打开本页',
    ],
  };

  async function handleInstall() {
    const result = await pwaInstall.install();
    if (result === 'manual') showInstallSteps = !showInstallSteps;
  }
</script>

{#if appState.showLayerDrawer}
  <aside
    class="layer-drawer"
    style={m3Style}
    aria-label="图层与显示设置"
    in:m3Sheet={{ duration: 260, y: 16, startScale: 0.94 }}
    out:m3Sheet={{ duration: 170, y: 10, startScale: 0.96, easing: m3EmphasizedAccel, reverse: true }}
  >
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

    <div class="section-label">添加到 Web 应用</div>
    {#if pwaInstall.installed}
      <div class="install-card installed">
        <Icon name="check" size={20} />
        <div class="install-text">
          <strong>已作为应用运行</strong>
          <span>可从主屏幕 / 桌面 / 程序坞直接打开</span>
        </div>
      </div>
    {:else}
      <div class="install-card">
        <img class="install-logo" src="./icons/icon-192.png" alt="" width="40" height="40" />
        <div class="install-text">
          <strong>安装到设备</strong>
          <span>保存到安卓 / iOS 主屏幕或 Mac / Windows 桌面，全屏快速打开</span>
        </div>
      </div>
      <button class="install-btn" onclick={handleInstall} aria-expanded={showInstallSteps}>
        <Icon name={pwaInstall.platform === 'ios' || pwaInstall.platform === 'mac-safari' ? 'ios_share' : 'install'} size={18} />
        <span>{pwaInstall.canPrompt ? '安装应用' : '添加到 Web 应用'}</span>
      </button>
      {#if showInstallSteps}
        <ol class="install-steps">
          {#each installSteps[pwaInstall.platform] as step}
            <li>{step}</li>
          {/each}
        </ol>
      {/if}
    {/if}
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
    max-height: calc(100vh - 120px);
    max-height: calc(100dvh - 120px);
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    -webkit-overflow-scrolling: touch;
    padding: 18px;
    border-radius: 28px;
    background: var(--md-surface-container);
    color: var(--md-on-surface);
    box-shadow: 0 18px 44px rgba(6, 12, 34, 0.26);
    border: 1px solid var(--md-outline-variant);
    will-change: transform, opacity;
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

  .install-card {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px;
    border-radius: 18px;
    background: var(--md-surface-low);
  }

  .install-card.installed {
    color: var(--md-primary);
  }

  .install-logo {
    flex-shrink: 0;
    border-radius: 12px;
  }

  .install-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .install-text strong {
    font-size: 13px;
    color: var(--md-on-surface);
  }

  .install-text span {
    font-size: 11px;
    line-height: 1.4;
    color: var(--md-on-surface-variant);
  }

  .install-btn {
    width: 100%;
    min-height: 48px;
    margin-top: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 0;
    border-radius: 999px;
    background: var(--md-primary);
    color: var(--md-on-primary);
    font-size: 13.5px;
    font-weight: 700;
    cursor: pointer;
    transition:
      transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1),
      box-shadow 220ms var(--m3-easing-standard);
  }

  .install-btn:hover {
    box-shadow: 0 4px 14px rgba(6, 12, 34, 0.22);
  }

  .install-btn:active {
    transform: scale(0.97);
  }

  .install-steps {
    margin: 10px 0 0;
    padding: 10px 12px 10px 30px;
    border-radius: 16px;
    background: var(--md-surface-low);
    font-size: 12px;
    line-height: 1.55;
    color: var(--md-on-surface);
    animation: m3PopUp 240ms var(--m3-easing-emphasized-decel);
  }

  .install-steps li + li {
    margin-top: 4px;
  }

  @media (max-width: 767px) {
    .layer-drawer {
      left: 12px;
      right: 12px;
      width: auto;
      bottom: calc(82px + env(safe-area-inset-bottom, 0px));
      max-height: calc(100vh - 156px - env(safe-area-inset-bottom, 0px));
      max-height: calc(100dvh - 156px - env(safe-area-inset-bottom, 0px));
    }
  }
</style>
