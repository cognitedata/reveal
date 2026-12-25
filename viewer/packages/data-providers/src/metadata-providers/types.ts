/*!
 * Copyright 2026 Cognite AS
 */

import type { SignedFileItem } from '../types';

export type SignedFiles = {
  /**
   * The signed files that are known so far.
   */
  readonly items: SignedFileItem[];
  /**
   * Starts listing all files of the model in the background and adds them to `items`. Does nothing if already called.
   */
  readonly listAllFiles?: () => void;
};

export type MetadataWithSignedFiles<T> = {
  /**
   * Signed files metadata.
   */
  readonly signedFiles: SignedFiles | undefined;
  /**
   * File Data with metadata.
   */
  readonly fileData: T;
};
