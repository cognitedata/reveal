precision highp float;
precision highp int;

// Copies a point cloud rendered with WebGPU into the render targets that the WebGL point cloud
// passes write to, so that everything after them is the same for both. See pack.wgsl for the layout.

// Keep in sync with pack.wgsl
#define LOG_DEPTH_MIN -14.0
#define LOG_DEPTH_RANGE 40.0
#define LOG_DEPTH_STEPS 8388606.0
#define WEAK_COVERAGE_BIT 0x800000u

uniform sampler2D tWebGpu;
uniform int height;
// Elements (2,2), (2,3), (3,2) and (3,3) of the projection matrix (row, column)
uniform vec4 projectionDepth;

#if defined(output_weighted_color)
uniform float weakCoverageWeight;
#endif

out vec4 outputColor;

void main() {
  // The first row is the top of the canvas, but the bottom of the render target
  ivec2 colorPixel = ivec2(int(gl_FragCoord.x), height - 1 - int(gl_FragCoord.y));
  uvec3 depthBytes = uvec3(texelFetch(tWebGpu, colorPixel + ivec2(0, height), 0).rgb * 255.0 + 0.5);
  uint packedDepth = depthBytes.r | (depthBytes.g << 8u) | (depthBytes.b << 16u);
  uint logDepthSteps = packedDepth & ~WEAK_COVERAGE_BIT;
  if (logDepthSteps == 0u) {
    discard;
  }

  float logDepth = float(logDepthSteps - 1u) / LOG_DEPTH_STEPS * LOG_DEPTH_RANGE + LOG_DEPTH_MIN;
  float viewZ = -exp2(logDepth);
  float ndcDepth = (projectionDepth.x * viewZ + projectionDepth.y) / (projectionDepth.z * viewZ + projectionDepth.w);
  // A depth of 1 means "no point here" to the passes that follow
  gl_FragDepth = clamp(ndcDepth * 0.5 + 0.5, 0.0, 0.9999999);

  vec3 color = texelFetch(tWebGpu, colorPixel, 0).rgb;
  #if defined(output_weighted_color)
    float weight = (packedDepth & WEAK_COVERAGE_BIT) != 0u ? weakCoverageWeight : 1.0;
    outputColor = vec4(color * weight, weight);
  #else
    // Same scaling as in pointcloud.vert
    outputColor = vec4(color, logDepth / 10.0);
  #endif
}
