/*!
 * Copyright 2026 Cognite AS
 */

// Values from the WebGPU specification. The browser has them as globals, but the DOM typings do not.
export const BUFFER_USAGE = {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200
} as const;

export const TEXTURE_USAGE = {
  TEXTURE_BINDING: 0x04,
  RENDER_ATTACHMENT: 0x10
} as const;

export const SHADER_STAGE = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
  COMPUTE: 0x4
} as const;

export const MAP_MODE_READ = 0x0001;
