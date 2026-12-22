<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import Icon from './Icon.svelte';
  import { buildM3StyleVars } from './theme/m3Dynamic';

  const m3Style = $derived(buildM3StyleVars('#0B173B', appState.darkMode));

  function close() {
    appState.showLegendDialog = false;
    if (appState.activeMobileTab === 'legend') appState.activeMobileTab = 'map';
  }
</script>

{#if appState.showLegendDialog}
  <div class="dialog-backdrop" role="presentation" onclick={close}>
    <div
      class="legend-dialog"
      style={m3Style}
      role="dialog"
      aria-modal="true"
      aria-label="图例示意与注意事项"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.key === 'Escape' && close()}
    >
      <!-- Authentic Figure 1 Hero Banner with extracted Beijing Calligraphy + BIRT Seal -->
      <div class="hero-banner">
        <div class="hero-left">
          <img src="./assets/beijing-calligraphy.svg" alt="北京" class="hero-bj-svg" />
        </div>
        <img src="./favicon.svg" alt="BIRT 徽标" class="hero-seal" />
        <div class="hero-right">
          <div>
            <h2>北京轨道交通时间图</h2>
            <p class="hero-sub">Time Map of Beijing Internal Railway Transit · v2.1.2612.1</p>
            <p class="hero-credit">原作视觉设计 @西直门城楼 · CC BY-NC-SA 4.0</p>
          </div>
          <button class="hero-close" onclick={close} aria-label="关闭">
            <Icon name="close" size={20} />
          </button>
        </div>
      </div>

      <div class="dialog-body">
        <section>
          <h3>图例示意</h3>
          <div class="legend-grid">
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><line x1="4" y1="12" x2="40" y2="12" stroke="#BF2826" stroke-width="5" stroke-linecap="round"/></svg>
              <span>地铁线路</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><line x1="4" y1="12" x2="40" y2="12" stroke="#00689B" stroke-width="4"/><circle cx="22" cy="12" r="5.5" fill="#fff" stroke="#00689B" stroke-width="2.2"/></svg>
              <span>地铁车站</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><polygon points="22,4 29,8 29,16 22,20 15,16 15,8" fill="#fff" stroke="#00689B" stroke-width="2.2"/></svg>
              <span>临近火车站车站</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><circle cx="22" cy="12" r="8.5" fill="#fff" stroke="#111827" stroke-width="2"/><circle cx="22" cy="12" r="4" fill="none" stroke="#5A92D6" stroke-width="2" stroke-dasharray="6 4"/></svg>
              <span>地铁换乘车站</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><path d="M22 3 Q26 8 31 12 Q26 16 22 21 Q18 16 13 12 Q18 8 22 3 Z" fill="#f3d5d5" stroke="#1e293b" stroke-width="1.5"/><text x="22" y="15.5" text-anchor="middle" fill="#BF2826" font-size="10" font-weight="700">3</text></svg>
              <span>区间用时（分钟）</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><circle cx="22" cy="12" r="8.5" fill="#d97706" stroke="#fff" stroke-width="1.8"/><text x="22" y="15.5" text-anchor="middle" fill="#fff" font-size="9.5" font-weight="700">10</text></svg>
              <span>长距离 / 出站换乘</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><line x1="6" y1="12" x2="38" y2="12" stroke="#475569" stroke-width="3" stroke-dasharray="4 4"/></svg>
              <span>出站虚拟换乘</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><line x1="4" y1="12" x2="40" y2="12" stroke="#912324" stroke-width="5"/><line x1="4" y1="12" x2="40" y2="12" stroke="#f8fafc" stroke-width="2" stroke-dasharray="5 5"/></svg>
              <span>市郊铁路线路</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><rect x="9" y="7" width="26" height="10" rx="5" fill="#009B46" stroke="#fff" stroke-width="1.5"/><circle cx="31" cy="12" r="2" fill="#fffde0"/></svg>
              <span>实时全程车</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><rect x="9" y="7" width="26" height="10" rx="5" fill="#fff" stroke="#009B46" stroke-width="2.4"/><circle cx="31" cy="12" r="1.8" fill="#009B46"/></svg>
              <span>实时区间车（小交路）</span>
            </div>
          </div>
        </section>

        <section>
          <h3>注意事项</h3>
          <ul class="notes-list">
            <li>市郊铁路发车间隔较大，乘坐前请务必切换至「时刻表」提前核对发车时间，并至少在停检前预留 10 分钟进行换乘。</li>
            <li>推荐使用支持交通联合的手机 NFC 电子卡进站乘车。</li>
            <li>市郊铁路、西郊线、亦庄 T1 线、首都机场线与大兴机场线不与普通地铁并网计费。</li>
            <li>时间图区间耗时及实时列车位置均基于统计与公开时刻表推算，仅供参考，请预留充足余量以免耽误行程。</li>
            <li>「区间用时层」与「实时车辆层」互斥显示；规划路线后，推荐路线沿途每一区间与长距离换乘耗时均会以原稿四叶/花瓣标牌展示。</li>
          </ul>
        </section>
      </div>
    </div>
  </div>
{/if}

