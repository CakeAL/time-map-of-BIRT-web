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
});
