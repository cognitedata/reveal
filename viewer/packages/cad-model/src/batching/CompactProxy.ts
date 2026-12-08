/*!
 * Copyright 2026 Cognite AS
 */

import { BufferAttribute, BufferGeometry, InstancedMesh, InterleavedBufferAttribute, Sphere } from 'three';
import type { TypedArray } from '@reveal/utilities';
import { GeometryBufferUtils } from '../utilities/GeometryBufferUtils';
import type { VisibleTreeIndexLookup } from './VisibleTreeIndexLookup';

/**
 * Instanced mesh holding a copy of only the visible instances of a batch. It is rendered instead of
 * the batch mesh when few of the instances in the batch are visible, so hidden instances are not
 * processed by the GPU.
 */
export class CompactProxy {
  private static readonly MINIMUM_BYTE_SIZE = 1024;

  private readonly _mesh: InstancedMesh;
  private readonly _instanceData: Uint8Array<ArrayBuffer>;

  /**
   * @param batchMesh The mesh of the batch this is a proxy for.
   * @param minimumByteSize The number of bytes of instance data the proxy must have room for.
   */
  constructor(batchMesh: InstancedMesh, minimumByteSize: number) {
    const byteSize = Math.pow(2, Math.ceil(Math.log2(Math.max(minimumByteSize, CompactProxy.MINIMUM_BYTE_SIZE))));
    this._instanceData = new Uint8Array(byteSize);

    const geometry = createOwnedTemplateGeometry(batchMesh.geometry);
    const instanceAttributes = GeometryBufferUtils.getAttributes(batchMesh.geometry, InterleavedBufferAttribute);
    GeometryBufferUtils.setInstanceAttributeDescriptors(instanceAttributes, geometry, this._instanceData.buffer);

    this._mesh = new InstancedMesh(geometry, batchMesh.material, 0);
    this._mesh.name = 'Compact visible instances';
    this._mesh.frustumCulled = false;
    this._mesh.boundingSphere = new Sphere(); // Unused, to avoid a calculated sphere on first render
    this._mesh.onBeforeRender = (...args) => batchMesh.onBeforeRender(...args);
    this._mesh.userData.isCompactProxy = true;
  }

  get mesh(): InstancedMesh {
    return this._mesh;
  }

  /**
   * Returns whether this proxy can be used for the given batch mesh when it needs room for the given
   * number of bytes of instance data.
   */
  public canHold(batchMesh: InstancedMesh, byteSize: number): boolean {
    return this._instanceData.byteLength >= byteSize && this._mesh.material === batchMesh.material;
  }

  /**
   * Replaces the instances of the proxy with the visible instances of a batch.
   * @param batchInstanceData The instance data of the batch.
   * @param batchTreeIndices The tree index attribute of the batch.
   * @param batchInstanceCount The number of instances in the batch.
   * @param visibleLookup Tells which tree indices are visible.
   */
  public setInstances(
    batchInstanceData: Uint8Array,
    batchTreeIndices: InterleavedBufferAttribute,
    batchInstanceCount: number,
    visibleLookup: VisibleTreeIndexLookup
  ): void {
    const treeIndexArray = batchTreeIndices.data.array as TypedArray;
    const treeIndexStride = batchTreeIndices.data.stride;
    const treeIndexOffset = batchTreeIndices.offset;
    const instanceByteSize = treeIndexStride * treeIndexArray.BYTES_PER_ELEMENT;

    const isVisible = (instance: number) =>
      visibleLookup.isVisible(treeIndexArray[instance * treeIndexStride + treeIndexOffset]);

    let instanceCount = 0;
    let instance = 0;
    while (instance < batchInstanceCount) {
      if (!isVisible(instance)) {
        instance++;
        continue;
      }
      // Copy each run of consecutive visible instances with one set() instead of one per instance
      const runStart = instance;
      while (instance < batchInstanceCount && isVisible(instance)) {
        instance++;
      }
      this._instanceData.set(
        batchInstanceData.subarray(runStart * instanceByteSize, instance * instanceByteSize),
        instanceCount * instanceByteSize
      );
      instanceCount += instance - runStart;
    }

    this.markForUpload(instanceCount * instanceByteSize);
    this._mesh.count = instanceCount;
    this._mesh.visible = instanceCount > 0;
  }

  public dispose(): void {
    // Safe to dispose: the proxy owns all its attributes (see createOwnedTemplateGeometry).
    this._mesh.geometry.dispose();
  }

  // Only the part of the instance data that is in use is uploaded, not its whole capacity
  private markForUpload(usedByteSize: number): void {
    GeometryBufferUtils.getAttributes(this._mesh.geometry, InterleavedBufferAttribute).forEach(({ attribute }) => {
      attribute.data.clearUpdateRanges();
      if (usedByteSize > 0) {
        attribute.data.addUpdateRange(0, usedByteSize / (attribute.data.array as TypedArray).BYTES_PER_ELEMENT);
        attribute.data.needsUpdate = true;
      }
    });
  }
}

/**
 * Copies the non-instanced template attributes (and index) of a batch geometry. The batch mesh
 * shares these with geometries it replaced, so a proxy needs its own copies to be safely disposed;
 * template geometries are small (a single primitive), so the copies are cheap.
 */
function createOwnedTemplateGeometry(source: BufferGeometry): BufferGeometry {
  const geometry = new BufferGeometry();
  GeometryBufferUtils.getAttributes(source, BufferAttribute).forEach(({ name, attribute }) => {
    geometry.setAttribute(name, attribute.clone());
  });
  const index = source.getIndex();
  if (index !== null) {
    geometry.setIndex(index.clone());
  }
  return geometry;
}
