/*!
 * Copyright 2021 Cognite AS
 */

import { Matrix4 } from 'three';
import { once } from 'lodash-es';

import { CadMetadataParser } from './CadMetadataParser';
import { createSectorSignedUrlMap } from './createSectorSignedUrlMap';

import type { SectorScene } from '../utilities/types';
import { getDistanceToMeterConversionFactor } from '../utilities/types';
import type { CadModelMetadata } from './CadModelMetadata';
import type { MetadataRepository } from '@reveal/model-base';
import { transformCameraConfiguration } from '@reveal/utilities';

import type {
  ModelDataProvider,
  ModelMetadataProvider,
  ModelIdentifier,
  BlobOutputMetadata,
  MetadataWithSignedFiles
} from '@reveal/data-providers';
import { File3dFormat, DMModelIdentifier } from '@reveal/data-providers';
import type { CadSceneRootMetadata } from './parsers/types';

export class CadModelMetadataRepository implements MetadataRepository<Promise<CadModelMetadata>> {
  private readonly _modelMetadataProvider: ModelMetadataProvider;
  private readonly _modelDataProvider: ModelDataProvider;
  private readonly _cadSceneParser: CadMetadataParser;
  private readonly _blobFileName: string;

  constructor(
    modelMetadataProvider: ModelMetadataProvider,
    modelDataProvider: ModelDataProvider,
    blobFileName: string = 'scene.json'
  ) {
    this._cadSceneParser = new CadMetadataParser();
    this._modelMetadataProvider = modelMetadataProvider;
    this._modelDataProvider = modelDataProvider;
    this._blobFileName = blobFileName;
  }

  async loadData(modelIdentifier: ModelIdentifier, outputFormat?: File3dFormat): Promise<CadModelMetadata> {
    const cadOutput = await this.getSupportedOutput(modelIdentifier, outputFormat);
    const blobBaseUrlPromise = this._modelMetadataProvider.getModelUri(modelIdentifier, cadOutput);
    const modelMatrixPromise = this._modelMetadataProvider.getModelMatrix(modelIdentifier, cadOutput.format);
    const modelCameraPromise = this._modelMetadataProvider.getModelCamera(modelIdentifier);

    const blobBaseUrl = await blobBaseUrlPromise;
    const { jsonData, signedFilesBaseUrl } = await this.getJsonDataWithSignedFilesBaseUrl(modelIdentifier, blobBaseUrl);

    const scene: SectorScene = this._cadSceneParser.parse(jsonData);
    const modelMatrix = createScaleToMetersModelMatrix(scene.unit, await modelMatrixPromise);
    const inverseModelMatrix = new Matrix4().copy(modelMatrix).invert();
    const cameraConfiguration = await modelCameraPromise;

    return {
      modelIdentifier,
      modelBaseUrl: blobBaseUrl,
      signedFilesBaseUrl,
      loadSectorSignedUrls:
        signedFilesBaseUrl !== undefined
          ? once(() => this.loadSectorSignedUrls(modelIdentifier, signedFilesBaseUrl, jsonData.fileData))
          : undefined,
      // Clip box is not loaded, it must be set elsewhere
      geometryClipBox: null,
      format: cadOutput.format as File3dFormat,
      formatVersion: cadOutput.version,
      modelMatrix,
      inverseModelMatrix,
      cameraConfiguration: transformCameraConfiguration(cameraConfiguration, modelMatrix),
      scene
    };
  }