<style>
  .dialog-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: rgba(6, 12, 30, 0.56);
    backdrop-filter: blur(8px);
    display: grid;
    place-items: center;
    padding: 16px;
  }

  .legend-dialog {
    width: min(740px, 100%);
    max-height: 86vh;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    border-radius: 28px;
    background: var(--md-surface-container);
    color: var(--md-on-surface);
    border: 1px solid var(--md-outline-variant);
    box-shadow: 0 24px 64px rgba(4, 10, 28, 0.45);
    animation: dialogIn 260ms var(--m3-easing-emphasized-decel);
  }

  @keyframes dialogIn {
    from {
      opacity: 0;
      transform: scale(0.93) translateY(14px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }

  .hero-banner {
    position: relative;
    display: flex;
    align-items: stretch;
    background:
      linear-gradient(135deg, rgba(116, 152, 232, 0.08) 25%, transparent 25%) -12px 0 / 24px 24px,
      linear-gradient(225deg, rgba(116, 152, 232, 0.08) 25%, transparent 25%) -12px 0 / 24px 24px,
      linear-gradient(135deg, #0a163a 0%, #12265c 100%);
    color: #fff;
  }

  .hero-left {
    width: 136px;
    flex-shrink: 0;
    padding: 16px 20px 16px 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-right: 2px solid rgba(255, 255, 255, 0.5);
    background:
      linear-gradient(135deg, rgba(16, 48, 108, 0.1) 25%, transparent 25%) -10px 0 / 20px 20px,
      linear-gradient(225deg, rgba(16, 48, 108, 0.1) 25%, transparent 25%) -10px 0 / 20px 20px,
      linear-gradient(180deg, #e2edf9 0%, #c8dcf2 100%);
  }

  .hero-bj-svg {
    height: 54px;
    width: auto;
  }

  .hero-seal {
    position: absolute;
    left: 114px;
    top: 50%;
    transform: translateY(-50%);
    width: 44px;
    height: 44px;
    filter: drop-shadow(0 3px 8px rgba(4, 12, 36, 0.4));
  }

  .hero-right {
    flex: 1;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    padding: 18px 18px 18px 34px;
    gap: 12px;
  }

  .hero-right h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 21px;
  }

  .hero-sub {
    margin: 4px 0 2px;
    font-size: 12px;
    color: #c2d5ff;
  }

  .hero-credit {
    margin: 0;
    font-size: 11px;
    color: rgba(214, 226, 255, 0.72);
  }

  .hero-close {
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border: 0;
    background: rgba(255, 255, 255, 0.14);
    color: #fff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .dialog-body {
    padding: 20px 24px 24px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  h3 {
    margin: 0 0 12px;
    font-size: 14px;
    font-weight: 700;
    color: var(--md-primary);
  }

  .legend-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(154px, 1fr));
    gap: 10px;
  }

  .leg-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 12px;
    border-radius: 16px;
    background: var(--md-surface-low);
    border: 1px solid var(--md-outline-variant);
    font-size: 12px;
    font-weight: 500;
  }

  .leg-item svg {
    width: 40px;
    height: 22px;
    flex-shrink: 0;
  }

  .notes-list {
    margin: 0;
    padding: 14px 18px 14px 32px;
    border-radius: 20px;
    background: var(--md-surface-low);
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 12.5px;
    line-height: 1.6;
    color: var(--md-on-surface-variant);
  }
</style>
