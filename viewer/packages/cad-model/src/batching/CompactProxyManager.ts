/*!
 * Copyright 2026 Cognite AS
 */

import type { Group, InstancedMesh } from 'three';
import { InterleavedBufferAttribute, Object3D } from 'three';
import type { StyledTreeIndexSets } from '@reveal/rendering';
import { setModelRenderLayers } from '@reveal/rendering';
import type { TypedArray } from '@reveal/utilities';
import { incrementOrInsertIndex } from '@reveal/utilities';
import { assert } from '@reveal/utilities/assert';
import { CompactProxy } from './CompactProxy';
import type { BatchBuffer, ByteRange } from './types';
import { VisibleTreeIndexLookup } from './VisibleTreeIndexLookup';

/**
 * Hooks to the owner of the batches.
 */
export type CompactProxyHooks = {
  /**
   * Called when compact proxies have been rebuilt outside a call from the owner (the deferred
   * rebuild after sectors are added or removed), so the owner can request a redraw.
   */
  onDeferredRebuild?: () => void;
  /**
   * Returns a number that changes whenever the set of visible nodes changes. Used to detect that the
   * cached lookup of visible nodes is outdated, and to skip rebuilding compact proxies when a
   * styling change keeps the visible nodes as they are.
   */
  getVisibleNodesVersion?: () => number;
};

/**
 * Decides how each batch is drawn. A batch where at most half of the instances are visible is drawn
 * through a {@link CompactProxy} holding only the visible instances, and all other batches by their
 * own mesh. This manager therefore owns the render layers of the batch meshes and of the proxies.
 *
 * Proxies are rebuilt when the visible nodes change, and a short while after instances have been
 * added to or removed from a batch.
 */
export class CompactProxyManager {
  // A batch is drawn through a proxy when at most this share of its instances is visible
  private static readonly MAX_VISIBLE_RATIO = 0.5;
  // Sector loading and unloading adds and removes many sectors in one synchronous pass. Rebuilding
  // inside that pass would rescan large batches once per sector, so rebuilds wait this long instead.
  private static readonly REBUILD_DELAY_MS = 75;

  private readonly _batchGroup: Group;
  private readonly _styledTreeIndexSets: StyledTreeIndexSets;
  private readonly _hooks: CompactProxyHooks;

  private readonly _proxies = new Map<BatchBuffer, CompactProxy>();
  private readonly _batchesPendingRebuild = new Set<BatchBuffer>();
  private _rebuildTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly _visibleLookup: VisibleTreeIndexLookup;
  // Visible nodes version the lookup was last updated with; undefined when it must be updated
  private _visibleLookupVersion: number | undefined;
  // Visible nodes version all proxies were last rebuilt with; undefined forces a full rebuild
  private _proxiesVisibleNodesVersion: number | undefined;

  private readonly _layerMaskScratch = new Object3D();

  /**
   * @param batchGroup The group holding the batch meshes, which the proxy meshes are added to.
   * @param styledTreeIndexSets The styled sets that decide the visibility and render layers of nodes.
   * @param hooks Hooks to the owner of the batches.
   */
  constructor(batchGroup: Group, styledTreeIndexSets: StyledTreeIndexSets, hooks: CompactProxyHooks = {}) {
    this._batchGroup = batchGroup;
    this._styledTreeIndexSets = styledTreeIndexSets;
    this._hooks = hooks;
    this._visibleLookup = new VisibleTreeIndexLookup(styledTreeIndexSets.visible);
  }

  /**
   * Must be called after instances have been added to a batch.
   * @param batchBuffer The batch the instances were added to.
   * @param addedRange Where in the buffer of the batch the added instances are.
   */
  public onInstancesAdded(batchBuffer: BatchBuffer, addedRange: ByteRange): void {
    const addedVisibleTreeIndices = this.collectVisibleTreeIndices(batchBuffer, addedRange);
    // Only the added instances can introduce new render layers, so the whole batch is not rescanned
    // here. Its layers are fully recomputed once per load burst, when the proxy is rebuilt. Until
    // then the batch mesh is drawn as well, so added instances are never missing - only drawn twice.
    if (addedVisibleTreeIndices.size > 0) {
      batchBuffer.mesh.layers.mask |= this.computeRenderLayerMask(addedVisibleTreeIndices);
    }
    this.onBatchContentChanged(batchBuffer, addedVisibleTreeIndices.size > 0);
  }

  /**
   * Must be called before instances are removed from a batch, while they are still in its buffer.
   * @param batchBuffer The batch the instances will be removed from.
   * @param removedRange Where in the buffer of the batch the instances to remove are.
   */
  public onBeforeInstancesRemoved(batchBuffer: BatchBuffer, removedRange: ByteRange): void {
    // Removing instances can only remove render layers, so nothing visible is skipped while the
    // rebuild is pending. A proxy keeps drawing removed visible instances until it is rebuilt.
    this.onBatchContentChanged(batchBuffer, this.hasVisibleInstances(batchBuffer, removedRange));
  }

