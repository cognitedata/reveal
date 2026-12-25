/*!
 * Copyright 2026 Cognite AS
 */

import { vi } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import { PointCloudMetadataRepository } from './PointCloudMetadataRepository';
import type {
  BlobOutputMetadata,
  ModelDataProvider,
  ModelMetadataProvider,
  SignedFileItem
} from '@reveal/data-providers';
import { CdfModelIdentifier, DMModelIdentifier, File3dFormat } from '@reveal/data-providers';
import type { EptJson } from './potree-three-loader/loading/EptJson';

const minimalEptJson: EptJson = {
  schema: [
    { name: 'X', type: 'float', size: 8, scale: 1, offset: 0 },
    { name: 'Y', type: 'float', size: 8, scale: 1, offset: 0 },
    { name: 'Z', type: 'float', size: 8, scale: 1, offset: 0 }
  ],
  bounds: [0, 0, 0, 100, 100, 100],
  boundsConforming: [0, 0, 0, 100, 100, 100],
  ticks: 128,
  dataType: 'binary'
};

const eptOutput: BlobOutputMetadata = { blobId: 1, format: File3dFormat.EptPointCloud, version: 1 };

const dmIdentifier = new DMModelIdentifier({
  modelId: 1,
  revisionId: 2,
  revisionExternalId: 'ext-id',
  revisionSpace: 'my-space'
});

const eptJsonItem: SignedFileItem = {
  signedUrl: 'https://cdn.example.com/ept.json',
  fileName: 'ept.json',
  subPath: ''
};
const rootHierarchyItem: SignedFileItem = {
  signedUrl: 'https://cdn.example.com/ept-hierarchy/0-0-0-0.json',
  fileName: 'ept-hierarchy/0-0-0-0.json',
  subPath: 'ept-hierarchy'
};
const rootBinaryItem: SignedFileItem = {
  signedUrl: 'https://cdn.example.com/ept-data/0-0-0-0.bin',
  fileName: 'ept-data/0-0-0-0.bin',
  subPath: 'ept-data'
};
const otherBinaryItem: SignedFileItem = {
  signedUrl: 'https://cdn.example.com/ept-data/1-0-0-0.bin',
  fileName: 'ept-data/1-0-0-0.bin',
  subPath: 'ept-data'
};

function createMockedMetadataProvider(signedFilesBaseUrl = ''): ModelMetadataProvider {
  return {
    getModelOutputs: vi.fn<ModelMetadataProvider['getModelOutputs']>(async () => [eptOutput]),
    getModelUri: vi.fn<ModelMetadataProvider['getModelUri']>(async () => 'https://example.com/model'),
    getModelMatrix: vi.fn<ModelMetadataProvider['getModelMatrix']>(async () => new Matrix4()),
    getModelCamera: vi.fn<ModelMetadataProvider['getModelCamera']>(async () => ({
      position: new Vector3(),
      target: new Vector3()
    })),
    getModelUriForSignedFiles: vi.fn<NonNullable<ModelMetadataProvider['getModelUriForSignedFiles']>>(
      () => signedFilesBaseUrl
    )
  };
}

function createDMDataProvider(options: {
  filteredResponses?: Record<string, SignedFileItem[]>;
  fullList?: SignedFileItem[] | { promise: Promise<SignedFileItem[]> } | Error;
}): ModelDataProvider {
  const filtered = options.filteredResponses ?? {};
  return {
    getBinaryFile: vi.fn(async () => new ArrayBuffer(16)),
    getJsonFile: vi.fn(async () => minimalEptJson),
    getFileUrlsForModel: vi.fn(async (_baseUrl: string, _id: unknown, fileNameFilter?: string) => {
      if (fileNameFilter !== undefined) return filtered[fileNameFilter] ?? [];
      const full = options.fullList;
      if (full === undefined) return [];
      if (full instanceof Error) throw full;
      if (Array.isArray(full)) return full;
      return full.promise;
    })
  };
}

