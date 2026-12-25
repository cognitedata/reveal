/*!
 * Copyright 2026 Cognite AS
 */

import type { WebGLInfo } from 'three';
import type { PointCloudBackend, WebGpuPointCloudStatistics } from '@reveal/rendering';
import type { RenderStatistics } from './types';

/**
 * Adds up what was drawn with WebGL and WebGPU in a frame.
 * @param pointCloudBackend The graphics API used for point clouds.
 * @param webGlInfo What was drawn with WebGL.
 * @param webGpu What was drawn with WebGPU, or undefined if it was not used.
 */
export function createRenderStatistics(
  pointCloudBackend: PointCloudBackend,
  webGlInfo: Pick<WebGLInfo, 'render'>,
  webGpu: WebGpuPointCloudStatistics | undefined
): RenderStatistics {
  const { calls, points, triangles, lines } = webGlInfo.render;
  const webGlVertices = points + 3 * triangles + 2 * lines;

  if (webGpu === undefined) {
    return { pointCloudBackend, drawCalls: calls, points, triangles, lines, vertices: webGlVertices };
  }

  return {
    pointCloudBackend,
    drawCalls: calls + webGpu.drawCalls,
    points: points + webGpu.points,
    triangles: triangles + webGpu.triangles,
    lines,
    vertices: webGlVertices + webGpu.vertices,
    webGpu: {
      computePoints: webGpu.computePoints,
      gpuTimeMs: webGpu.gpuTimeMs,
      pointBufferBytes: webGpu.pointBufferBytes
    }
  };
}
