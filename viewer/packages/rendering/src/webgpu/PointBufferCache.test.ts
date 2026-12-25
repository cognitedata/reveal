/*!
 * Copyright 2026 Cognite AS
 */
import { BufferAttribute, BufferGeometry } from 'three';
import { vi } from 'vitest';
import { interleavePoints, PointBufferCache } from './PointBufferCache';
import type { PointBindGroupLayouts } from './PointPipelines';

describe(interleavePoints.name, () => {
  test('writes all attributes of each point', () => {
    const geometry = createGeometry([1, 2, 3, 4, 5, 6]);
    geometry.setAttribute('color', new BufferAttribute(new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]), 4, true));
    geometry.setAttribute('intensity', new BufferAttribute(new Float32Array([0.25, 0.5]), 1));
    geometry.setAttribute('classification', new BufferAttribute(new Uint8Array([7, 255]), 1));
    geometry.setAttribute('objectId', new BufferAttribute(new Uint16Array([0, 65535]), 1));

    const words = interleavePoints(geometry);
    const floats = new Float32Array(words.buffer);
    expect([...floats.slice(0, 3), ...floats.slice(6, 9)]).toEqual([1, 2, 3, 4, 5, 6]);
    expect([words[3], words[9]]).toEqual([0xff030201, 0xff060504]);
    expect([floats[4], floats[10]]).toEqual([0.25, 0.5]);
    expect([words[5], words[11]]).toEqual([7, 0xffffff]);
  });

  test('makes points without color white and leaves other missing attributes at zero', () => {
    expect([...interleavePoints(createGeometry([1, 2, 3])).slice(3)]).toEqual([0xffffffff, 0, 0]);
  });
});

describe(PointBufferCache.name, () => {
  const writeBuffer = vi.fn();
  const device = {
    createBuffer: ({ size }: { size: number }) => ({ size, destroy: () => {} }),
    createBindGroup: () => ({}),
    queue: { writeBuffer }
  } as unknown as GPUDevice;
  let cache: PointBufferCache;

  beforeEach(() => {
    writeBuffer.mockClear();
    cache = new PointBufferCache(device, {} as PointBindGroupLayouts);
  });

  test('copies the points of a geometry only once', () => {
    const geometry = createGeometry([1, 2, 3]);

    expect(cache.getOrCreate(geometry)).toBe(cache.getOrCreate(geometry));
    expect(writeBuffer).toHaveBeenCalledOnce();
  });

  test('puts several geometries in the same page', () => {
    const first = cache.getOrCreate(createGeometry([1, 2, 3, 4, 5, 6]))!;
    const byteSize = cache.byteSize;
    const second = cache.getOrCreate(createGeometry([7, 8, 9]))!;

    expect(second).toEqual({ page: first.page, firstPoint: 2, pointCount: 1 });
    expect(cache.byteSize).toBe(byteSize);
  });

  test('adds a page when the points do not fit', () => {
    const first = cache.getOrCreate(createGeometry([1, 2, 3]))!;
    const large = cache.getOrCreate(createGeometry(new Array(3 * 3_000_000).fill(0)))!;

    expect(large.page).not.toBe(first.page);
    expect(large.pointCount).toBe(3_000_000);
  });

  test('frees a page when all geometries in it are disposed', () => {
    const geometries = [createGeometry([1, 2, 3]), createGeometry([4, 5, 6])];
    geometries.forEach(geometry => cache.getOrCreate(geometry));

    geometries[0].dispose();
    expect(cache.byteSize).toBeGreaterThan(0);

    geometries[1].dispose();
    expect(cache.byteSize).toBe(0);
  });

  test('ignores geometry without points', () => {
    expect(cache.getOrCreate(new BufferGeometry())).toBeUndefined();
  });

  test('frees everything when disposed', () => {
    cache.getOrCreate(createGeometry([1, 2, 3]));
    cache.dispose();

    expect(cache.byteSize).toBe(0);
  });
});

function createGeometry(positions: number[]): BufferGeometry {
  return new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
}
