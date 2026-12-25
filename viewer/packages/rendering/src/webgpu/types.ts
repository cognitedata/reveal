/*!
 * Copyright 2026 Cognite AS
 */

import type { BufferGeometry, Points } from 'three';
import type { PointCloudMaterial } from '../pointcloud-rendering';

/**
 * The graphics API used to draw point clouds. CAD models, 360 images and custom objects
 * are always drawn with WebGL2.
 * @beta
 */
export type PointCloudBackend = 'webgl2' | 'webgpu';

/**
 * What was drawn with WebGPU in the last frame.
 */
export type WebGpuPointCloudStatistics = {
  drawCalls: number;
  points: number;
  /** Points drawn as triangles, counted by the GPU. From an earlier frame until the GPU has finished. */
  triangles: number;
  vertices: number;
  /** Points handled by the compute shader without drawing triangles. Counted like `triangles`. */
  computePoints: number;
  /** Size of the point data held in GPU memory, including lists used for drawing it. */
  pointBufferBytes: number;
  /** Undefined until the first measurement completes, or if the GPU does not support timing. */
  gpuTimeMs: number | undefined;
};

/**
 * An octree node of a point cloud.
 */
export type PointCloudPoints = Points<BufferGeometry, PointCloudMaterial> & { userData: { level: number } };
