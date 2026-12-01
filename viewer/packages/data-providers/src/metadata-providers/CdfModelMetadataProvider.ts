/*!
 * Copyright 2021 Cognite AS
 */
import { Euler, Matrix4, Vector3 } from 'three';
import type { BlobOutputMetadata } from '../types';
import { File3dFormat } from '../types';
import type { ModelMetadataProvider } from '../ModelMetadataProvider';

import { applyDefaultModelTransformation } from '../utilities/applyDefaultModelTransformation';

import type { CogniteClient, ItemsResponse, Revision3D } from '@cognite/sdk';
import type { ModelIdentifier } from '../ModelIdentifier';
import { CdfModelIdentifier } from '../model-identifiers/CdfModelIdentifier';

// TODO 2020-06-25 larsmoa: Extend CogniteClient.files3d.retrieve() to support subpath instead of
// using URLs directly. Also add support for listing outputs in the SDK.
export class CdfModelMetadataProvider implements ModelMetadataProvider {
  private readonly _client: CogniteClient;
  // Share the request while revision is in flight so the pair costs one revisions3D.retrieve instead of two. The
  // entry is dropped once settled, so later calls still see the current revision data.
  // Concurrent callers get the same object, so they must treat the revision as read-only.
  private readonly _inUseRevisions = new Map<string, Promise<Revision3D>>();

  constructor(client: CogniteClient) {
    this._client = client;
  }

  public async getModelMatrix(modelIdentifier: ModelIdentifier, format: File3dFormat): Promise<Matrix4> {
    if (!(modelIdentifier instanceof CdfModelIdentifier)) {
      throw new Error(`Model must be a ${CdfModelIdentifier.name}, but got ${modelIdentifier.toString()}`);
    }

    const { modelId, revisionId } = modelIdentifier;
    const model = await this.retrieveRevision(modelId, revisionId);

    const modelMatrix = new Matrix4();

    if (model.rotation) {
      modelMatrix.makeRotationFromEuler(new Euler(...model.rotation));
    }
    if (model.scale) {
      const scale = new Vector3().fromArray(model.scale);
      const scaleMatrix = new Matrix4().makeScale(...scale.toArray());
      modelMatrix.multiply(scaleMatrix);
    }
    if (model.translation) {
      const translation = new Vector3().fromArray(model.translation);
      const translationMatrix = new Matrix4().makeTranslation(...translation.toArray());
      modelMatrix.premultiply(translationMatrix);
    }

    applyDefaultModelTransformation(modelMatrix, format);
    return modelMatrix;
  }

  public async getModelCamera(
    modelIdentifier: ModelIdentifier
  ): Promise<{ position: Vector3; target: Vector3 } | undefined> {
    if (!(modelIdentifier instanceof CdfModelIdentifier)) {
      throw new Error(`Model must be a ${CdfModelIdentifier.name}, but got ${modelIdentifier.toString()}`);
    }

    const { modelId, revisionId } = modelIdentifier;
    const model = await this.retrieveRevision(modelId, revisionId);
    if (model.camera && model.camera.position && model.camera.target) {
      const { position, target } = model.camera;
      return {
        position: new Vector3(position[0], position[1], position[2]),
        target: new Vector3(target[0], target[1], target[2])
      };
    }
    return undefined;
  }

  public async getModelUri(modelIdentifier: ModelIdentifier, formatMetadata: BlobOutputMetadata): Promise<string> {
    if (!(modelIdentifier instanceof CdfModelIdentifier)) {
      throw new Error(`Model must be a ${CdfModelIdentifier.name}, but got ${modelIdentifier.toString()}`);
    }

    return `${this._client.getBaseUrl()}${this.getRequestPath(formatMetadata.blobId)}`;
  }

  public async getModelOutputs(modelIdentifier: ModelIdentifier): Promise<BlobOutputMetadata[]> {
    if (!(modelIdentifier instanceof CdfModelIdentifier)) {
      throw new Error(`Model must be a ${CdfModelIdentifier.name}, but got ${modelIdentifier.toString()}`);
    }

    const { modelId, revisionId } = modelIdentifier;

    const url = `/api/v1/projects/${this._client.project}/3d/models/${modelId}/revisions/${revisionId}/outputs`;

    const response = await this._client.get<ItemsResponse<BlobOutputMetadata>>(url, {
      params: { format: File3dFormat.AnyFormat }
    });

    if (response.status === 200) {
      return response.data.items.filter(output => Object.values<string>(File3dFormat).includes(output.format));
    }

    throw new Error(`Unexpected response ${response.status} (payload: '${response.data})`);
  }

  public getModelUriForSignedFiles(): string {
    const path = this.getRequestPathForSignedFiles();
    return `${this._client.getBaseUrl()}${path}`;
  }

  private getRequestPath(directoryId: number): string {
    return `/api/v1/projects/${this._client.project}/3d/files/${directoryId}`;
  }

  private getRequestPathForSignedFiles(): string {
    return `/api/v1/projects/${this._client.project}/3d/output/files`;
  }

  private retrieveRevision(modelId: number, revisionId: number): Promise<Revision3D> {
    const key = `${modelId}/${revisionId}`;
    const inUseRevision = this._inUseRevisions.get(key);
    if (inUseRevision !== undefined) {
      return inUseRevision;
    }
    const revision = this._client.revisions3D.retrieve(modelId, revisionId).finally(() => {
      this._inUseRevisions.delete(key);
    });
    this._inUseRevisions.set(key, revision);
    return revision;
  }
}
