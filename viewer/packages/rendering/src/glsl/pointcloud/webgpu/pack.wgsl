// Writes the rendered point cloud to the canvas that WebGL reads it from (see unpack.frag).
// The canvas is twice the render height: color in the upper half and depth in the lower half.
//
// Depth is written as log2 of the view distance, as 23 bits spread over RGB, with 0 for pixels
// without points. The top bit marks pixels that only got a sliver of color when blending points.

// Keep in sync with unpack.frag
const LOG_DEPTH_MIN = -14.0;
const LOG_DEPTH_RANGE = 40.0;
const LOG_DEPTH_STEPS = 8388606.0;
const WEAK_COVERAGE_BIT = 0x800000u;

override POINT_BLENDING: bool = false;
override MIN_COVERAGE_WEIGHT: f32 = 0.0;

@group(0) @binding(0) var colorTexture: texture_2d<f32>;
@group(0) @binding(1) var depthTexture: texture_depth_2d;
// Elements (2,2), (2,3), (3,2) and (3,3) of the projection matrix (row, column)
@group(0) @binding(2) var<uniform> projectionDepth: vec4f;

@vertex fn vertexMain(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
  return vec4f(f32(vertex & 1u) * 4.0 - 1.0, f32(vertex >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let height = textureDimensions(depthTexture).y;
  let canvasPixel = vec2u(position.xy);
  let isColorHalf = canvasPixel.y < height;
  let pixel = vec2u(canvasPixel.x, select(canvasPixel.y - height, canvasPixel.y, isColorHalf));

  let color = textureLoad(colorTexture, pixel, 0);
  if (isColorHalf) {
    return vec4f(select(color.rgb, color.rgb / max(color.a, 1.0e-6), POINT_BLENDING), 1.0);
  }

  let depth = textureLoad(depthTexture, pixel, 0);
  if (depth <= 0.0 || (POINT_BLENDING && color.a <= 0.0)) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }

  let viewZ = (depth * projectionDepth.w - projectionDepth.y) / (projectionDepth.x - depth * projectionDepth.z);
  let logDepth = log2(max(-viewZ, 1.0e-6));
  let normalized = clamp((logDepth - LOG_DEPTH_MIN) / LOG_DEPTH_RANGE, 0.0, 1.0);
  var packedDepth = u32(normalized * LOG_DEPTH_STEPS + 0.5) + 1u;
  if (POINT_BLENDING && color.a < MIN_COVERAGE_WEIGHT) {
    packedDepth |= WEAK_COVERAGE_BIT;
  }
  return vec4f(vec3f(vec3u(packedDepth, packedDepth >> 8u, packedDepth >> 16u) & vec3u(0xffu)) / 255.0, 1.0);
}
