/*!
 * Copyright 2022 Cognite AS
 */

import { vi } from 'vitest';
import { Potree } from './Potree';
import { EptLoader } from './loading/EptLoader';
import type { MetadataWithSignedFiles, ModelDataProvider, ModelIdentifier } from '@reveal/data-providers';
import { CdfModelIdentifier } from '@reveal/data-providers';
import type { PointCloudMaterialManager } from '@reveal/rendering';
import { MAX_NUM_NODES_LOADING, PointCloudMaterial } from '@reveal/rendering';
import type { EptJson } from './loading/EptJson';
import { createMockEptGeometry } from '../../../../test-utilities/src/createMockEptGeometry';

import { PointCloudEptGeometry } from './geometry/PointCloudEptGeometry';
import { PointCloudEptGeometryNode } from './geometry/PointCloudEptGeometryNode';
import { PointCloudOctree } from './tree/PointCloudOctree';

import type { Vector2, WebGLRenderer } from 'three';
import { PerspectiveCamera, Vector3 } from 'three';
import { It, Mock } from 'moq.ts';
import { mockDMModelIdentifier } from '../../../../test-utilities';

const mockModelDataProvider = new Mock<ModelDataProvider>().object();
const mockMaterialManager = new Mock<PointCloudMaterialManager>()
  .setup(p => p.getModelMaterial(It.IsAny()))
  .returns(new Mock<PointCloudMaterial>().object())
  .object();

const eptJson: EptJson = {
  schema: [
    { name: 'X', type: 'signed', size: 4, scale: 1, offset: 0 },
    { name: 'Y', type: 'signed', size: 4, scale: 1, offset: 0 },
    { name: 'Z', type: 'signed', size: 4, scale: 1, offset: 0 }
  ],
  bounds: [0, 0, 0, 100, 100, 100],
  boundsConforming: [0, 0, 0, 100, 100, 100],
  ticks: 128,
  dataType: 'binary'
};

const mockFileData = new Mock<EptJson>().object();

const mockPreloadedEptData = new Mock<MetadataWithSignedFiles<EptJson>>()
  .setup(p => p.fileData)
  .returns(mockFileData)
  .setup(p => p.signedFiles)
  .returns({ items: [] })
  .object();

describe(Potree.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('Setting and getting point budget works', () => {
    const potreeInstance = new Potree(mockModelDataProvider, mockMaterialManager);

    const budgets = [10_000, 500_000, 2_000_000];

    for (const budget of budgets) {
      potreeInstance.pointBudget = budget;

      expect(potreeInstance.pointBudget).toEqual(budget);
    }
  });

  test('Max nodes loading is set from constant', () => {
    const potreeInstance = new Potree(mockModelDataProvider, mockMaterialManager);

    expect(potreeInstance.maxNumNodesLoading).toEqual(MAX_NUM_NODES_LOADING);
  });

  test('LRU is initialized with point budget', () => {
    const potreeInstance = new Potree(mockModelDataProvider, mockMaterialManager);

    expect(potreeInstance.lru.pointBudget).toBe(potreeInstance.pointBudget);
  });

  test('Changing point budget updates LRU budget', () => {
    const potreeInstance = new Potree(mockModelDataProvider, mockMaterialManager);

    const newBudget = 1_000_000;
    potreeInstance.pointBudget = newBudget;

    expect(potreeInstance.lru.pointBudget).toBe(newBudget);
  });

  test.each<[string, ModelIdentifier, MetadataWithSignedFiles<EptJson> | undefined, 'load' | 'dmsLoad']>([
    ['DM model with preloaded data uses dmsLoad', mockDMModelIdentifier, mockPreloadedEptData, 'dmsLoad'],
    ['DM model without preloaded data uses load', mockDMModelIdentifier, undefined, 'load'],
    ['classic model with preloaded data still uses load', new CdfModelIdentifier(10, 20), mockPreloadedEptData, 'load']
  ])('loadPointCloud(): %s', async (_, modelIdentifier, data, expectedMethod) => {
    const potreeInstance = new Potree(mockModelDataProvider, mockMaterialManager);
    const geometry = createMockEptGeometry();
    const loadSpy = vi.spyOn(EptLoader, 'load').mockResolvedValue(geometry);
    const dmsLoadSpy = vi.spyOn(EptLoader, 'dmsLoad').mockResolvedValue(geometry);

    const octree = await potreeInstance.loadPointCloud(
      'https://base',
      'ept.json',
      [],
      modelIdentifier,
      'https://signed',
      data
    );

    const [usedSpy, unusedSpy] = expectedMethod === 'dmsLoad' ? [dmsLoadSpy, loadSpy] : [loadSpy, dmsLoadSpy];
    expect(usedSpy).toHaveBeenCalledTimes(1);
    expect(unusedSpy).not.toHaveBeenCalled();
    expect(octree.pcoGeometry).toBe(geometry);
  });

  test.each([
    ['loads the root when the point cloud is in view', new Vector3(50, 50, 50), 1],
    ['does not load the root when the point cloud is out of view', new Vector3(50, 50, 1000), 0]
  ])('updatePointClouds() %s', async (_, cameraTarget, expectedLoads) => {
    const potreeInstance = new Potree(mockModelDataProvider, mockMaterialManager);
    const geometry = new PointCloudEptGeometry('https://base/', eptJson, mockModelDataProvider, []);
    geometry.root = new PointCloudEptGeometryNode(
      geometry,
      mockModelDataProvider,
      new CdfModelIdentifier(10, 20),
      { fileData: eptJson },
      undefined
    );
    const loadSpy = vi.spyOn(PointCloudEptGeometryNode.prototype, 'load').mockResolvedValue(undefined);
    const material = new PointCloudMaterial();
    vi.spyOn(material, 'updateMaterial').mockImplementation(() => {});
    const octree = new PointCloudOctree(potreeInstance, geometry, material);

    const camera = new PerspectiveCamera(60, 1, 0.1, 10000);
    camera.position.set(50, 50, 500);
    camera.lookAt(cameraTarget);
    const renderer = {
      getSize: (target: Vector2) => target.set(100, 100),
      getPixelRatio: () => 1
    } as Partial<WebGLRenderer> as WebGLRenderer;

    potreeInstance.updatePointClouds([octree], camera, renderer);

    expect(loadSpy).toHaveBeenCalledTimes(expectedLoads);
    // The throttled update that follows a load must not outlive the mocks
    potreeInstance.shouldLoad = false;
  });
});
