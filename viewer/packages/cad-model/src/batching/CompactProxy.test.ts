/*!
 * Copyright 2026 Cognite AS
 */

import type { BufferGeometry, WebGLRenderer } from 'three';
import { Group, InterleavedBufferAttribute, MeshBasicMaterial, PerspectiveCamera, Scene } from 'three';
import { Mock } from 'moq.ts';
import { vi } from 'vitest';
import { IndexSet } from '@reveal/utilities';
import { assert } from '@reveal/utilities/assert';
import {
  addBatchInstances,
  createBatchBuffer,
  getInstanceTreeIndices
} from '../../../../test-utilities/src/cadBatchTestUtils';
import { CompactProxy } from './CompactProxy';
import type { BatchBuffer } from './types';
import { VisibleTreeIndexLookup } from './VisibleTreeIndexLookup';

describe(CompactProxy.name, () => {
  const INSTANCE_BYTE_SIZE = 3 * Float32Array.BYTES_PER_ELEMENT;

  let batchBuffer: BatchBuffer;

  beforeEach(() => {
    batchBuffer = createBatchBuffer();
  });

  function getTreeIndexAttribute(geometry: BufferGeometry): InterleavedBufferAttribute {
    const attribute = geometry.getAttribute('a_treeIndex');
    assert(attribute instanceof InterleavedBufferAttribute);
    return attribute;
  }

  function setVisibleInstances(proxy: CompactProxy, visibleTreeIndices: number[]): void {
    const visibleLookup = new VisibleTreeIndexLookup(new IndexSet(visibleTreeIndices));
    visibleLookup.update();
    proxy.setInstances(
      batchBuffer.buffer.bufferView,
      getTreeIndexAttribute(batchBuffer.mesh.geometry),
      batchBuffer.mesh.count,
      visibleLookup
    );
  }

  test('constructor creates an empty mesh that uses the material of the batch mesh', () => {
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);

    expect(proxy.mesh.count).toBe(0);
    expect(proxy.mesh.material).toBe(batchBuffer.mesh.material);
    expect(proxy.mesh.frustumCulled).toBe(false);
    expect(proxy.mesh.userData.isCompactProxy).toBe(true);
  });

  test('constructor gives the mesh its own copies of the template attributes of the batch', () => {
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);

    const proxyGeometry = proxy.mesh.geometry;
    const batchGeometry = batchBuffer.mesh.geometry;
    expect(proxyGeometry.getAttribute('position')).not.toBe(batchGeometry.getAttribute('position'));
    expect(Array.from(proxyGeometry.getAttribute('position').array)).toEqual([0, 1, 2]);
    const proxyIndex = proxyGeometry.getIndex();
    assert(proxyIndex !== null);
    expect(proxyIndex).not.toBe(batchGeometry.getIndex());
    expect(Array.from(proxyIndex.array)).toEqual([0]);
  });

  test('the mesh runs the render callback of the batch mesh before it is rendered', () => {
    const onBeforeRenderBatchMesh = vi.fn();
    batchBuffer.mesh.onBeforeRender = onBeforeRenderBatchMesh;
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);
    const renderer = new Mock<WebGLRenderer>().object();
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    const material = new MeshBasicMaterial();
    const group = new Group();

    proxy.mesh.onBeforeRender(renderer, scene, camera, proxy.mesh.geometry, material, group);

    expect(onBeforeRenderBatchMesh).toHaveBeenCalledExactlyOnceWith(
      renderer,
      scene,
      camera,
      proxy.mesh.geometry,
      material,
      group
    );
  });

  test('setInstances() holds only the visible instances, in batch order', () => {
    addBatchInstances(batchBuffer, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const proxy = new CompactProxy(batchBuffer.mesh, 5 * INSTANCE_BYTE_SIZE);

    setVisibleInstances(proxy, [2, 3, 6, 9, 10]);

    expect(getInstanceTreeIndices(proxy.mesh)).toEqual([2, 3, 6, 9, 10]);
    expect(proxy.mesh.visible).toBe(true);
  });

  test('setInstances() replaces the instances from the previous call', () => {
    addBatchInstances(batchBuffer, [1, 2, 3, 4]);
    const proxy = new CompactProxy(batchBuffer.mesh, 2 * INSTANCE_BYTE_SIZE);
    setVisibleInstances(proxy, [1, 2]);

    setVisibleInstances(proxy, [4]);

    expect(getInstanceTreeIndices(proxy.mesh)).toEqual([4]);
  });

  test('setInstances() hides the mesh when no instance is visible', () => {
    addBatchInstances(batchBuffer, [1, 2, 3]);
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);

    setVisibleInstances(proxy, []);

    expect(proxy.mesh.count).toBe(0);
    expect(proxy.mesh.visible).toBe(false);
  });

  test('setInstances() only marks the instances in use for upload', () => {
    addBatchInstances(batchBuffer, [1, 2, 3, 4, 5]);
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);

    setVisibleInstances(proxy, [2, 4]);

    const instanceData = getTreeIndexAttribute(proxy.mesh.geometry).data;
    expect(instanceData.array.byteLength).toBe(1024);
    expect(instanceData.updateRanges).toEqual([{ start: 0, count: 2 * instanceData.stride }]);
  });

  test('canHold() is true up to the capacity, which is at least 1024 bytes', () => {
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);

    expect(proxy.canHold(batchBuffer.mesh, 1024)).toBe(true);
    expect(proxy.canHold(batchBuffer.mesh, 1025)).toBe(false);
  });

  test('canHold() is true up to the next power of two above the requested size', () => {
    const proxy = new CompactProxy(batchBuffer.mesh, 3000);

    expect(proxy.canHold(batchBuffer.mesh, 4096)).toBe(true);
    expect(proxy.canHold(batchBuffer.mesh, 4097)).toBe(false);
  });

  test('canHold() is false when the batch mesh has got another material', () => {
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);

    batchBuffer.mesh.material = new MeshBasicMaterial();

    expect(proxy.canHold(batchBuffer.mesh, INSTANCE_BYTE_SIZE)).toBe(false);
  });

  test('dispose() disposes the geometry of the mesh but not that of the batch mesh', () => {
    const proxy = new CompactProxy(batchBuffer.mesh, INSTANCE_BYTE_SIZE);
    const disposeProxyGeometry = vi.spyOn(proxy.mesh.geometry, 'dispose');
    const disposeBatchGeometry = vi.spyOn(batchBuffer.mesh.geometry, 'dispose');

    proxy.dispose();

    expect(disposeProxyGeometry).toHaveBeenCalledTimes(1);
    expect(disposeBatchGeometry).not.toHaveBeenCalled();
  });
});
