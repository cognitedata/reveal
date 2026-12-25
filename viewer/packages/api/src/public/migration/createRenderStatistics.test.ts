/*!
 * Copyright 2026 Cognite AS
 */
import { createRenderStatistics } from './createRenderStatistics';

describe(createRenderStatistics.name, () => {
  const webGlInfo = { render: { calls: 4, points: 10, triangles: 5, lines: 3, frame: 1 } };

  test('counts vertices of points, triangles and lines drawn with WebGL', () => {
    expect(createRenderStatistics('webgl2', webGlInfo, undefined)).toEqual({
      pointCloudBackend: 'webgl2',
      drawCalls: 4,
      points: 10,
      triangles: 5,
      lines: 3,
      vertices: 10 + 3 * 5 + 2 * 3
    });
  });

  test('adds what was drawn with WebGPU', () => {
    const webGpu = {
      drawCalls: 2,
      points: 100,
      triangles: 40,
      vertices: 120,
      computePoints: 60,
      pointBufferBytes: 2400,
      gpuTimeMs: 1.5
    };

    expect(createRenderStatistics('webgpu', webGlInfo, webGpu)).toEqual({
      pointCloudBackend: 'webgpu',
      drawCalls: 6,
      points: 110,
      triangles: 45,
      lines: 3,
      vertices: 31 + 120,
      webGpu: { computePoints: 60, gpuTimeMs: 1.5, pointBufferBytes: 2400 }
    });
  });
});
