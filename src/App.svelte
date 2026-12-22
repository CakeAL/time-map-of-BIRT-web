<script lang="ts">
  let ready = $state(true);
</script>

<main class="viewport" data-ready={ready}>
  <div class="placeholder">
    <h1>北京轨道交通时间图</h1>
    <p>数据驱动 WebGL2 引擎搭建中…</p>
  </div>
</main>

<style>
  .viewport {
    position: relative;
    width: 100%;
    height: 100%;
    display: grid;
    place-items: center;
  }

  .placeholder {
    text-align: center;
    color: #0b173b;
  }

  h1 {
    font-family: var(--font-display);
    margin: 0 0 0.5rem;
  }
</style>
