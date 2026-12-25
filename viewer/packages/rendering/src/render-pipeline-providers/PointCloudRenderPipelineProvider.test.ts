/*!
 * Copyright 2026 Cognite AS
 */
import { SceneHandler } from '@reveal/utilities';
import { vi } from 'vitest';
import { PointCloudMaterialManager } from '../PointCloudMaterialManager';
import { defaultRenderOptions } from '../rendering/types';
import { WebGpuPointCloudRenderer } from '../webgpu/WebGpuPointCloudRenderer';
import { PointCloudRenderPipelineProvider } from './PointCloudRenderPipelineProvider';

describe(PointCloudRenderPipelineProvider.name, () => {
  let provider: PointCloudRenderPipelineProvider;

  beforeEach(() => {
    provider = new PointCloudRenderPipelineProvider(
      new SceneHandler(),
      new PointCloudMaterialManager(),
      defaultRenderOptions.pointCloudParameters
    );
  });

  afterEach(() => {
    provider.dispose();
    vi.restoreAllMocks();
  });

  test('uses WebGL2 by default', () => {
    expect(provider.backend).toBe('webgl2');
    expect(provider.needsRedraw).toBe(false);
  });

  test('keeps WebGL2 when WebGPU is not supported', async () => {
    await expect(provider.setBackend('webgpu')).rejects.toThrow('WebGPU is not supported');

    expect(provider.backend).toBe('webgl2');
    expect(provider.needsRedraw).toBe(false);
  });

  test('switches to WebGPU and back', async () => {
    const renderer = mockWebGpuRenderer();

    await provider.setBackend('webgpu');
    expect(provider.backend).toBe('webgpu');
    expect(provider.needsRedraw).toBe(true);

    await provider.setBackend('webgl2');
    expect(provider.backend).toBe('webgl2');
    expect(renderer.dispose).toHaveBeenCalledOnce();
  });

  test('uses the last requested backend when requests overlap', async () => {
    const renderer = mockWebGpuRenderer();

    await Promise.all([provider.setBackend('webgpu'), provider.setBackend('webgl2')]);

    expect(provider.backend).toBe('webgl2');
    expect(renderer.dispose).toHaveBeenCalledOnce();
  });

  test('goes back to WebGL2 when WebGPU fails', async () => {
    const renderer = mockWebGpuRenderer();
    await provider.setBackend('webgpu');

    renderer.onFailure?.();

    expect(provider.backend).toBe('webgl2');
    expect(provider.needsRedraw).toBe(true);
  });
});

function mockWebGpuRenderer(): WebGpuPointCloudRenderer {
  const renderer = {
    dispose: vi.fn(),
    canvas: document.createElement('canvas'),
    onFailure: undefined
  } as unknown as WebGpuPointCloudRenderer;
  vi.spyOn(WebGpuPointCloudRenderer, 'create').mockResolvedValue(renderer);
  return renderer;
}
