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

  it('manages multi-stage waypoints, next-stop appending, and full stop reversal', () => {
    const state = new AppStateStore();
    state.appendNextStop(10);
    state.appendNextStop(20);
    state.appendNextStop(30);
    state.appendNextStop(40);
    expect(state.originStationId).toBe(10);
    expect(state.waypointStationIds).toEqual([20, 30]);
    expect(state.destinationStationId).toBe(40);
    expect(state.validRouteStopIds).toEqual([10, 20, 30, 40]);

    state.reverseRouteStops();
    expect(state.validRouteStopIds).toEqual([40, 30, 20, 10]);

    state.removeWaypointAt(0);
    expect(state.validRouteStopIds).toEqual([40, 20, 10]);

    // Deleting final destination promotes the last waypoint to become the new destination
    state.removeDestinationStop();
    expect(state.waypointStationIds).toEqual([]);
    expect(state.destinationStationId).toBe(20);
    expect(state.validRouteStopIds).toEqual([40, 20]);

    // Supports more than 8 waypoints without cap
    for (let i = 1; i <= 12; i++) state.appendNextStop(100 + i);
    expect(state.waypointStationIds.length).toBe(12);
    expect(state.destinationStationId).toBe(112);

    state.clearRoute();
    expect(state.validRouteStopIds).toEqual([]);
  });
});