  /**
   * Updates how the given batches are drawn after node styling has changed. Proxies are fully
   * rebuilt when the visible nodes have changed (or no version hook is given). Otherwise only the
   * render layers are updated, and batches with a pending rebuild are rebuilt now.
   * @param batchBuffers All batches.
   * @param options Update options.
   * @param options.batchLayersAreCurrent Set when the render layers of the batch meshes have just
   * been recomputed by the caller, to avoid computing them a second time.
   */
  public update(batchBuffers: BatchBuffer[], options?: { batchLayersAreCurrent?: boolean }): void {
    const batchLayersAreCurrent = options?.batchLayersAreCurrent ?? false;
    const visibleNodesVersion = this._hooks.getVisibleNodesVersion?.();
    const visibleNodesAreUnchanged =
      visibleNodesVersion !== undefined && visibleNodesVersion === this._proxiesVisibleNodesVersion;

    if (visibleNodesAreUnchanged) {
      batchBuffers.forEach(batchBuffer => this.updateRenderLayers(batchBuffer, batchLayersAreCurrent));
    } else {
      this._visibleLookupVersion = undefined;
      batchBuffers.forEach(batchBuffer => this.rebuildProxy(batchBuffer, batchLayersAreCurrent));
      this._proxiesVisibleNodesVersion = visibleNodesVersion;
    }
    // Every pending rebuild has just been done
    this.cancelPendingRebuilds();
  }

  /**
   * Must be called when a batch is disposed, to remove its proxy.
   */
  public removeBatch(batchBuffer: BatchBuffer): void {
    this._batchesPendingRebuild.delete(batchBuffer);
    this.disposeProxy(batchBuffer);
  }

  public dispose(): void {
    this.cancelPendingRebuilds();
    [...this._proxies.keys()].forEach(batchBuffer => this.disposeProxy(batchBuffer));
  }

  private onBatchContentChanged(batchBuffer: BatchBuffer, changeTouchesVisibleInstances: boolean): void {
    const hasProxy = this._proxies.has(batchBuffer);
    const isPendingRebuild = this._batchesPendingRebuild.has(batchBuffer);

    // The proxy is an independent copy of the visible instances, so it stays exact when only
    // hidden instances are added or removed. The batch mesh then remains disabled.
    const proxyIsStillExact = hasProxy && !isPendingRebuild && !changeTouchesVisibleInstances;
    if (proxyIsStillExact) {
      batchBuffer.mesh.layers.disableAll();
      return;
    }

    // Nothing in the batch was visible, and nothing visible has been added
    const batchIsStillHidden = !hasProxy && batchBuffer.mesh.layers.mask === 0;
    if (batchIsStillHidden) {
      return;
    }

    this.scheduleRebuild(batchBuffer);
  }

  private scheduleRebuild(batchBuffer: BatchBuffer): void {
    this._batchesPendingRebuild.add(batchBuffer);
    this._rebuildTimer ??= setTimeout(() => {
      this._rebuildTimer = undefined;
      const batchBuffers = [...this._batchesPendingRebuild];
      this._batchesPendingRebuild.clear();
      batchBuffers.forEach(pendingBatchBuffer => this.rebuildProxy(pendingBatchBuffer));
      // The frame drawn before this rebuild may show removed instances or draw added ones twice
      this._hooks.onDeferredRebuild?.();
    }, CompactProxyManager.REBUILD_DELAY_MS);
  }

  private cancelPendingRebuilds(): void {
    if (this._rebuildTimer !== undefined) {
      clearTimeout(this._rebuildTimer);
      this._rebuildTimer = undefined;
    }
    this._batchesPendingRebuild.clear();
  }

  // The visible nodes are unchanged since every proxy was last built, so a proxy that is not
  // pending a rebuild still holds the right instances and only needs the new render layers.
  private updateRenderLayers(batchBuffer: BatchBuffer, batchLayersAreCurrent: boolean): void {
    if (this._batchesPendingRebuild.has(batchBuffer)) {
      this.rebuildProxy(batchBuffer, batchLayersAreCurrent);
      return;
    }
    const { mesh } = batchBuffer;
    if (!batchLayersAreCurrent) {
      setModelRenderLayers(mesh, this._styledTreeIndexSets);
    }
    const proxy = this._proxies.get(batchBuffer);
    if (proxy === undefined) {
      return;
    }
    if (mesh.layers.mask === 0) {
      this.disposeProxy(batchBuffer);
      return;
    }
    this.drawThroughProxy(mesh, proxy);
  }

  private rebuildProxy(batchBuffer: BatchBuffer, batchLayersAreCurrent = false): void {
    const { mesh, buffer } = batchBuffer;
    if (!batchLayersAreCurrent) {
      setModelRenderLayers(mesh, this._styledTreeIndexSets);
    }
    // From here on the batch mesh holds the layers it should be drawn in if it gets no proxy
    if (mesh.layers.mask === 0 || mesh.count === 0) {
      this.disposeProxy(batchBuffer);
      return;
    }

    const visibleLookup = this.getVisibleLookup();
    const visibleInstanceCount = countVisibleInstances(mesh, visibleLookup);
    if (visibleInstanceCount > mesh.count * CompactProxyManager.MAX_VISIBLE_RATIO) {
      this.disposeProxy(batchBuffer);
      return;
    }

    const treeIndices = getTreeIndexAttribute(mesh);
    const proxy = this.getOrCreateProxy(batchBuffer, visibleInstanceCount * getInstanceByteSize(treeIndices));
    proxy.setInstances(buffer.bufferView, treeIndices, mesh.count, visibleLookup);
    this.drawThroughProxy(mesh, proxy);
  }

