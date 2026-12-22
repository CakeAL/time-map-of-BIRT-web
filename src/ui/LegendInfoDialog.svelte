<script lang="ts">
  import { appState } from '../core/layerStore.svelte';
  import Icon from './Icon.svelte';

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
      <!-- Authentic Figure 1 Hero Banner with exact BJMINI.ai Lattice + Beijing Calligraphy + BIRT Seal -->
      <div class="hero-banner">
        <div class="hero-left">
          <img src="./assets/beijing-calligraphy.svg" alt="北京" class="hero-bj-svg" />
        </div>
        <img src="./favicon.svg" alt="BIRT 徽标" class="hero-seal" />
        <div class="hero-right">
          <div>
            <h2>北京轨道交通时间图</h2>
            <p class="hero-sub">Time Map of Beijing Internal Railway Transit · v2.1.2612.1</p>
            <p class="hero-credit">
              用时仅供参考，请预留出充足的时间以免耽误您的行程 · 原作者：@西直门城楼 · CC BY-NC-SA 4.0
            </p>
          </div>
          <button class="hero-close" onclick={close} aria-label="关闭">
            <Icon name="close" size={20} />
          </button>
        </div>
      </div>

      <!-- Authentic Deep-Indigo Lattice Body faithfully matching BJMINI.ai MC0 -->
      <div class="dialog-body">
        <section class="ai-section">
          <div class="sec-head">
            <img src="./assets/icon-scallop-ring.svg" alt="" class="sec-ring" />
            <h3>图例示意</h3>
          </div>
          <div class="sec-divider"></div>

          <!-- Exact 12-item Pure Vector Legend Grid extracted directly from BJMINI.ai MC0 -->
          <div class="orig-legend-stage">
            <img
              src="./assets/legend-orig-grid.svg"
              alt="原稿 12 项图例示意：地铁线路、地铁车站、临近火车站的地铁车站、地铁换乘车站、市郊铁路线路、快捷标识及其对应的标靶、区间用时、换乘时间长的地铁换乘站、地铁出站换乘及其用时、特定线路间长换乘的地铁换乘站、市郊铁路车站、凑整快捷标识及其对应的标靶"
              class="orig-legend-svg"
            />
          </div>

          <!-- Web Edition Live Train Legend Strip (matching original indigo aesthetic) -->
          <div class="web-extra-legend">
            <div class="extra-chip">
              <svg viewBox="0 0 42 18"><rect x="6" y="3" width="30" height="12" rx="6" fill="#009B46" stroke="#ffffff" stroke-width="1.6"/><circle cx="30" cy="9" r="2.2" fill="#fffde0"/></svg>
              <span>实时全程车（在线路上按时刻表实时运行）</span>
            </div>
            <div class="extra-chip">
              <svg viewBox="0 0 42 18"><rect x="6" y="3" width="30" height="12" rx="6" fill="#ffffff" stroke="#009B46" stroke-width="2.4"/><circle cx="30" cy="9" r="2" fill="#009B46"/></svg>
              <span>实时区间车（小交路 / 半程末班车）</span>
            </div>
          </div>
        </section>

        <section class="ai-section">
          <div class="sec-head">
            <img src="./assets/icon-scallop-ring.svg" alt="" class="sec-ring" />
            <h3>注意事项</h3>
          </div>
          <div class="sec-divider"></div>

          <!-- Exact 5 Original Notices with authentic icons & SmileySans-Oblique (得意黑) typography -->
          <ul class="notes-list">
            <li>
              <img src="./assets/icon-notice-1.svg" alt="" class="note-icon" />
              <span>市郊铁路需要提前对照时刻表进行乘坐（请至少在停检前预留 10 分钟换乘）</span>
            </li>
            <li>
              <img src="./assets/icon-notice-2.svg" alt="" class="note-icon" />
              <span>推荐使用支持交通联合的手机NFC电子卡进行乘坐</span>
            </li>
            <li>
              <img src="./assets/icon-notice-3.svg" alt="" class="note-icon" />
              <span>
                市郊铁路 <em class="coral-em">西郊线</em> <em class="coral-em">亦庄T1线</em> 首机线与大机线不并网计费
              </span>
            </li>
            <li>
              <img src="./assets/icon-notice-4.svg" alt="" class="note-icon" />
              <span>时间图并非完全准确，请尽量预留时间避免耽误行程</span>
            </li>
            <li>
              <img src="./assets/icon-notice-5.svg" alt="" class="note-icon" />
              <span>可订阅“北京地铁时间图文集”来保持地图的最新状态</span>
            </li>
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
    background: rgba(5, 11, 28, 0.62);
    backdrop-filter: blur(8px);
    display: grid;
    place-items: center;
    padding: 16px;
  }

  .legend-dialog {
    width: min(860px, 100%);
    max-height: 88vh;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    border-radius: 24px;
    background-color: #0b173b;
    background-image: var(--bg-lattice-dark);
    background-size: auto 340px;
    background-repeat: repeat;
    color: #f0f5ff;
    border: 1.5px solid rgba(182, 208, 255, 0.3);
    box-shadow: 0 28px 72px rgba(3, 8, 24, 0.62);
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
    border-bottom: 1px solid rgba(182, 208, 255, 0.22);
    background-color: rgba(8, 18, 48, 0.35);
    color: #fff;
  }

  .hero-left {
    width: 144px;
    flex-shrink: 0;
    padding: 16px 20px 16px 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-right: 2px solid rgba(255, 255, 255, 0.72);
    background-color: #d6e6f6;
    background-image: var(--bg-lattice-light);
    background-size: auto 100%;
    background-repeat: repeat-x;
  }

  .hero-bj-svg {
    height: 58px;
    width: auto;
  }

  .hero-seal {
    position: absolute;
    left: 121px;
    top: 50%;
    transform: translateY(-50%);
    width: 46px;
    height: 46px;
    filter: drop-shadow(0 3px 8px rgba(4, 12, 36, 0.45));
  }

  .hero-right {
    flex: 1;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    padding: 16px 18px 16px 36px;
    gap: 12px;
  }

  .hero-right h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 26px;
    font-weight: 400;
    letter-spacing: 1px;
    color: #ffffff;
    line-height: 1.1;
  }

  .hero-sub {
    margin: 4px 0 3px;
    font-family: var(--font-display);
    font-size: 13px;
    color: #cfe0ff;
    letter-spacing: 0.3px;
  }

  .hero-credit {
    margin: 0;
    font-family: var(--font-display);
    font-size: 11.5px;
    color: rgba(214, 228, 255, 0.78);
  }

  .hero-close {
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 180ms;
  }

  .hero-close:hover {
    background: rgba(255, 255, 255, 0.22);
  }

  .dialog-body {
    padding: 20px 26px 26px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 22px;
    background: linear-gradient(180deg, rgba(6, 14, 38, 0.24) 0%, rgba(6, 14, 38, 0.46) 100%);
  }

  .ai-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .sec-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .sec-ring {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
  }

  h3 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 21px;
    font-weight: 400;
    letter-spacing: 0.8px;
    color: #ffffff;
  }

  .sec-divider {
    height: 1px;
    width: 100%;
    background: linear-gradient(90deg, rgba(220, 234, 255, 0.58) 0%, rgba(220, 234, 255, 0.14) 100%);
  }

  .orig-legend-stage {
    padding: 8px 4px 2px;
  }

  .orig-legend-svg {
    width: 100%;
    height: auto;
    display: block;
  }

  .web-extra-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    padding-top: 4px;
  }

  .extra-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(186, 210, 255, 0.22);
    font-family: var(--font-display);
    font-size: 13.5px;
    color: #e4eeff;
  }

  .extra-chip svg {
    width: 38px;
    height: 16px;
    flex-shrink: 0;
  }

  .notes-list {
    list-style: none;
    margin: 0;
    padding: 4px 2px;
    display: flex;
    flex-direction: column;
    gap: 11px;
  }

  .notes-list li {
    display: flex;
    align-items: center;
    gap: 11px;
    font-family: var(--font-display);
    font-size: 16.5px;
    line-height: 1.45;
    letter-spacing: 0.35px;
    color: #f3f7ff;
  }

  .note-icon {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    object-fit: contain;
  }

  .coral-em {
    font-style: normal;
    color: #fca5a5;
  }

  @media (max-width: 640px) {
    .hero-left {
      width: 102px;
      padding: 12px;
    }

    .hero-seal {
      left: 82px;
      width: 38px;
      height: 38px;
    }

    .hero-right {
      padding: 12px 12px 12px 26px;
    }

    .hero-right h2 {
      font-size: 20px;
    }

    .dialog-body {
      padding: 16px;
    }

    .notes-list li {
      font-size: 14.5px;
    }
  }
</style>
