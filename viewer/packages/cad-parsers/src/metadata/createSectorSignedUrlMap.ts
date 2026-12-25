/*!
 * Copyright 2026 Cognite AS
 */
import { groupBy } from 'lodash-es';
import type { SignedFileItem } from '@reveal/data-providers';
import type { SceneSectorMetadata } from './parsers/types';

/**
 * Finds the signed URL of the geometry file of each sector.
 * @param sectors Sectors to find URLs for.
 * @param signedFiles Signed files of the model.
 * @returns Map from sector ID to signed URL. Sectors without a signed file are left out.
 */
export function createSectorSignedUrlMap(
  sectors: SceneSectorMetadata[],
  signedFiles: SignedFileItem[]
): Map<number, string> {
  const signedFilesByBaseName = groupBy(signedFiles, item => getBaseName(item.fileName));
  const signedUrls = new Map<number, string>();

  for (const { id, sectorFileName } of sectors) {
    if (sectorFileName === null) {
      continue;
    }
    const signedFile = signedFilesByBaseName[getBaseName(sectorFileName)]?.find(
      item => item.fileName === sectorFileName || item.fileName.endsWith('/' + sectorFileName)
    );
    if (signedFile !== undefined) {
      signedUrls.set(id, signedFile.signedUrl);
    }
  }
  return signedUrls;
}

function getBaseName(fileName: string): string {
  return fileName.substring(fileName.lastIndexOf('/') + 1);
}
