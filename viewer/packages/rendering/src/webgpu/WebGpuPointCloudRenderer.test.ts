/*!
 * Copyright 2026 Cognite AS
 */
import type { Camera } from 'three';
import { OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { getDepthElements, reverseDepth } from './WebGpuPointCloudRenderer';

describe.each<[string, Camera]>([
  ['perspective', new PerspectiveCamera(60, 1.5, 0.1, 1000)],
  ['orthographic', new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000)]
])('%s projection', (_, camera) => {
  test('reverseDepth maps near plane to one and far plane to zero', () => {
    const projection = camera.projectionMatrix.clone();
    reverseDepth(projection);

    expect(new Vector3(0, 0, -0.1).applyMatrix4(projection).z).toBeCloseTo(1, 5);
    expect(new Vector3(0, 0, -1000).applyMatrix4(projection).z).toBeCloseTo(0, 5);
  });

  test('getDepthElements gives the same depth as the full matrix', () => {
    const [zz, zw, wz, ww] = getDepthElements(camera.projectionMatrix);
    const z = -12;

    expect((zz * z + zw) / (wz * z + ww)).toBeCloseTo(new Vector3(3, 4, z).applyMatrix4(camera.projectionMatrix).z, 10);
  });
});
