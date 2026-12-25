/*!
 * Copyright 2026 Cognite AS
 */

import type { BufferGeometry } from 'three';
import type { PointRange } from './PointPage';
import { PointPage, WORDS_PER_POINT } from './PointPage';
import type { PointBindGroupLayouts } from './PointPipelines';

const WHITE = 0xffffffff;
const MIN_PAGE_CAPACITY = 1 << 16;
const MAX_PAGE_CAPACITY = 1 << 20;

/**
 * Holds a WebGPU copy of the points of each octree node of a model. A copy is made the first time a node
 * is drawn, and freed when Reveal unloads the node.
 */
export class PointBufferCache {
  private readonly _device: GPUDevice;
  private readonly _layouts: PointBindGroupLayouts;
  private readonly _ranges = new Map<BufferGeometry, PointRange>();
  private readonly _pages = new Set<PointPage>();

  constructor(device: GPUDevice, layouts: PointBindGroupLayouts) {
    this._device = device;
    this._layouts = layouts;
  }

  get byteSize(): number {
    let byteSize = 0;
    this._pages.forEach(page => (byteSize += page.byteSize));
    return byteSize;
  }

  getOrCreate(geometry: BufferGeometry): PointRange | undefined {
    const existing = this._ranges.get(geometry);
    if (existing !== undefined) {
      return existing;
    }

    const pointCount = geometry.getAttribute('position')?.count ?? 0;
    if (pointCount === 0) {
      return undefined;
    }

    const range = this.add(interleavePoints(geometry));
    this._ranges.set(geometry, range);
    geometry.addEventListener('dispose', this._onGeometryDisposed);
    return range;
  }

  dispose(): void {
    [...this._ranges.keys()].forEach(geometry => this.remove(geometry));
  }

  private add(points: Uint32Array<ArrayBuffer>): PointRange {
    for (const page of this._pages) {
      const range = page.add(points);
      if (range !== undefined) {
        return range;
      }
    }

    // Pages grow with the model, so that small models only take a little memory
    const pointCount = points.length / WORDS_PER_POINT;
    const sizeForModel = Math.min(MIN_PAGE_CAPACITY * 2 ** this._pages.size, MAX_PAGE_CAPACITY);
    const page = new PointPage(this._device, this._layouts, Math.max(pointCount, sizeForModel));
    this._pages.add(page);
    return page.add(points)!;
  }

  private readonly _onGeometryDisposed = (event: { target: BufferGeometry }): void => this.remove(event.target);

  private remove(geometry: BufferGeometry): void {
    geometry.removeEventListener('dispose', this._onGeometryDisposed);
    const range = this._ranges.get(geometry);
    if (range === undefined) {
      return;
    }
    this._ranges.delete(geometry);
    range.page.remove(range);
    if (range.page.isEmpty) {
      range.page.dispose();
      this._pages.delete(range.page);
    }
  }
}

/**
 * Returns the points in the layout of PackedPoint in pointcloud.wgsl. Points without color are
 * white, and other missing attributes are zero, which is the same as three.js uses for WebGL.
 */
export function interleavePoints(geometry: BufferGeometry): Uint32Array<ArrayBuffer> {
  const position = geometry.getAttribute('position');
  const positions = position.array;
  const colors = geometry.getAttribute('color')?.array;
  const intensities = geometry.getAttribute('intensity')?.array;
  const classifications = geometry.getAttribute('classification')?.array;
  const objectIds = geometry.getAttribute('objectId')?.array;

  const words = new Uint32Array(position.count * WORDS_PER_POINT);
  const floats = new Float32Array(words.buffer);

  for (let i = 0; i < position.count; i++) {
    const offset = i * WORDS_PER_POINT;
    floats[offset] = positions[3 * i];
    floats[offset + 1] = positions[3 * i + 1];
    floats[offset + 2] = positions[3 * i + 2];
    words[offset + 3] =
      colors === undefined
        ? WHITE
        : colors[4 * i] | (colors[4 * i + 1] << 8) | (colors[4 * i + 2] << 16) | (colors[4 * i + 3] << 24);
    if (intensities !== undefined) {
      floats[offset + 4] = intensities[i];
    }
    words[offset + 5] = (classifications?.[i] ?? 0) | ((objectIds?.[i] ?? 0) << 8);
  }
  return words;
}
