/*!
 * Copyright 2026 Cognite AS
 */
import { createV9SceneSectorMetadata } from '../../../../test-utilities';
import { createSectorSignedUrlMap } from './createSectorSignedUrlMap';

describe(createSectorSignedUrlMap.name, () => {
  const sectors = [createV9SceneSectorMetadata(0), createV9SceneSectorMetadata(1)];

  test.each(['0.glb', 'some/folder/0.glb'])('finds the signed URL of a sector from file %s', fileName => {
    const urls = createSectorSignedUrlMap(sectors, [
      { fileName: '10.glb', signedUrl: 'https://signed.url/10.glb', subPath: '' },
      { fileName, signedUrl: 'https://signed.url/0.glb', subPath: '' }
    ]);
    expect([...urls]).toEqual([[0, 'https://signed.url/0.glb']]);
  });

  test('leaves out sectors without a file', () => {
    const urls = createSectorSignedUrlMap(
      [{ ...sectors[0], sectorFileName: null }],
      [{ fileName: 'null', signedUrl: 'https://signed.url/null', subPath: '' }]
    );
    expect(urls.size).toBe(0);
  });
});
