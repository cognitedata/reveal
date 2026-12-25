/*!
 * Copyright 2026 Cognite AS
 */

import { vi } from 'vitest';
import { EptLoader } from './EptLoader';
import { PointCloudEptGeometryNode } from '../geometry/PointCloudEptGeometryNode';
import type { MetadataWithSignedFiles, ModelDataProvider } from '@reveal/data-providers';
import { CdfModelIdentifier } from '@reveal/data-providers';
import type { EptJson } from './EptJson';
import { createMockModelDataProvider, mockDMModelIdentifier } from '../../../../../test-utilities';

const eptJson: EptJson = {
  schema: [
    { name: 'X', type: 'signed', size: 4, scale: 1, offset: 0 },
    { name: 'Y', type: 'signed', size: 4, scale: 1, offset: 0 },
    { name: 'Z', type: 'signed', size: 4, scale: 1, offset: 0 }
  ],
  bounds: [0, 0, 0, 100, 100, 100],
  boundsConforming: [0, 0, 0, 100, 100, 100],
  ticks: 1,
  dataType: 'binary'
};

describe(EptLoader.name, () => {
  beforeEach(() => {
    vi.spyOn(PointCloudEptGeometryNode.prototype, 'load').mockResolvedValue(undefined);
    vi.spyOn(PointCloudEptGeometryNode.prototype, 'loadHierarchy').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each(['load', 'dmsLoad'] as const)('%s()', method => {
    const loadGeometry = () => {
      const dataProvider = createMockModelDataProvider({
        getJsonFile: vi.fn(async () => eptJson) as ModelDataProvider['getJsonFile']
      });
      return method === 'load'
        ? EptLoader.load('https://example.com/model', 'ept.json', dataProvider, new CdfModelIdentifier(10, 20), [])
        : EptLoader.dmsLoad('https://signed.example.com', dataProvider, [], mockDMModelIdentifier, {
            signedFiles: { items: [] },
            fileData: eptJson
          });
    };

    test('loads the hierarchy but leaves the points to when the model is in view', async () => {
      await loadGeometry();
      expect(PointCloudEptGeometryNode.prototype.loadHierarchy).toHaveBeenCalledTimes(1);
      expect(PointCloudEptGeometryNode.prototype.load).not.toHaveBeenCalled();
    });

    test('rejects when the hierarchy cannot be loaded', async () => {
      vi.mocked(PointCloudEptGeometryNode.prototype.loadHierarchy).mockRejectedValue(new Error('no hierarchy'));
      await expect(loadGeometry()).rejects.toThrow('no hierarchy');
    });
  });

  test('load() fetches ept.json from baseUrl and builds root node without signed files', async () => {
    const dataProvider = createMockModelDataProvider({
      getJsonFile: vi.fn(async () => eptJson) as ModelDataProvider['getJsonFile']
    });

    const geometry = await EptLoader.load(
      'https://example.com/model',
      'ept.json',
      dataProvider,
      new CdfModelIdentifier(10, 20),
      []
    );

    expect(dataProvider.getJsonFile).toHaveBeenCalledWith('https://example.com/model', 'ept.json');
    expect(geometry.url).toBe('https://example.com/model/');
    expect(geometry.root).toBeInstanceOf(PointCloudEptGeometryNode);
    expect(geometry.root?.signedUrl).toBeUndefined();
    expect(geometry.root?.signedFilesBaseUrl).toBeUndefined();
  });

  test('dmsLoad() builds geometry from preloaded data and resolves signedUrl without fetching JSON', async () => {
    const dataProvider = createMockModelDataProvider();
    const preloadedData: MetadataWithSignedFiles<EptJson> = {
      signedFiles: {
        items: [{ fileName: '0-0-0-0.bin', signedUrl: 'https://cognite.example.com/0-0-0-0.bin', subPath: '' }]
      },
      fileData: eptJson
    };

    const geometry = await EptLoader.dmsLoad(
      'https://signed.example.com',
      dataProvider,
      [],
      mockDMModelIdentifier,
      preloadedData
    );

    expect(dataProvider.getJsonFile).not.toHaveBeenCalled();
    expect(geometry.url).toBe('https://signed.example.com/');
    expect(geometry.root?.signedUrl).toBe('https://cognite.example.com/0-0-0-0.bin');
    expect(geometry.root?.signedFilesBaseUrl).toBe('https://signed.example.com');
  });
});
