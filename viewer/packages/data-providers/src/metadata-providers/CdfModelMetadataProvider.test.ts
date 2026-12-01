/*!
 * Copyright 2021 Cognite AS
 */

import type { CogniteClient, Revision3D, Revisions3DAPI } from '@cognite/sdk';
import { CdfModelIdentifier } from '../model-identifiers/CdfModelIdentifier';
import { CdfModelMetadataProvider } from './CdfModelMetadataProvider';
import { File3dFormat } from '../types';
import { Mock } from 'moq.ts';

describe(CdfModelMetadataProvider.name, () => {
  const baseUrl = 'https://api.cognitedata.com';
  const project = 'my-project';

  let modelIdentifier: CdfModelIdentifier;
  let provider: CdfModelMetadataProvider;
  const mockRetrieve = vi.fn<Revisions3DAPI['retrieve']>();

  const revision: Revision3D = {
    id: 42,
    fileId: 1,
    published: true,
    status: 'Done',
    assetMappingCount: 0,
    createdTime: new Date(0),
    camera: { position: [1, 2, 3], target: [4, 5, 6] }
  };

  beforeEach(async () => {
    modelIdentifier = new CdfModelIdentifier(1337, 42);
    mockRetrieve.mockReset();

    const mockedClient = new Mock<CogniteClient>()
      .setup(c => c.getBaseUrl())
      .returns(baseUrl)
      .setup(c => c.project)
      .returns(project)
      .setup(c => c.revisions3D.retrieve)
      .returns(mockRetrieve)
      .object();

    provider = new CdfModelMetadataProvider(mockedClient);
  });

  test('getModelUri returns correct URL for a valid output', async () => {
    const formatMetadata = { format: File3dFormat.GltfCadModel, version: 9, blobId: 1 };
    const expectedUrl = `${baseUrl}/api/v1/projects/${project}/3d/files/${formatMetadata.blobId}`;

    const uri = await provider.getModelUri(modelIdentifier, formatMetadata);

    expect(uri).toEqual(expectedUrl);
  });

  test('getModelUriForSignedFiles returns correct signed files endpoint URL', async () => {
    const expectedUrl = `${baseUrl}/api/v1/projects/${project}/3d/output/files`;

    const uri = provider.getModelUriForSignedFiles();

    expect(uri).toEqual(expectedUrl);
  });

  test('getModelMatrix and getModelCamera called together share one revisions3D.retrieve request', async () => {
    mockRetrieve.mockResolvedValue(revision);

    const [, camera] = await Promise.all([
      provider.getModelMatrix(modelIdentifier, File3dFormat.EptPointCloud),
      provider.getModelCamera(modelIdentifier)
    ]);

    expect(mockRetrieve).toHaveBeenCalledExactlyOnceWith(1337, 42);
    expect(camera?.position.toArray()).toEqual([1, 2, 3]);
    expect(camera?.target.toArray()).toEqual([4, 5, 6]);
  });

  test('different revisions are retrieved separately', async () => {
    mockRetrieve.mockResolvedValue(revision);

    await Promise.all([
      provider.getModelCamera(modelIdentifier),
      provider.getModelCamera(new CdfModelIdentifier(1337, 43))
    ]);

    expect(mockRetrieve).toHaveBeenCalledTimes(2);
  });

  test('a call after the previous one settled retrieves again, so changed revision data is not stale', async () => {
    mockRetrieve.mockResolvedValue(revision);

    await provider.getModelCamera(modelIdentifier);
    await provider.getModelCamera(modelIdentifier);

    expect(mockRetrieve).toHaveBeenCalledTimes(2);
  });

  test('a failed retrieve is not reused by later calls', async () => {
    mockRetrieve.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(revision);

    await expect(provider.getModelCamera(modelIdentifier)).rejects.toThrow('boom');
    const camera = await provider.getModelCamera(modelIdentifier);

    expect(camera?.position.toArray()).toEqual([1, 2, 3]);
    expect(mockRetrieve).toHaveBeenCalledTimes(2);
  });
});
