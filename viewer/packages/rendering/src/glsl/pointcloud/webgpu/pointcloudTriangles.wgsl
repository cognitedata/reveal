#include pointcloud.wgsl;

// Draws the points that pointcloudCompute.wgsl has listed as too large for it. Counterpart of
// ../pointcloud.frag. Keep the two in sync.
//
// WebGPU has no point size, so each point is drawn as a triangle that is just large enough to cover
// it, and what falls outside the point is discarded. Drawing without instancing or vertex buffers, with
// as few vertices as possible, is much faster than drawing each point as an instanced square.

// Pushes points back by their radius, so points on the same surface blend instead of hiding each other
override BLENDING_DEPTH_PASS: bool = false;

// The point itself covers -1 to 1
const TRIANGLE_AROUND_CIRCLE = array(vec2f(0.0, 2.0), vec2f(-1.7320509, -1.0), vec2f(1.7320509, -1.0));
const TRIANGLE_AROUND_SQUARE = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));

@group(2) @binding(0) var<storage, read> lists: PointLists;

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec3f,
  @location(1) pointCoord: vec2f,                 // -1 to 1 across the point
  @location(2) @interpolate(flat) viewPosition: vec3f,
  @location(3) @interpolate(flat) radius: f32,
};

@vertex fn vertexMain(@builtin(vertex_index) vertex: u32) -> Varyings {
  let entry = unpackEntry(lists.entries[vertex / 3u]);
  let point = getPoint(entry.jobIndex, entry.indexInJob);
  let projected = projectPoint(point, entry.lod);
  var viewPosition = projected.viewPosition;
  var clip = projected.clip;

  if (BLENDING_DEPTH_PASS) {
    viewPosition *= (clip.w + 2.0 * projected.radius) / clip.w;
    clip = model.projection * vec4f(viewPosition, 1.0);
  }

  var triangle = TRIANGLE_AROUND_CIRCLE;
  if (SHAPE == SHAPE_SQUARE) {
    triangle = TRIANGLE_AROUND_SQUARE;
  }
  let corner = triangle[vertex % 3u];

  var out: Varyings;
  // Scaling by w cancels the perspective divide, so the size is in pixels
  out.position = vec4f(clip.xy + corner * projected.size / model.resolution * clip.w, clip.zw);
  out.color = getColor(point, entry.lod, projected);
  out.pointCoord = corner;
  out.viewPosition = viewPosition;
  out.radius = projected.radius;
  return out;
}

@fragment fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  if (isOutsideShape(in.pointCoord)) {
    discard;
  }
  return vec4f(in.color, 1.0);
}

struct ParaboloidOutput {
  @location(0) color: vec4f,
  @builtin(frag_depth) depth: f32,
};

@fragment fn fragmentParaboloid(in: Varyings) -> ParaboloidOutput {
  if (isOutsideShape(in.pointCoord)) {
    discard;
  }

  let viewZ = in.viewPosition.z - dot(in.pointCoord, in.pointCoord) * in.radius;
  let clip = model.projection * vec4f(in.viewPosition.xy, viewZ, 1.0);

  var out: ParaboloidOutput;
  out.depth = clip.z / clip.w;
  out.color = vec4f(in.color, 1.0);
  if (COLOR_TYPE == COLOR_DEPTH) {
    out.color = vec4f(-viewZ, 1.0 - 2.0 * out.depth, 0.0, 1.0);
  }
  return out;
}

// Accumulated with additive blending, and normalized by the summed weight in pack.wgsl
@fragment fn fragmentWeighted(in: Varyings) -> @location(0) vec4f {
  let distance = length(in.pointCoord);
  if (distance > 1.0) {
    discard;
  }
  let weight = pow(1.0 - distance, 1.5);
  return vec4f(in.color * weight, weight);
}
