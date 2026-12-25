/*!
 * Copyright 2021 Cognite AS
 */

import type { PointCloudMetadata } from './PointCloudMetadata';
import type { MetadataRepository } from '@reveal/model-base';

import { once } from 'lodash-es';

import { ConcurrencyLimiter, transformCameraConfiguration } from '@reveal/utilities';

import type {
  ModelDataProvider,
  ModelMetadataProvider,
  ModelIdentifier,
  BlobOutputMetadata,
  MetadataWithSignedFiles,
  SignedFileItem
} from '@reveal/data-providers';
import { File3dFormat, DMModelIdentifier } from '@reveal/data-providers';
import type { EptJson } from './potree-three-loader/loading/EptJson';

const ROOT_NODE_KEY = '0-0-0-0';

// Caps how many models' metadata (outputs/uri/matrix/camera/ept.json/signed-files) can be loading at the same time.
const DEFAULT_MAX_CONCURRENT_METADATA_LOADS = 16;

// Caps how many DM models can list their full signed-files set at the same time.
const DEFAULT_MAX_CONCURRENT_SIGNED_FILE_LISTINGS = 4;

// How long after a model starts streaming points its full signed-files listing is allowed to start.
const DEFAULT_SIGNED_FILE_LISTING_START_DELAY_MS = 2000;

export class PointCloudMetadataRepository implements MetadataRepository<Promise<PointCloudMetadata>> {
  private readonly _modelMetadataProvider: ModelMetadataProvider;
  private readonly _modelDataProvider: ModelDataProvider;
  private readonly _blobFileName: string;
  private readonly _loadLimiter: ConcurrencyLimiter;
  private readonly _signedFileListingLimiter: ConcurrencyLimiter;
  private readonly _signedFileListingStartDelay: number;

  constructor(
    modelMetadataProvider: ModelMetadataProvider,
    modelDataProvider: ModelDataProvider,
    blobFileName: string = 'ept.json',
    maxConcurrentLoads: number = DEFAULT_MAX_CONCURRENT_METADATA_LOADS,
    maxConcurrentSignedFileListings: number = DEFAULT_MAX_CONCURRENT_SIGNED_FILE_LISTINGS,
    signedFileListingStartDelayMs: number = DEFAULT_SIGNED_FILE_LISTING_START_DELAY_MS
  ) {
    this._modelMetadataProvider = modelMetadataProvider;
    this._modelDataProvider = modelDataProvider;
    this._blobFileName = blobFileName;
    this._loadLimiter = new ConcurrencyLimiter(maxConcurrentLoads);
    this._signedFileListingLimiter = new ConcurrencyLimiter(maxConcurrentSignedFileListings);
    this._signedFileListingStartDelay = signedFileListingStartDelayMs;
  }

  async loadData(modelIdentifier: ModelIdentifier): Promise<PointCloudMetadata> {
    return this._loadLimiter.run(() => this.loadDataInternal(modelIdentifier));
  }

  private async loadDataInternal(modelIdentifier: ModelIdentifier): Promise<PointCloudMetadata> {
    const output = await this.getSupportedOutput(modelIdentifier);
    const baseUrlPromise = this._modelMetadataProvider.getModelUri(modelIdentifier, output);

    const modelMatrixPromise = this._modelMetadataProvider.getModelMatrix(modelIdentifier, File3dFormat.EptPointCloud);
    const cameraConfigurationPromise = this._modelMetadataProvider.getModelCamera(modelIdentifier);
    const [modelBaseUrl, modelMatrix] = await Promise.all([baseUrlPromise, modelMatrixPromise]);

    const { jsonData, signedFilesBaseUrl } = await this.getJsonDataWithSignedFilesBaseUrl(
      modelIdentifier,
      modelBaseUrl
    );

    const scene = jsonData.fileData;
    const cameraConfiguration = await cameraConfigurationPromise;
    return {
      modelIdentifier: modelIdentifier,
      format: output.format as File3dFormat,
      formatVersion: output.version,
      modelBaseUrl,
      signedFilesBaseUrl,
      modelMatrix,
      cameraConfiguration: transformCameraConfiguration(cameraConfiguration, modelMatrix),
      scene,
      signedFiles: jsonData.signedFiles
    };
  }

  private afterListingStartDelay(): Promise<void> {
    if (this._signedFileListingStartDelay <= 0) {
      return Promise.resolve();
    }
    return new Promise(resolve => setTimeout(resolve, this._signedFileListingStartDelay));
  }

