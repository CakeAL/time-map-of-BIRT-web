<script lang="ts">
  import { appState } from '../core/layerStore.svelte';

  function close() {
    appState.showLegendDialog = false;
    if (appState.activeMobileTab === 'legend') appState.activeMobileTab = 'map';
  }
</script>

{#if appState.showLegendDialog}
  <div class="dialog-backdrop" role="presentation" onclick={close}>
    <div
      class="legend-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="图例示意与注意事项"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.key === 'Escape' && close()}
    >
      <!-- Figure 1 Hero Banner -->
      <div class="hero-banner">
        <div class="hero-left">
          <span class="hero-bj">北京</span>
        </div>
        <div class="hero-right">
          <div>
            <h2>北京轨道交通时间图</h2>
            <p class="hero-sub">Time Map of Beijing Internal Railway Transit · v2.1.2612.1</p>
            <p class="hero-credit">原作视觉设计 @西直门城楼 · CC BY-NC-SA 4.0 · 时刻表数据参考 Beijing-Subway-Tools</p>
          </div>
          <button class="hero-close" onclick={close} aria-label="关闭">✕</button>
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
              <svg viewBox="0 0 44 24"><line x1="4" y1="12" x2="40" y2="12" stroke="#00689B" stroke-width="4"/><circle cx="22" cy="12" r="6" fill="#fff" stroke="#00689B" stroke-width="2.5"/></svg>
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
              <svg viewBox="0 0 44 24"><circle cx="22" cy="12" r="8.5" fill="#fff" stroke="#d97706" stroke-width="2.4"/><circle cx="22" cy="12" r="4" fill="none" stroke="#5A92D6" stroke-width="2" stroke-dasharray="6 4"/></svg>
              <span>长距离换乘站</span>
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
              <svg viewBox="0 0 44 24"><polygon points="22,4 29,8 29,16 22,20 15,16 15,8" fill="#fff" stroke="#111827" stroke-width="2"/><circle cx="22" cy="12" r="2.5" fill="#912324"/></svg>
              <span>市郊铁路车站</span>
            </div>
            <div class="leg-item">
              <svg viewBox="0 0 44 24"><polygon points="22,2 31,7 31,17 22,22 13,17 13,7" fill="#0f1f48" stroke="#fff" stroke-width="1.5"/><text x="22" y="15.5" text-anchor="middle" fill="#fff" font-size="10" font-weight="700">3</text></svg>
              <span>区间用时（分钟）</span>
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
            <li>「区间用时层」与「实时车辆层」互斥显示；规划路线后，推荐路线沿途每一区间与长距离换乘耗时均会自动标注在地图上。</li>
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
    backdrop-filter: blur(6px);
    display: grid;
    place-items: center;
    padding: 16px;
  }

  .legend-dialog {
    width: min(720px, 100%);
    max-height: 86vh;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    border-radius: 26px;
    background: #ffffff;
    color: #0f172a;
    box-shadow: 0 24px 60px rgba(4, 10, 28, 0.42);
    animation: dialogIn 240ms var(--m3-easing-emphasized-decel);
  }

  :global(:root[data-theme='dark']) .legend-dialog {
    background: #141c2f;
    color: #e6ecff;
  }

  @keyframes dialogIn {
    from {
      opacity: 0;
      transform: scale(0.94) translateY(12px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }

  .hero-banner {
    display: flex;
    align-items: stretch;
    background:
      radial-gradient(circle at 20px 20px, rgba(255, 255, 255, 0.05) 2px, transparent 2.5px) 0 0 / 24px 24px,
      linear-gradient(135deg, #0b173b 0%, #122559 100%);
    color: #fff;
  }

  .hero-left {
    padding: 16px 22px;
    display: flex;
    align-items: center;
    background:
      repeating-linear-gradient(45deg, rgba(16, 42, 102, 0.09) 0 4px, transparent 4px 12px),
      repeating-linear-gradient(-45deg, rgba(16, 42, 102, 0.09) 0 4px, transparent 4px 12px),
      linear-gradient(180deg, #e7effb 0%, #d4e2f6 100%);
  }

  .hero-bj {
    font-family: var(--font-display);
    font-size: 32px;
    font-weight: 700;
    color: #162b66;
    letter-spacing: 3px;
  }

  .hero-right {
    flex: 1;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    padding: 16px 18px;
    gap: 12px;
  }

  .hero-right h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 20px;
  }

  .hero-sub {
    margin: 4px 0 2px;
    font-size: 12px;
    color: #bcd0ff;
  }

  .hero-credit {
    margin: 0;
    font-size: 11px;
    color: rgba(214, 226, 255, 0.72);
  }

  .hero-close {
    width: 34px;
    height: 34px;
    border-radius: 999px;
    border: 0;
    background: rgba(255, 255, 255, 0.14);
    color: #fff;
    cursor: pointer;
    flex-shrink: 0;
  }

  .dialog-body {
    padding: 18px 22px 22px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  h3 {
    margin: 0 0 10px;
    font-size: 14px;
    font-weight: 700;
  }

  .legend-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 10px;
  }

  .leg-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 12px;
    background: rgba(100, 116, 155, 0.08);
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
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 12.5px;
    line-height: 1.55;
    opacity: 0.88;
  }
</style>
