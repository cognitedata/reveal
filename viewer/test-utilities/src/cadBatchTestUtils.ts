/*!
 * Copyright 2026 Cognite AS
 */

import {
  BufferAttribute,
  BufferGeometry,
  InstancedInterleavedBuffer,
  InstancedMesh,
  InterleavedBufferAttribute,
  MeshBasicMaterial
} from 'three';
import { decrementOrDeleteIndex, DynamicDefragmentedBuffer, incrementOrInsertIndex } from '../../packages/utilities';
import { assert } from '../../packages/utilities/src/assert';
import type { BatchBuffer } from '../../packages/cad-model/src/batching/types';

const FLOATS_PER_INSTANCE = 3;
const TREE_INDEX_OFFSET = 2;
const BUFFER_BYTE_SIZE = 1024;

/**
 * Instances added to a batch in one go. batchId gives their current place in the buffer of the batch through
 * getRangeForBatchId().
 */
export type AddedBatchInstances = {
  batchId: number;
  treeIndices: number[];
};

/**
 * Creates an empty batch whose instances have two float attributes followed by the tree index. Its buffer has
 * room for 85 instances; adding more reallocates it, which this batch does not support.
 */
export function createBatchBuffer(): BatchBuffer {
  const buffer = new DynamicDefragmentedBuffer(BUFFER_BYTE_SIZE, Uint8Array);
  const instanceData = new InstancedInterleavedBuffer(new Float32Array(buffer.bufferView.buffer), FLOATS_PER_INSTANCE);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 1, 2]), 3));
  geometry.setIndex([0]);
  geometry.setAttribute('attribute1', new InterleavedBufferAttribute(instanceData, 1, 0));
  geometry.setAttribute('attribute2', new InterleavedBufferAttribute(instanceData, 1, 1));
  geometry.setAttribute('a_treeIndex', new InterleavedBufferAttribute(instanceData, 1, TREE_INDEX_OFFSET));

  const mesh = new InstancedMesh(geometry, new MeshBasicMaterial(), 0);
  mesh.layers.disableAll();
  mesh.userData.treeIndices = new Map<number, number>();
  return { mesh, buffer };
}

/**
 * Adds one instance per tree index to the end of a batch, as when a sector is added to it.
 */
export function addBatchInstances(batchBuffer: BatchBuffer, treeIndices: number[]): AddedBatchInstances {
  const instanceData = new Float32Array(FLOATS_PER_INSTANCE * treeIndices.length);
  treeIndices.forEach((treeIndex, i) => {
    instanceData[i * FLOATS_PER_INSTANCE + TREE_INDEX_OFFSET] = treeIndex;
    incrementOrInsertIndex(batchBuffer.mesh.userData.treeIndices, treeIndex);
  });

  const { batchId, bufferIsReallocated } = batchBuffer.buffer.add(new Uint8Array(instanceData.buffer));
  assert(!bufferIsReallocated, 'The test batch does not support reallocation');
  batchBuffer.mesh.count += treeIndices.length;
  return { batchId, treeIndices };
}

/**
 * Removes instances that were added with addBatchInstances, as when a sector is removed from the batch.
 */
export function removeBatchInstances(batchBuffer: BatchBuffer, instances: AddedBatchInstances): void {
  instances.treeIndices.forEach(treeIndex => decrementOrDeleteIndex(batchBuffer.mesh.userData.treeIndices, treeIndex));
  batchBuffer.buffer.remove(instances.batchId);
  batchBuffer.mesh.count -= instances.treeIndices.length;
}

/**
 * Returns the tree index of every instance in a mesh.
 */
export function getInstanceTreeIndices(mesh: InstancedMesh): number[] {
  const treeIndices = mesh.geometry.getAttribute('a_treeIndex');
  return Array.from({ length: mesh.count }, (_, i) => treeIndices.getX(i));
}