  private async getJsonDataWithSignedFilesBaseUrl(
    modelIdentifier: ModelIdentifier,
    blobBaseUrl: string
  ): Promise<{
    jsonData: MetadataWithSignedFiles<EptJson>;
    signedFilesBaseUrl: string | undefined;
  }> {
    const baseLinkForSignedFiles = this._modelMetadataProvider.getModelUriForSignedFiles?.();
    if (modelIdentifier instanceof DMModelIdentifier && baseLinkForSignedFiles !== undefined) {
      try {
        const jsonData = await this.loadPointCloudMetadataFromSignedFiles(
          modelIdentifier,
          baseLinkForSignedFiles,
          this._blobFileName
        );
        return { jsonData, signedFilesBaseUrl: baseLinkForSignedFiles };
      } catch (error) {
        console.warn(
          `Failed to load point cloud metadata from signed files: ${error}. Using fallback to base URL fetching.`
        );
      }
    }
    const jsonData = await this.loadPointCloudMetadataFromBaseUrl(blobBaseUrl, this._blobFileName);
    return { jsonData, signedFilesBaseUrl: undefined };
  }

  private async loadPointCloudMetadataFromSignedFiles(
    modelIdentifier: DMModelIdentifier,
    signedFilesBaseUrl: string,
    fileName: string
  ): Promise<MetadataWithSignedFiles<EptJson>> {
    if (this._modelDataProvider.getFileUrlsForModel === undefined) {
      throw new Error('Model data provider does not support signed file fetching');
    }

    const rootHierarchyPath = `ept-hierarchy/${ROOT_NODE_KEY}.json`;
    const signedFilesItems: SignedFileItem[] = [];
    const eptItemsPromise = this._modelDataProvider.getFileUrlsForModel(signedFilesBaseUrl, modelIdentifier, fileName);
    const rootHierarchyItemsPromise = this._modelDataProvider.getFileUrlsForModel(
      signedFilesBaseUrl,
      modelIdentifier,
      rootHierarchyPath
    );

    const [eptItems, rootHierarchyItems] = await Promise.all([eptItemsPromise, rootHierarchyItemsPromise]);
    const eptItem = eptItems.find(item => item.fileName === fileName || item.fileName.endsWith('/' + fileName));
    if (eptItem === undefined) {
      throw new Error(`File "${fileName}" not found in signed files response`);
    }
    // Only a performance optimization once points are streamed, so it is left to when the model comes into view.
    const getFileUrlsForModel = this._modelDataProvider.getFileUrlsForModel.bind(this._modelDataProvider);
    const listAllFiles = once(() => {
      void this.afterListingStartDelay()
        .then(() => this._signedFileListingLimiter.run(() => getFileUrlsForModel(signedFilesBaseUrl, modelIdentifier)))
        .then(items => {
          signedFilesItems.push(...items);
        })
        .catch(error => {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(
            `[PointCloudMetadataRepository] Background preload of signed-files list failed; nodes will resolve signed URLs on demand via filter. ${message}`
          );
        });
    });

    const rootHierarchyItem = rootHierarchyItems.find(
      item => item.fileName === rootHierarchyPath || item.fileName.endsWith('/' + rootHierarchyPath)
    );

    const rootHierarchyWarmPromise: Promise<unknown> = rootHierarchyItem
      ? this._modelDataProvider.getJsonFile('', rootHierarchyItem.signedUrl).catch(() => undefined)
      : Promise.resolve(undefined);
    const [fileData] = await Promise.all([
      this._modelDataProvider.getJsonFile('', eptItem.signedUrl),
      rootHierarchyWarmPromise
    ]);

    return {
      signedFiles: { items: signedFilesItems, listAllFiles },
      fileData: fileData as EptJson
    };
  }

  private async loadPointCloudMetadataFromBaseUrl(
    baseUrl: string,
    fileName: string
  ): Promise<MetadataWithSignedFiles<EptJson>> {
    const fileData = await this._modelDataProvider.getJsonFile(baseUrl, fileName);
    return {
      signedFiles: { items: [] },
      fileData: fileData as EptJson
    };
  }

  private async getSupportedOutput(modelIdentifier: ModelIdentifier): Promise<BlobOutputMetadata> {
    const outputs = await this._modelMetadataProvider.getModelOutputs(modelIdentifier);
    const pointCloudOutput = outputs.find(output => output.format === File3dFormat.EptPointCloud);

    if (!pointCloudOutput)
      throw new Error(`Model does not contain supported point cloud output [${File3dFormat.EptPointCloud}]`);

    return pointCloudOutput;
  }
}
