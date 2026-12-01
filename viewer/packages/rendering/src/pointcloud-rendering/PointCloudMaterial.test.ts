/*!
 * Copyright 2026 Cognite AS
 */

import { Texture } from 'three';
import { PointCloudMaterial } from './PointCloudMaterial';

describe(PointCloudMaterial.name, () => {
  test('generates and disposes its own gradient texture when none is provided', () => {
    const material = new PointCloudMaterial();
    const texture = material.getUniform('gradient');
    const disposeListener = vi.fn();
    texture.addEventListener('dispose', disposeListener);

    material.dispose();

    expect(disposeListener).toHaveBeenCalledOnce();
  });

  test('uses a provided gradient texture without disposing it', () => {
    const sharedTexture = new Texture();
    const disposeListener = vi.fn();
    sharedTexture.addEventListener('dispose', disposeListener);

    const material = new PointCloudMaterial({ gradientTexture: sharedTexture });
    expect(material.getUniform('gradient')).toBe(sharedTexture);

    material.dispose();

    expect(disposeListener).not.toHaveBeenCalled();
  });
});