  private async getJsonDataWithSignedFilesBaseUrl(
    modelIdentifier: ModelIdentifier,
    blobBaseUrl: string
  ): Promise<{
    jsonData: MetadataWithSignedFiles<CadSceneRootMetadata>;
    signedFilesBaseUrl: string | undefined;
  }> {
    const baseLinkForSignedFiles = this._modelMetadataProvider.getModelUriForSignedFiles?.();
    if (modelIdentifier instanceof DMModelIdentifier && baseLinkForSignedFiles !== undefined) {
      try {
        const jsonData = await this.loadCadMetadataFromSignedFiles(
          modelIdentifier,
          baseLinkForSignedFiles,
          this._blobFileName
        );
        return { jsonData, signedFilesBaseUrl: baseLinkForSignedFiles };
      } catch (error) {
        console.warn(`Failed to load CAD metadata from signed files: ${error}. Using fallback to base URL fetching.`);
      }
    }
    const jsonData = await this.loadCadMetadataFromBaseUrl(blobBaseUrl, this._blobFileName);
    return { jsonData, signedFilesBaseUrl: undefined };
  }

  private async loadCadMetadataFromSignedFiles(
    modelIdentifier: DMModelIdentifier,
    signedFilesBaseUrl: string,
    fileName: string
  ): Promise<MetadataWithSignedFiles<CadSceneRootMetadata>> {
    if (this._modelDataProvider.getFileUrlsForModel === undefined) {
      throw new Error('Model data provider does not support signed file fetching');
    }
    const filteredSceneItems = await this._modelDataProvider.getFileUrlsForModel(
      signedFilesBaseUrl,
      modelIdentifier,
      fileName
    );
    const sceneItem = filteredSceneItems.find(
      item => item.fileName === fileName || item.fileName.endsWith('/' + fileName)
    );

    if (sceneItem === undefined) {
      throw new Error(`File "${fileName}" not found in signed files response`);
    }
    const fileData = await this._modelDataProvider.getJsonFile('', sceneItem.signedUrl);
    return {
      signedFiles: undefined,
      fileData: fileData as CadSceneRootMetadata
    };
  }

  /**
   * Sectors without a signed URL are loaded from the base URL of the model, so failing to list the files is not fatal.
   */
  private async loadSectorSignedUrls(
    modelIdentifier: ModelIdentifier,
    signedFilesBaseUrl: string,
    { sectors }: CadSceneRootMetadata
  ): Promise<ReadonlyMap<number, string>> {
    try {
      const signedFiles = await this._modelDataProvider.getFileUrlsForModel?.(signedFilesBaseUrl, modelIdentifier);
      return createSectorSignedUrlMap(sectors, signedFiles ?? []);
    } catch (error) {
      console.warn(`Failed to list signed files of CAD model: ${error}. Using fallback to base URL fetching.`);
      return new Map();
    }
  }

  private async loadCadMetadataFromBaseUrl(
    baseUrl: string,
    fileName: string
  ): Promise<MetadataWithSignedFiles<CadSceneRootMetadata>> {
    const jsonData = await this._modelDataProvider.getJsonFile(baseUrl, fileName);
    return {
      signedFiles: undefined,
      fileData: jsonData as CadSceneRootMetadata
    };
  }

  private async getSupportedOutput(
    modelIdentifier: ModelIdentifier,
    outputFormat?: File3dFormat
  ): Promise<BlobOutputMetadata> {
    const outputs = await this._modelMetadataProvider.getModelOutputs(modelIdentifier);

    const targetFormat = outputFormat ?? File3dFormat.GltfCadModel;

    const supportedOutput = outputs.find(output => output.format === targetFormat && output.version === 9);

    if (supportedOutput === undefined) {
      const cadModelOutputsString = outputs.map(output => `${output.format} v${output.version}`).join(', ');
      throw new Error(
        `Model does not contain output of format '${targetFormat}', available outputs: [${cadModelOutputsString}]`
      );
    }

    return supportedOutput;
  }
}

function createScaleToMetersModelMatrix(unit: string, modelMatrix: Matrix4): Matrix4 {
  const conversionFactor = getDistanceToMeterConversionFactor(unit) ?? 1;
  if (conversionFactor === undefined) {
    throw new Error(`Unknown model unit '${unit}'`);
  }
  const scaledModelMatrix = new Matrix4().makeScale(conversionFactor, conversionFactor, conversionFactor);
  return scaledModelMatrix.multiply(modelMatrix);
}
