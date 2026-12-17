/*!
 * Copyright 2026 Cognite AS
 */

import type { InstancedMesh } from 'three';
import type { DynamicDefragmentedBuffer } from '@reveal/utilities';

/**
 * Structure containing the DefragmentedBuffer (where the data is actually stored), and the mesh
 * which uses this buffer.
 */
export type BatchBuffer = {
  mesh: InstancedMesh;
  buffer: DynamicDefragmentedBuffer<Uint8Array<ArrayBuffer>>;
};

/**
 * A range of bytes in the buffer of a batch.
 */
export type ByteRange = {
  byteOffset: number;
  byteCount: number;
};
