/*!
 * Copyright 2022 Cognite AS
 */

import { AdditiveBlending } from 'three';
import type { PointCloudObjectIdMaps } from './pointcloud-rendering/PointCloudObjectIdMaps';
import { PointCloudMaterialManager } from './PointCloudMaterialManager';

describe('PointCloudMaterialManager', () => {
  let materialManager: PointCloudMaterialManager;
  let objectData: PointCloudObjectIdMaps;

  beforeEach(() => {
    materialManager = new PointCloudMaterialManager();
    objectData = { objectToAnnotationIds: new Map<number, number>(), annotationToObjectIds: new Map<number, number>() };
  });

  test('addModelMaterial creates material and sets corresponding value in the map', () => {
    const modelIdentifier = Symbol('model');
    materialManager.addModelMaterial(modelIdentifier, objectData);

    expect(materialManager.getModelMaterial(modelIdentifier)).not.to.be.empty;
  });

  test('removeModelMaterial removes material from the map', () => {
    const modelIdentifier = Symbol('model');
    materialManager.addModelMaterial(modelIdentifier, objectData);

    expect(materialManager.getModelMaterial(modelIdentifier)).not.to.be.empty;

    materialManager.removeModelMaterial(modelIdentifier);

    expect(() => materialManager.getModelMaterial(modelIdentifier)).toThrow();
  });

  test('setModelsMaterialParameters sets material parameters for all models', () => {
    const modelIdentifier1 = Symbol('model');
    const modelIdentifier2 = Symbol('model');

    materialManager.addModelMaterial(modelIdentifier1, objectData);
    materialManager.addModelMaterial(modelIdentifier2, objectData);

    const material1 = materialManager.getModelMaterial(modelIdentifier1);
    const material2 = materialManager.getModelMaterial(modelIdentifier2);

    const materialParameters = { weighted: true, blending: AdditiveBlending };
    materialManager.setModelsMaterialParameters(materialParameters);

    expect(material1.weighted).toBe(materialParameters.weighted);
    expect(material2.weighted).toBe(materialParameters.weighted);

    expect(material1.blending).toBe(materialParameters.blending);
    expect(material2.blending).toBe(materialParameters.blending);
  });

  test('models share one gradient texture that survives removing a single model', () => {
    const modelIdentifier1 = Symbol('model');
    const modelIdentifier2 = Symbol('model');
    materialManager.addModelMaterial(modelIdentifier1, objectData);
    materialManager.addModelMaterial(modelIdentifier2, objectData);
    const texture = materialManager.getModelMaterial(modelIdentifier1).getUniform('gradient');
    const disposeListener = vi.fn();
    texture.addEventListener('dispose', disposeListener);

    expect(materialManager.getModelMaterial(modelIdentifier2).getUniform('gradient')).toBe(texture);

    materialManager.removeModelMaterial(modelIdentifier1);

    expect(disposeListener).not.toHaveBeenCalled();
  });

  test('dispose releases the shared gradient texture and later models get a new one', () => {
    const modelIdentifier = Symbol('model');
    materialManager.addModelMaterial(modelIdentifier, objectData);
    const texture = materialManager.getModelMaterial(modelIdentifier).getUniform('gradient');
    const disposeListener = vi.fn();
    texture.addEventListener('dispose', disposeListener);

    materialManager.dispose();

    expect(disposeListener).toHaveBeenCalledOnce();

    materialManager.addModelMaterial(modelIdentifier, objectData);
    expect(materialManager.getModelMaterial(modelIdentifier).getUniform('gradient')).not.toBe(texture);
  });
});