  // Hands the render layers of the batch mesh over to its proxy
  private drawThroughProxy(batchMesh: InstancedMesh, proxy: CompactProxy): void {
    proxy.mesh.layers.mask = batchMesh.layers.mask;
    batchMesh.layers.disableAll();
  }

  private getOrCreateProxy(batchBuffer: BatchBuffer, requiredByteSize: number): CompactProxy {
    const existingProxy = this._proxies.get(batchBuffer);
    if (existingProxy !== undefined && existingProxy.canHold(batchBuffer.mesh, requiredByteSize)) {
      return existingProxy;
    }
    this.disposeProxy(batchBuffer);

    const proxy = new CompactProxy(batchBuffer.mesh, requiredByteSize);
    this._batchGroup.add(proxy.mesh);
    proxy.mesh.updateMatrixWorld(true);
    this._proxies.set(batchBuffer, proxy);
    return proxy;
  }

  // Does not touch the layers of the batch mesh; callers decide how it is drawn afterwards.
  private disposeProxy(batchBuffer: BatchBuffer): void {
    const proxy = this._proxies.get(batchBuffer);
    if (proxy === undefined) {
      return;
    }
    this._batchGroup.remove(proxy.mesh);
    proxy.dispose();
    this._proxies.delete(batchBuffer);
  }

  // The lookup is updated when the visible nodes have changed since it was made, so sectors added or
  // removed between a styling change and the update() call that follows it are classified with the
  // current visibility.
  private getVisibleLookup(): VisibleTreeIndexLookup {
    const version = this._hooks.getVisibleNodesVersion?.() ?? 0;
    if (version !== this._visibleLookupVersion) {
      this._visibleLookup.update();
      this._visibleLookupVersion = version;
    }
    return this._visibleLookup;
  }

  private collectVisibleTreeIndices(batchBuffer: BatchBuffer, range: ByteRange): Map<number, number> {
    const visibleLookup = this.getVisibleLookup();
    const treeIndices = getTreeIndexAttribute(batchBuffer.mesh);
    const { firstInstance, endInstance } = getInstanceRange(treeIndices, range);

    const visibleTreeIndices = new Map<number, number>();
    for (let i = firstInstance; i < endInstance; i++) {
      const treeIndex = treeIndices.getX(i);
      if (visibleLookup.isVisible(treeIndex)) {
        incrementOrInsertIndex(visibleTreeIndices, treeIndex);
      }
    }
    return visibleTreeIndices;
  }

  private hasVisibleInstances(batchBuffer: BatchBuffer, range: ByteRange): boolean {
    const visibleLookup = this.getVisibleLookup();
    const treeIndices = getTreeIndexAttribute(batchBuffer.mesh);
    const { firstInstance, endInstance } = getInstanceRange(treeIndices, range);

    for (let i = firstInstance; i < endInstance; i++) {
      if (visibleLookup.isVisible(treeIndices.getX(i))) {
        return true;
      }
    }
    return false;
  }

  private computeRenderLayerMask(treeIndices: Map<number, number>): number {
    const scratch = this._layerMaskScratch;
    scratch.userData.treeIndices = treeIndices;
    setModelRenderLayers(scratch, this._styledTreeIndexSets);
    scratch.userData.treeIndices = undefined;
    return scratch.layers.mask;
  }
}

function countVisibleInstances(batchMesh: InstancedMesh, visibleLookup: VisibleTreeIndexLookup): number {
  const instanceCountByTreeIndex = batchMesh.userData.treeIndices as Map<number, number>;
  let visibleInstanceCount = 0;
  for (const [treeIndex, instanceCount] of instanceCountByTreeIndex) {
    if (visibleLookup.isVisible(treeIndex)) {
      visibleInstanceCount += instanceCount;
    }
  }
  return visibleInstanceCount;
}

function getTreeIndexAttribute(batchMesh: InstancedMesh): InterleavedBufferAttribute {
  const treeIndices = batchMesh.geometry.getAttribute('a_treeIndex');
  assert(treeIndices instanceof InterleavedBufferAttribute);
  return treeIndices;
}

function getInstanceByteSize(treeIndices: InterleavedBufferAttribute): number {
  return treeIndices.data.stride * (treeIndices.data.array as TypedArray).BYTES_PER_ELEMENT;
}

function getInstanceRange(
  treeIndices: InterleavedBufferAttribute,
  range: ByteRange
): { firstInstance: number; endInstance: number } {
  const instanceByteSize = getInstanceByteSize(treeIndices);
  return {
    firstInstance: range.byteOffset / instanceByteSize,
    endInstance: (range.byteOffset + range.byteCount) / instanceByteSize
  };
}
