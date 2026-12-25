import { describe, expect, it } from 'vitest';
import { AppStateStore } from '../src/core/layerStore.svelte';

describe('AppStateStore route layer restoration', () => {
  it('restores the interval-time layer that was active before route planning', () => {
    const state = new AppStateStore();
    state.setIntervalTimes(true);

    state.activateRouteMode();
    expect(state.showLiveTrains).toBe(true);
    expect(state.showIntervalTimes).toBe(false);

    state.clearRoute();
    expect(state.showIntervalTimes).toBe(true);
    expect(state.showLiveTrains).toBe(false);
  });

  it('respects explicit manual layer toggles made during route mode', () => {
    const state = new AppStateStore();
    state.setIntervalTimes(true);

    state.activateRouteMode();
    expect(state.showLiveTrains).toBe(true);

    // User manually turns off both layers while viewing the route
    state.setLiveTrains(false);
    state.clearRoute();
    expect(state.showIntervalTimes).toBe(false);
    expect(state.showLiveTrains).toBe(false);
  });

  it('restores pre-route layers when route endpoints are cleared via restorePreRouteLayers', () => {
    const state = new AppStateStore();
    state.setIntervalTimes(true);
    state.activateRouteMode();
    expect(state.showLiveTrains).toBe(true);

    state.restorePreRouteLayers();
    expect(state.showIntervalTimes).toBe(true);
    expect(state.showLiveTrains).toBe(false);
  });
});
