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
    manager = new CompactProxyManager(batchGroup, styledTreeIndexSets, {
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
    manager.onInstancesAdded(batchBuffer, batchBuffer.buffer.getRangeForBatchId(instances.batchId));
    return instances;
  }

  function removeInstances(instances: AddedBatchInstances): void {
    manager.onBeforeInstancesRemoved(batchBuffer, batchBuffer.buffer.getRangeForBatchId(instances.batchId));
    removeBatchInstances(batchBuffer, instances);
  }

  function setVisibleTreeIndices(treeIndices: number[]): void {
    styledTreeIndexSets.visible.clear();
    treeIndices.forEach(treeIndex => styledTreeIndexSets.visible.add(treeIndex));
    visibleNodesVersion++;
  }

  describe('update()', () => {
    test('draws a batch where at most half of the instances are visible through a proxy', () => {
      setVisibleTreeIndices([2, 4]);
      addInstances([1, 2, 3, 4]);

      manager.update([batchBuffer]);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 4]);
      expect(requireProxyMesh().layers.isEnabled(RenderLayer.Back)).toBe(true);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });

    test('draws a batch where more than half of the instances are visible by its own mesh', () => {
      setVisibleTreeIndices([2, 3, 4]);
      addInstances([1, 2, 3, 4]);

      manager.update([batchBuffer]);

      expect(getProxyMesh()).toBeUndefined();
      expect(batchBuffer.mesh.layers.isEnabled(RenderLayer.Back)).toBe(true);
    });

    test('draws nothing for a batch without visible instances', () => {
      addInstances([1, 3, 4, 5]);

      manager.update([batchBuffer]);

      expect(getProxyMesh()).toBeUndefined();
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });

    test('rebuilds the proxy when the visible nodes have changed', () => {
      addInstances([1, 2, 3, 4, 5]);
      manager.update([batchBuffer]);

      setVisibleTreeIndices([2, 3]);
      manager.update([batchBuffer]);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 3]);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });

    test('removes the proxy and disposes its geometry when no instance is visible anymore', () => {
      addInstances([1, 2, 3, 4, 5]);
      manager.update([batchBuffer]);
      const disposeProxyGeometry = vi.spyOn(requireProxyMesh().geometry, 'dispose');

      setVisibleTreeIndices([]);
      manager.update([batchBuffer]);

      expect(getProxyMesh()).toBeUndefined();
      expect(disposeProxyGeometry).toHaveBeenCalledTimes(1);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });

    test('does not upload the proxy again when the visible nodes are unchanged', () => {
      addInstances([1, 2, 3, 4, 5]);
      manager.update([batchBuffer]);
      const proxyMesh = requireProxyMesh();
      const treeIndices = proxyMesh.geometry.getAttribute('a_treeIndex');
      assert(treeIndices instanceof InterleavedBufferAttribute);
      const uploadVersion = treeIndices.data.version;

      manager.update([batchBuffer]);

      expect(requireProxyMesh()).toBe(proxyMesh);
      expect(treeIndices.data.version).toBe(uploadVersion);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });

    test('moves the proxy to the new render layers when only the styling of visible nodes has changed', () => {
      addInstances([1, 2, 3, 4, 5]);
      manager.update([batchBuffer]);
      expect(requireProxyMesh().layers.isEnabled(RenderLayer.Ghost)).toBe(false);

      styledTreeIndexSets.ghost.add(2);
      manager.update([batchBuffer]);

      expect(requireProxyMesh().layers.isEnabled(RenderLayer.Ghost)).toBe(true);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });

    test('does not recompute the layers of the batch mesh when told they are current', () => {
      addInstances([1, 2, 3, 4, 5]);
      setModelRenderLayers(batchBuffer.mesh, styledTreeIndexSets);
      const intersectionSpy = vi.spyOn(styledTreeIndexSets.visible, 'hasIntersectionWithMap');

      manager.update([batchBuffer], { batchLayersAreCurrent: true });

      expect(intersectionSpy).not.toHaveBeenCalled();
      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });

    test('rebuilds a batch with a pending rebuild, also when the visible nodes are unchanged', () => {
      addInstances([1, 2, 3, 4, 5]);
      manager.update([batchBuffer]);
      addInstances([2, 9, 10, 11]);

      manager.update([batchBuffer]);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 2]);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('onInstancesAdded()', () => {
    test('draws added visible instances by the batch mesh right away', () => {
      addInstances([1, 2, 3, 4, 5]);

      expect(batchBuffer.mesh.layers.isEnabled(RenderLayer.Back)).toBe(true);
      expect(getProxyMesh()).toBeUndefined();
    });

    test('rebuilds the proxy after a delay when visible instances were added', () => {
      addInstances([1, 2, 3, 4, 5]);
      manager.update([batchBuffer]);

      addInstances([2, 9, 10, 11]);

      expect(batchBuffer.mesh.layers.mask).not.toBe(0);
      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);

      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 2]);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
      expect(onDeferredRebuild).toHaveBeenCalledTimes(1);
    });

    test('keeps the proxy as it is when only hidden instances were added', () => {
      addInstances([1, 2, 3, 4, 5]);
      manager.update([batchBuffer]);

      addInstances([6, 7, 8]);
      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);
      expect(batchBuffer.mesh.layers.mask).toBe(0);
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
      manager.update([batchBuffer]);

      styledTreeIndexSets.visible.add(9);
      visibleNodesVersion++;
      addInstances([9, 10, 11, 12]);
      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 9]);
    });
  });

  describe('onBeforeInstancesRemoved()', () => {
    test('rebuilds the proxy after a delay when visible instances are removed', () => {
      addInstances([1, 2, 3, 4]);
      const removed = addInstances([2, 6, 7, 8]);
      manager.update([batchBuffer]);

      removeInstances(removed);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 2]);
      expect(onDeferredRebuild).not.toHaveBeenCalled();

      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);
      expect(onDeferredRebuild).toHaveBeenCalledTimes(1);
    });

    test('keeps the proxy as it is when only hidden instances are removed', () => {
      addInstances([1, 2, 3, 4, 5]);
      const removed = addInstances([6, 7, 8]);
      manager.update([batchBuffer]);

      removeInstances(removed);
      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2]);
      expect(onDeferredRebuild).not.toHaveBeenCalled();
    });

    test('removes the proxy when the last visible instances are removed', () => {
      addInstances([1, 3, 4, 5]);
      const removed = addInstances([2, 6, 7, 8]);
      manager.update([batchBuffer]);

      removeInstances(removed);
      vi.advanceTimersByTime(REBUILD_DELAY_MS);

      expect(getProxyMesh()).toBeUndefined();
      expect(batchBuffer.mesh.layers.mask).toBe(0);
    });
  });

  test('removeBatch() removes the proxy of the batch and its pending rebuild', () => {
    addInstances([1, 2, 3, 4, 5]);
    manager.update([batchBuffer]);
    addInstances([2, 9, 10, 11]);
    const disposeProxyGeometry = vi.spyOn(requireProxyMesh().geometry, 'dispose');

    manager.removeBatch(batchBuffer);
    vi.advanceTimersByTime(REBUILD_DELAY_MS);

    expect(getProxyMesh()).toBeUndefined();
    expect(disposeProxyGeometry).toHaveBeenCalledTimes(1);
  });

  test('dispose() removes all proxies and cancels pending rebuilds', () => {
    addInstances([1, 2, 3, 4, 5]);
    manager.update([batchBuffer]);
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
    manager = new CompactProxyManager(batchGroup, styledTreeIndexSets);
    addInstances([1, 2, 3, 4, 5]);
    manager.update([batchBuffer]);

    styledTreeIndexSets.visible.add(3);
    manager.update([batchBuffer]);

    expect(getInstanceTreeIndices(requireProxyMesh())).toEqual([2, 3]);
  });
});
