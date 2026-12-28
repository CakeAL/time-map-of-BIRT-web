import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { maybeGunzip } from '../src/core/cachedAsset';
import { decodeTimetableBinary } from '../src/core/dataLoader';

const originalDecompressionStream = globalThis.DecompressionStream;

function readAsArrayBuffer(path: string): ArrayBuffer {
  const buf = fs.readFileSync(path);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function readMagic(buf: ArrayBuffer): string {
  const v = new DataView(buf);
  return String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3));
}

afterEach(() => {
  Object.defineProperty(globalThis, 'DecompressionStream', {
    value: originalDecompressionStream,
    configurable: true,
    writable: true,
  });
});

describe('iOS 15 compatibility helpers', () => {
  it('falls back to fflate when DecompressionStream is unavailable (iOS < 16.4)', async () => {
    Object.defineProperty(globalThis, 'DecompressionStream', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    const netRaw = await maybeGunzip(readAsArrayBuffer('public/data/network.json.gz'));
    const net = JSON.parse(new TextDecoder().decode(netRaw)) as { lines: unknown[]; stations: unknown[] };
    expect(net.lines.length).toBeGreaterThan(0);
    expect(net.stations.length).toBeGreaterThan(0);

    for (const cal of ['weekday', 'weekend'] as const) {
      const ttRaw = await maybeGunzip(readAsArrayBuffer(`public/data/timetable_${cal}.bin.gz`));
      expect(readMagic(ttRaw)).toBe('BTT1');
      const ds = decodeTimetableBinary(ttRaw, cal);
      expect(ds.tripCount).toBeGreaterThan(0);
    }

    for (const name of ['map_base.bin.gz', 'map_times.bin.gz']) {
      const meshRaw = await maybeGunzip(readAsArrayBuffer(`public/data/${name}`));
      expect(['BMG1', 'BMG2']).toContain(readMagic(meshRaw));
    }
  });

  it('produces byte-identical output between native DecompressionStream and fflate fallback', async () => {
    const gz = readAsArrayBuffer('public/data/network.json.gz');
    const nativeBuf = await maybeGunzip(gz);

    Object.defineProperty(globalThis, 'DecompressionStream', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const fallbackBuf = await maybeGunzip(gz);

    expect(new Uint8Array(fallbackBuf)).toEqual(new Uint8Array(nativeBuf));
  });

  it('passes uncompressed ArrayBuffers through unchanged', async () => {
    const plain = new TextEncoder().encode('{"ok":true}');
    const buf = plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength);
    const out = await maybeGunzip(buf);
    expect(out).toBe(buf);
  });
});