describe(PointCloudMetadataRepository.name, () => {
  test('classic model uses getJsonFile and returns empty signedFiles', async () => {
    const dataProvider = createDMDataProvider({});
    const repo = new PointCloudMetadataRepository(createMockedMetadataProvider(), dataProvider);

    const result = await repo.loadData(new CdfModelIdentifier(10, 20));

    expect(dataProvider.getJsonFile).toHaveBeenCalledWith('https://example.com/model', 'ept.json');
    expect(dataProvider.getFileUrlsForModel).not.toHaveBeenCalled();
    expect(result.signedFiles?.items).toEqual([]);
  });

  test('DM model resolves via filtered ept.json and root-hierarchy calls, then streams the full list into signedFiles.items when asked to', async () => {
    const signedFilesBaseUrl = 'https://api.example.com/3d/output/files';
    let releaseFullList!: () => void;
    const fullListPromise = new Promise<SignedFileItem[]>(resolve => {
      releaseFullList = () => resolve([eptJsonItem, rootHierarchyItem, rootBinaryItem, otherBinaryItem]);
    });
    const dataProvider = createDMDataProvider({
      filteredResponses: {
        'ept.json': [eptJsonItem],
        'ept-hierarchy/0-0-0-0.json': [rootHierarchyItem]
      },
      fullList: { promise: fullListPromise }
    });

    const repo = new PointCloudMetadataRepository(
      createMockedMetadataProvider(signedFilesBaseUrl),
      dataProvider,
      'ept.json',
      8,
      4,
      0
    );
    const result = await repo.loadData(dmIdentifier);

    expect(dataProvider.getFileUrlsForModel).toHaveBeenCalledWith(signedFilesBaseUrl, dmIdentifier, 'ept.json');
    expect(dataProvider.getFileUrlsForModel).toHaveBeenCalledWith(
      signedFilesBaseUrl,
      dmIdentifier,
      'ept-hierarchy/0-0-0-0.json'
    );
    await new Promise(resolve => setImmediate(resolve));
    expect(dataProvider.getFileUrlsForModel).not.toHaveBeenCalledWith(signedFilesBaseUrl, dmIdentifier);
    expect(dataProvider.getFileUrlsForModel).not.toHaveBeenCalledWith(
      signedFilesBaseUrl,
      dmIdentifier,
      'ept-data/0-0-0-0.bin'
    );
    expect(dataProvider.getJsonFile).toHaveBeenCalledWith('', eptJsonItem.signedUrl);
    expect(dataProvider.getJsonFile).toHaveBeenCalledWith('', rootHierarchyItem.signedUrl);
    expect(result.signedFiles?.items).toEqual([]);
    expect(result.signedFilesBaseUrl).toBe(signedFilesBaseUrl);

    result.signedFiles?.listAllFiles?.();
    result.signedFiles?.listAllFiles?.();
    releaseFullList();
    await new Promise(resolve => setImmediate(resolve));
    expect(result.signedFiles?.items).toEqual([eptJsonItem, rootHierarchyItem, rootBinaryItem, otherBinaryItem]);
    expect(
      vi.mocked(dataProvider.getFileUrlsForModel!).mock.calls.filter(([, , fileName]) => fileName === undefined)
    ).toHaveLength(1);
  });

  test.each([
    [
      'background full-list fetch fails',
      { fullList: new Error('backend exploded'), filtered: { 'ept.json': [eptJsonItem] } },
      /backend exploded/
    ],
    [
      'root hierarchy signed URL is not listed',
      { fullList: [] as SignedFileItem[], filtered: { 'ept.json': [eptJsonItem] } },
      undefined
    ]
  ])('DM model still returns metadata when %s', async (_label, options, expectedWarnPattern) => {
    const signedFilesBaseUrl = 'https://api.example.com/3d/output/files';
    const dataProvider = createDMDataProvider({
      filteredResponses: options.filtered,
      fullList: options.fullList
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const repo = new PointCloudMetadataRepository(
      createMockedMetadataProvider(signedFilesBaseUrl),
      dataProvider,
      'ept.json',
      8,
      4,
      0
    );
    const result = await repo.loadData(dmIdentifier);
    result.signedFiles?.listAllFiles?.();
    await new Promise(resolve => setImmediate(resolve));

    expect(result.signedFiles?.items).toEqual([]);
    if (expectedWarnPattern) {
      expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(expectedWarnPattern));
    }
    warnSpy.mockRestore();
  });

  test('DM model falls back to base URL fetching when loading via signed files fails', async () => {
    const signedFilesBaseUrl = 'https://api.example.com/3d/output/files';
    const dataProvider: ModelDataProvider = {
      ...createDMDataProvider({}),
      getFileUrlsForModel: vi.fn(async () => {
        throw new Error('signed files endpoint unavailable');
      })
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const repo = new PointCloudMetadataRepository(createMockedMetadataProvider(signedFilesBaseUrl), dataProvider);
    const result = await repo.loadData(dmIdentifier);

    expect(result.signedFilesBaseUrl).toBeUndefined();
    expect(result.signedFiles?.items).toEqual([]);
    expect(result.scene).toEqual(minimalEptJson);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to load point cloud metadata from signed files')
    );

    warnSpy.mockRestore();
  });

  test('limits number of concurrent metadata loads', async () => {
    const maxConcurrentLoads = 2;
    const modelCount = 5;
    const pendingOutputs: Array<() => void> = [];
    const metadataProvider: ModelMetadataProvider = {
      ...createMockedMetadataProvider(),
      getModelOutputs: vi.fn<ModelMetadataProvider['getModelOutputs']>(
        () => new Promise(resolve => pendingOutputs.push(() => resolve([eptOutput])))
      )
    };
    const repo = new PointCloudMetadataRepository(
      metadataProvider,
      createDMDataProvider({}),
      'ept.json',
      maxConcurrentLoads
    );

    const loads = Array.from({ length: modelCount }, (_, i) => repo.loadData(new CdfModelIdentifier(i, i)));

    await vi.waitFor(() => expect(pendingOutputs.length).toBe(maxConcurrentLoads));

    let completedCount = 0;
    while (completedCount < modelCount) {
      await vi.waitFor(() => expect(pendingOutputs.length).toBeGreaterThan(0));
      expect(pendingOutputs.length).toBeLessThanOrEqual(maxConcurrentLoads);
      pendingOutputs.shift()!();
      completedCount++;
      // Let the finished load release its slot and the next queued one start
      await new Promise(resolve => setImmediate(resolve));
    }

    const results = await Promise.all(loads);
    expect(results).toHaveLength(modelCount);
    expect(metadataProvider.getModelOutputs).toHaveBeenCalledTimes(modelCount);
  });

  test('limits concurrent background signed-file listings without blocking metadata loads', async () => {
    const maxConcurrentListings = 2;
    const modelCount = 5;
    const signedFilesBaseUrl = 'https://api.example.com/3d/output/files';
    const pendingListings: Array<() => void> = [];
    const dataProvider: ModelDataProvider = {
      ...createDMDataProvider({}),
      getFileUrlsForModel: vi.fn(async (_baseUrl: string, _id: unknown, fileNameFilter?: string) => {
        if (fileNameFilter === 'ept.json') return [eptJsonItem];
        if (fileNameFilter !== undefined) return [];
        return new Promise<SignedFileItem[]>(resolve => pendingListings.push(() => resolve([rootBinaryItem])));
      })
    };
    const repo = new PointCloudMetadataRepository(
      createMockedMetadataProvider(signedFilesBaseUrl),
      dataProvider,
      'ept.json',
      modelCount,
      maxConcurrentListings,
      0
    );

    const results = await Promise.all(
      Array.from({ length: modelCount }, (_, i) =>
        repo.loadData(
          new DMModelIdentifier({
            modelId: i,
            revisionId: i,
            revisionExternalId: `ext-${i}`,
            revisionSpace: 'my-space'
          })
        )
      )
    );

    results.forEach(result => result.signedFiles?.listAllFiles?.());

    // Every model's metadata is loaded while only the capped number of listings has started.
    expect(results).toHaveLength(modelCount);
    await vi.waitFor(() => expect(pendingListings.length).toBe(maxConcurrentListings));

    let releasedCount = 0;
    while (releasedCount < modelCount) {
      await vi.waitFor(() => expect(pendingListings.length).toBeGreaterThan(0));
      expect(pendingListings.length).toBeLessThanOrEqual(maxConcurrentListings);
      pendingListings.shift()?.();
      releasedCount++;
      await new Promise(resolve => setImmediate(resolve));
    }

    await vi.waitFor(() =>
      expect(results.map(result => result.signedFiles?.items)).toEqual(Array(modelCount).fill([rootBinaryItem]))
    );
  });

  describe('signed-file listing start delay', () => {
    const signedFilesBaseUrl = 'https://api.example.com/3d/output/files';
    const startDelayMs = 5000;

    const fullListCalls = (dataProvider: ModelDataProvider) =>
      vi
        .mocked(dataProvider.getFileUrlsForModel!)
        .mock.calls.filter(([, , fileNameFilter]) => fileNameFilter === undefined);

    afterEach(() => {
      vi.useRealTimers();
    });

    test('the full listing only starts once the delay has passed after asking for it', async () => {
      vi.useFakeTimers();
      const dataProvider = createDMDataProvider({
        filteredResponses: { 'ept.json': [eptJsonItem], 'ept-hierarchy/0-0-0-0.json': [rootHierarchyItem] },
        fullList: [rootBinaryItem]
      });
      const repo = new PointCloudMetadataRepository(
        createMockedMetadataProvider(signedFilesBaseUrl),
        dataProvider,
        'ept.json',
        8,
        4,
        startDelayMs
      );

      const result = await repo.loadData(dmIdentifier);

      expect(result.scene).toEqual(minimalEptJson);
      await vi.advanceTimersByTimeAsync(startDelayMs * 2);
      expect(fullListCalls(dataProvider)).toHaveLength(0);

      result.signedFiles?.listAllFiles?.();
      await vi.advanceTimersByTimeAsync(startDelayMs - 1);
      expect(fullListCalls(dataProvider)).toHaveLength(0);
      expect(result.signedFiles?.items).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      expect(fullListCalls(dataProvider)).toHaveLength(1);
      expect(result.signedFiles?.items).toEqual([rootBinaryItem]);
    });

    test('does not start the full listing when ept.json is not found and loading falls back to the base URL', async () => {
      vi.useFakeTimers();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const dataProvider = createDMDataProvider({ filteredResponses: {}, fullList: [rootBinaryItem] });
      const repo = new PointCloudMetadataRepository(
        createMockedMetadataProvider(signedFilesBaseUrl),
        dataProvider,
        'ept.json',
        8,
        4,
        startDelayMs
      );

      const result = await repo.loadData(dmIdentifier);
      result.signedFiles?.listAllFiles?.();
      await vi.advanceTimersByTimeAsync(startDelayMs * 2);

      expect(result.signedFilesBaseUrl).toBeUndefined();
      expect(fullListCalls(dataProvider)).toHaveLength(0);
      warnSpy.mockRestore();
    });

    test('a failing delayed listing still only warns and leaves metadata intact', async () => {
      vi.useFakeTimers();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const dataProvider = createDMDataProvider({
        filteredResponses: { 'ept.json': [eptJsonItem] },
        fullList: new Error('backend exploded')
      });
      const repo = new PointCloudMetadataRepository(
        createMockedMetadataProvider(signedFilesBaseUrl),
        dataProvider,
        'ept.json',
        8,
        4,
        startDelayMs
      );

      const result = await repo.loadData(dmIdentifier);
      result.signedFiles?.listAllFiles?.();
      await vi.advanceTimersByTimeAsync(startDelayMs);

      expect(result.signedFiles?.items).toEqual([]);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/backend exploded/));
      warnSpy.mockRestore();
    });
  });
});
