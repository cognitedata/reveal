/*!
 * Copyright 2026 Cognite AS
 */

import { Group, InstancedMesh, InterleavedBufferAttribute } from 'three';
import { vi } from 'vitest';
import type { StyledTreeIndexSets } from '@reveal/rendering';
import { RenderLayer, setModelRenderLayers } from '@reveal/rendering';
import { IndexSet, NumericRange } from '@reveal/utilities';
import { assert } from '@reveal/utilities/assert';
import type { AddedBatchInstances } from '../../../../test-utilities/src/cadBatchTestUtils';
import {
  addBatchInstances,
  createBatchBuffer,
  getInstanceTreeIndices,
  removeBatchInstances
} from '../../../../test-utilities/src/cadBatchTestUtils';
import { CompactProxyManager } from './CompactProxyManager';
import type { BatchBuffer } from './types';

describe(CompactProxyManager.name, () => {
  const REBUILD_DELAY_MS = 75;

  let batchGroup: Group;
  let styledTreeIndexSets: StyledTreeIndexSets;
  let onDeferredRebuild: () => void;
  let visibleNodesVersion: number;
  let manager: CompactProxyManager;
  let batchBuffer: BatchBuffer;

  beforeEach(() => {
    vi.useFakeTimers();
    batchGroup = new Group();
    styledTreeIndexSets = {
      back: new IndexSet(new NumericRange(0, 100)),
      ghost: new IndexSet(),
      inFront: new IndexSet(),
      visible: new IndexSet([2])
    };
    onDeferredRebuild = vi.fn();
    visibleNodesVersion = 0;
    manager = new CompactProxyManager(batchGroup, styledTreeIndexSets.visible, {
      onDeferredRebuild,
      getVisibleNodesVersion: () => visibleNodesVersion
    });
    batchBuffer = createBatchBuffer();
    batchGroup.add(batchBuffer.mesh);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function getProxyMesh(): InstancedMesh | undefined {
    const mesh = batchGroup.children.find(child => child.userData.isCompactProxy === true);
    assert(mesh === undefined || mesh instanceof InstancedMesh);
    return mesh;
  }

  function requireProxyMesh(): InstancedMesh {
    const mesh = getProxyMesh();
    assert(mesh !== undefined);
    return mesh;
  }

  function addInstances(treeIndices: number[]): AddedBatchInstances {
    const instances = addBatchInstances(batchBuffer, treeIndices);
    setModelRenderLayers(batchBuffer.mesh, styledTreeIndexSets);
    manager.onInstancesAdded(batchBuffer, batchBuffer.buffer.getRangeForBatchId(instances.batchId));
    return instances;
  }

  function removeInstances(instances: AddedBatchInstances): void {
    manager.onBeforeInstancesRemoved(batchBuffer, batchBuffer.buffer.getRangeForBatchId(instances.batchId));
    removeBatchInstances(batchBuffer, instances);
    setModelRenderLayers(batchBuffer.mesh, styledTreeIndexSets);
  }

  function setVisibleTreeIndices(treeIndices: number[]): void {
    styledTreeIndexSets.visible.clear();
    treeIndices.forEach(treeIndex => styledTreeIndexSets.visible.add(treeIndex));
    visibleNodesVersion++;
  }

  function updateAfterStylingChange(): void {
    setModelRenderLayers(batchBuffer.mesh, styledTreeIndexSets);
    manager.update([batchBuffer]);
  }

  describe('update()', () => {
    test('activates a proxy for a batch where at most half of the instances are visible', () => {
      setVisibleTreeIndices([2, 4]);
      addInstances([1, 2, 3, 4]);

      updateAfterStylingChange();

      expect(manager.isProxyActive(batchBuffer)).toBe(true);
      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 4]);
      expect(requireProxyMesh().layers.isEnabled(RenderLayer.Back)).toBe(true);
      expect(requireProxyMesh().layers.mask).toBe(batchBuffer.mesh.layers.mask);
    });

    test('does not change the batch mesh', () => {
      addInstances([1, 2, 3, 4, 5]);
      const { visible, count } = batchBuffer.mesh;
      const layerMask = batchBuffer.mesh.layers.mask;

      manager.update([batchBuffer]);

      expect(manager.isProxyActive(batchBuffer)).toBe(true);
      expect(batchBuffer.mesh.layers.mask).toBe(layerMask);
      expect(batchBuffer.mesh.visible).toBe(visible);
      expect(batchBuffer.mesh.count).toBe(count);
    });

    test('makes no proxy for a batch where more than half of the instances are visible', () => {
      setVisibleTreeIndices([2, 3, 4]);
      addInstances([1, 2, 3, 4]);

      updateAfterStylingChange();

      expect(manager.isProxyActive(batchBuffer)).toBe(false);
      expect(getProxyMesh()).toBeUndefined();
    });

    test('makes no proxy for a batch without visible instances', () => {
      addInstances([1, 3, 4, 5]);

      updateAfterStylingChange();

      expect(manager.isProxyActive(batchBuffer)).toBe(false);
      expect(getProxyMesh()).toBeUndefined();
    });

    test('rebuilds the proxy when the visible nodes have changed', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();

      setVisibleTreeIndices([2, 3]);
      updateAfterStylingChange();

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 3]);
      expect(manager.isProxyActive(batchBuffer)).toBe(true);
    });

    test('removes the proxy and disposes its geometry when no instance is visible anymore', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();
      const disposeProxyGeometry = vi.spyOn(requireProxyMesh().geometry, 'dispose');

      setVisibleTreeIndices([]);
      updateAfterStylingChange();

      expect(getProxyMesh()).toBeUndefined();
      expect(disposeProxyGeometry).toHaveBeenCalledTimes(1);
      expect(manager.isProxyActive(batchBuffer)).toBe(false);
    });

    test('does not upload the proxy again when the visible nodes are unchanged', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();
      const proxyMesh = requireProxyMesh();
      const treeIndices = proxyMesh.geometry.getAttribute('a_treeIndex');
      assert(treeIndices instanceof InterleavedBufferAttribute);
      const uploadVersion = treeIndices.data.version;

      updateAfterStylingChange();

      expect(requireProxyMesh()).toBe(proxyMesh);
      expect(treeIndices.data.version).toBe(uploadVersion);
      expect(manager.isProxyActive(batchBuffer)).toBe(true);
    });

    test('gives the proxy the render layers of its batch when only the styling of visible nodes has changed', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();
      expect(requireProxyMesh().layers.isEnabled(RenderLayer.Ghost)).toBe(false);

      styledTreeIndexSets.ghost.add(2);
      updateAfterStylingChange();

      expect(requireProxyMesh().layers.mask).toBe(batchBuffer.mesh.layers.mask);
      expect(requireProxyMesh().layers.isEnabled(RenderLayer.Ghost)).toBe(true);
    });

    test('rebuilds a batch with a pending rebuild, also when the visible nodes are unchanged', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();
      addInstances([2, 9, 10, 11]);

      updateAfterStylingChange();

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 2]);
      expect(manager.isProxyActive(batchBuffer)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('onInstancesAdded()', () => {
    test('makes no proxy right away', () => {
      addInstances([1, 2, 3, 4, 5]);

      expect(manager.isProxyActive(batchBuffer)).toBe(false);
      expect(getProxyMesh()).toBeUndefined();
    });

    test('deactivates the proxy until it is rebuilt after a delay when visible instances were added', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();

      addInstances([2, 9, 10, 11]);

      expect(manager.isProxyActive(batchBuffer)).toBe(false);
      expect(requireProxyMesh().layers.mask).toBe(0);

      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(manager.isProxyActive(batchBuffer)).toBe(true);
      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 2]);
      expect(requireProxyMesh().layers.isEnabled(RenderLayer.Back)).toBe(true);
      expect(onDeferredRebuild).toHaveBeenCalledTimes(1);
    });

    test('keeps the proxy active when only hidden instances were added', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();

      addInstances([6, 7, 8]);

      expect(manager.isProxyActive(batchBuffer)).toBe(true);

      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);
      expect(onDeferredRebuild).not.toHaveBeenCalled();
    });

    test('rebuilds once after many additions in one pass', () => {
      for (let i = 0; i < 10; i++) {
        addInstances([2, 50 + i, 70 + i]);
      }

      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(requireProxyMesh().count).toBe(10);
      expect(onDeferredRebuild).toHaveBeenCalledTimes(1);
    });

    test('classifies instances with the current visible nodes, also before update() is called', () => {
      addInstances([1, 2, 3, 4, 5]);
      updateAfterStylingChange();

      styledTreeIndexSets.visible.add(9);
      visibleNodesVersion++;
      addInstances([9, 10, 11, 12]);
      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 9]);
    });
  });

  describe('onBeforeInstancesRemoved()', () => {
    test('deactivates the proxy until it is rebuilt after a delay when visible instances are removed', () => {
      addInstances([1, 2, 3, 4]);
      const removed = addInstances([2, 6, 7, 8]);
      updateAfterStylingChange();

      removeInstances(removed);

      expect(manager.isProxyActive(batchBuffer)).toBe(false);
      expect(requireProxyMesh().layers.mask).toBe(0);
      expect(onDeferredRebuild).not.toHaveBeenCalled();

      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(manager.isProxyActive(batchBuffer)).toBe(true);
      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);
      expect(onDeferredRebuild).toHaveBeenCalledTimes(1);
    });

    test('keeps the proxy active when only hidden instances are removed', () => {
      addInstances([1, 2, 3, 4, 5]);
      const removed = addInstances([6, 7, 8]);
      updateAfterStylingChange();

      removeInstances(removed);

      expect(manager.isProxyActive(batchBuffer)).toBe(true);

      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);
      expect(onDeferredRebuild).not.toHaveBeenCalled();
    });

    test('removes the proxy when the last visible instances are removed', () => {
      addInstances([1, 3, 4, 5]);
      const removed = addInstances([2, 6, 7, 8]);
      updateAfterStylingChange();

      removeInstances(removed);
      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getProxyMesh()).toBeUndefined();
      expect(manager.isProxyActive(batchBuffer)).toBe(false);
    });
  });

  test('removeBatch() removes the proxy of the batch and its pending rebuild', () => {
    addInstances([1, 2, 3, 4, 5]);
    updateAfterStylingChange();
    addInstances([2, 9, 10, 11]);
    const disposeProxyGeometry = vi.spyOn(requireProxyMesh().geometry, 'dispose');

    manager.removeBatch(batchBuffer);
    vi.advanceTimersByTime(REBUILD_DELAY_MS);

    expect(getProxyMesh()).toBeUndefined();
    expect(disposeProxyGeometry).toHaveBeenCalledTimes(1);
    expect(manager.isProxyActive(batchBuffer)).toBe(false);
  });

  test('dispose() removes all proxies and cancels pending rebuilds', () => {
    addInstances([1, 2, 3, 4, 5]);
    updateAfterStylingChange();
    addInstances([2, 9, 10, 11]);
    const disposeProxyGeometry = vi.spyOn(requireProxyMesh().geometry, 'dispose');

    manager.dispose();
    vi.advanceTimersByTime(REBUILD_DELAY_MS);

    expect(getProxyMesh()).toBeUndefined();
    expect(disposeProxyGeometry).toHaveBeenCalledTimes(1);
    expect(onDeferredRebuild).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('without a visible nodes version, update() always rebuilds the proxies', () => {
    manager = new CompactProxyManager(batchGroup, styledTreeIndexSets.visible);
    addInstances([1, 2, 3, 4, 5]);
    updateAfterStylingChange();

    styledTreeIndexSets.visible.add(3);
    updateAfterStylingChange();

    expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 3]);
  });
});
