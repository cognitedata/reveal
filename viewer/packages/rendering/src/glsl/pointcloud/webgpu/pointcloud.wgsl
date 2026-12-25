// Shared by pointcloudCompute.wgsl, which draws small points, and pointcloudTriangles.wgsl, which draws
// the others. WebGPU counterpart of ../pointcloud.vert. Keep the two in sync.
//
// Depth is reversed (1 at the near plane, 0 at the far plane) and stored as 32-bit float, which
// keeps precision over Reveal's large near/far range.

// Values match the enums in pointcloud-rendering/enums.ts
override COLOR_TYPE: u32 = 0u;
override SIZE_TYPE: u32 = 2u;
override SHAPE: u32 = 1u;

const SIZE_FIXED = 0u;
const SIZE_ATTENUATED = 1u;
const SIZE_ADAPTIVE = 2u;

const SHAPE_SQUARE = 0u;

const COLOR_RGB = 0u;
const COLOR_DEPTH = 2u;
const COLOR_HEIGHT = 3u;
const COLOR_INTENSITY = 4u;
const COLOR_LOD = 6u;
const COLOR_POINT_INDEX = 7u;
const COLOR_CLASSIFICATION = 8u;

// See ../../base/pointSizeRelativeToScreen.glsl
const POINT_SIZE_RELATIVE_TO_SCREEN_HEIGHT = 1.0 / 1080.0;

const MAX_OCTREE_DEPTH = 30u;

const CLASS_COUNT = 256u;
const GRADIENT_SIZE = 64u;
const POINTS_PER_JOB = 256u;

struct ModelUniforms {
  projection: mat4x4f,    // With reversed depth
  resolution: vec2f,
  slope: f32,             // tan(fov / 2)
  size: f32,
  minSize: f32,
  maxSize: f32,
  spacing: f32,
  octreeSize: f32,
  heightMin: f32,
  heightMax: f32,
  intensityMin: f32,
  intensityMax: f32,
  intensityGamma: f32,
  intensityContrast: f32,
  intensityBrightness: f32,
  clippingPlaneCount: u32,
  maxComputeSize: f32,    // Points up to this size in pixels are drawn by the compute shader
};

struct Node {
  modelView: mat4x4f,
  worldHeight: vec4f,     // Row of the model matrix giving world space y
  level: f32,
  visibleNodesStart: u32,
  firstPoint: u32,
  pointCount: u32,
  firstJob: u32,
};

// Written by interleavePoints() in PointBufferCache.ts
struct PackedPoint {
  x: f32,
  y: f32,
  z: f32,
  color: u32,
  intensity: f32,
  classificationAndObjectId: u32,                 // Classification in bits 0-7, object ID in bits 8-23
};

// Up to POINTS_PER_JOB consecutive points of the same node. Written by pointcloudJobs.wgsl.
struct Job {
  firstPoint: u32,
  nodeAndPointCount: u32,                         // Point count in bits 0-8, node index in the rest
};

// Written by the depth pass of the compute shader, and says what to draw after it.
// The entries are large points from the start and small points from the end. See packEntry().
struct PointLists {
  // Arguments for drawing the large points as triangles
  vertexCount: u32,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
  // Arguments for running the color pass of the compute shader on the small points
  workgroupCount: vec3u,
  smallPointCount: u32,
  entries: array<u32>,
};

@group(0) @binding(0) var<uniform> model: ModelUniforms;
@group(0) @binding(1) var<uniform> classificationColors: array<vec4u, CLASS_COUNT / 4u>;
@group(0) @binding(2) var<uniform> gradient: array<vec4f, GRADIENT_SIZE>;
@group(0) @binding(3) var<storage, read> visibleNodes: array<u32>;
@group(0) @binding(4) var<storage, read> objectStyles: array<u32>;
@group(0) @binding(5) var<storage, read> clippingPlanes: array<vec4f>;   // In view space

@group(1) @binding(0) var<storage, read> points: array<PackedPoint>;
@group(1) @binding(1) var<storage, read> nodes: array<Node>;
@group(1) @binding(2) var<storage, read> jobs: array<Job>;

// The node of the current point
var<private> node: Node;

struct Point {
  index: u32,                                     // Within the node
  position: vec3f,
  color: vec3f,
  intensity: f32,
  classification: u32,
  objectId: u32,
};

struct ProjectedPoint {
  isVisible: bool,
  viewPosition: vec3f,
  clip: vec4f,
  size: f32,                                      // Diameter in pixels
  radius: f32,                                    // In view space
};

// Identifies a point, and holds its level of detail so that it is only looked up once
struct Entry {
  jobIndex: u32,
  indexInJob: u32,
  lod: f32,
};

fn packEntry(entry: Entry) -> u32 {
  return (entry.jobIndex << 13u) | (min(u32(entry.lod), 31u) << 8u) | entry.indexInJob;
}

fn unpackEntry(value: u32) -> Entry {
  return Entry(value >> 13u, value & 0xffu, f32((value >> 8u) & 31u));
}

// Also sets the current node
fn getPoint(jobIndex: u32, indexInJob: u32) -> Point {
  let job = jobs[jobIndex];
  node = nodes[job.nodeAndPointCount >> 9u];
  let index = job.firstPoint + indexInJob;
  let point = points[index];
  return Point(
    index - node.firstPoint,
    vec3f(point.x, point.y, point.z),
    unpack4x8unorm(point.color).rgb,
    point.intensity,
    point.classificationAndObjectId & 0xffu,
    (point.classificationAndObjectId >> 8u) & 0xffffu
  );
}

fn getClassificationColor(classification: u32) -> vec4f {
  return unpack4x8unorm(classificationColors[classification / 4u][classification % 4u]);
}

fn inverseMix(value: f32, low: f32, high: f32) -> f32 {
  return (value - low) / (high - low);
}

// Finds the level of the most detailed visible node covering the point
fn getLod(position: vec3f) -> f32 {
  var offset = vec3f(0.0);
  var nodeIndex = node.visibleNodesStart;

  for (var i = 0u; i <= MAX_OCTREE_DEPTH; i++) {
    let nodeSize = model.octreeSize / exp2(f32(i) + node.level);
    let childPosition = clamp(floor((position - offset) / nodeSize + 0.5), vec3f(0.0), vec3f(1.0));
    let childIndex = u32(4.0 * childPosition.x + 2.0 * childPosition.y + childPosition.z);

    // Bytes: mask of visible children, offset to the first child (high, low), level
    let value = visibleNodes[nodeIndex];
    let childMask = value & 0xffu;
    if ((childMask & (1u << childIndex)) == 0u) {
      return f32(value >> 24u);
    }

    let firstChild = ((value >> 8u) & 0xffu) * 256u + ((value >> 16u) & 0xffu);
    nodeIndex += firstChild + countOneBits(childMask & ((1u << childIndex) - 1u));
    offset += nodeSize * 0.5 * childPosition;
  }

  return node.level + f32(MAX_OCTREE_DEPTH) + 1.0;
}

fn getIntensity(rawIntensity: f32) -> f32 {
  let contrast = model.intensityContrast;
  let contrastFactor = (1.0158730158730156 * (contrast + 1.0)) / (1.0158730158730156 - contrast);
  var w = inverseMix(rawIntensity, model.intensityMin, model.intensityMax);
  w = pow(max(w, 0.0), model.intensityGamma) + model.intensityBrightness;
  return clamp((w - 0.5) * contrastFactor + 0.5, 0.0, 1.0);
}

fn sampleGradient(t: f32) -> vec3f {
  let last = GRADIENT_SIZE - 1u;
  let x = clamp(t * f32(last + 1u) - 0.5, 0.0, f32(last));
  let low = u32(x);
  let high = min(low + 1u, last);
  return mix(gradient[low].rgb, gradient[high].rgb, fract(x));
}

// Mixes in the point's own colour, or its intensity if it has no colour
fn blendWithPointColor(color: vec3f, point: Point) -> vec3f {
  var pointColor = point.color;
  if (all(pointColor == vec3f(0.0))) {
    pointColor = vec3f(getIntensity(point.intensity));
  }
  return select(mix(color, pointColor, 0.4), color, all(pointColor == vec3f(0.0)));
}

fn getUnstyledColor(point: Point, lod: f32, viewZ: f32, clip: vec4f) -> vec3f {
  switch COLOR_TYPE {
    case COLOR_HEIGHT: {
      let height = dot(node.worldHeight, vec4f(point.position, 1.0));
      let t = inverseMix(height, model.heightMin, model.heightMax);
      return blendWithPointColor(sampleGradient(t), point);
    }
    case COLOR_DEPTH: {
      return vec3f(-viewZ, 1.0 - clip.z / clip.w, 0.0);
    }
    case COLOR_INTENSITY: {
      return vec3f(getIntensity(point.intensity));
    }
    case COLOR_LOD: {
      return sampleGradient(lod / 10.0);
    }
    case COLOR_POINT_INDEX: {
      return unpack4x8unorm(point.index).rgb;
    }
    case COLOR_CLASSIFICATION: {
      return blendWithPointColor(getClassificationColor(point.classification).rgb, point);
    }
    default: {
      return point.color;
    }
  }
}

fn isClipped(viewPosition: vec3f) -> bool {
  for (var i = 0u; i < model.clippingPlaneCount; i++) {
    if (dot(clippingPlanes[i], vec4f(viewPosition, 1.0)) < 0.0) {
      return true;
    }
  }
  return false;
}

fn getColor(point: Point, lod: f32, projected: ProjectedPoint) -> vec3f {
  let color = getUnstyledColor(point, lod, projected.viewPosition.z, projected.clip);
  let styleColor = unpack4x8unorm(objectStyles[point.objectId]).rgb;
  if (COLOR_TYPE != COLOR_POINT_INDEX && any(styleColor > vec3f(0.0))) {
    return styleColor * 0.8 + color * 0.2;
  }
  return color;
}

fn projectPoint(point: Point, lod: f32) -> ProjectedPoint {
  var result: ProjectedPoint;
  let isObjectVisible = ((objectStyles[point.objectId] >> 24u) & 1u) == 1u;
  if (!isObjectVisible || getClassificationColor(point.classification).a == 0.0) {
    return result;
  }

  let viewPosition = (node.modelView * vec4f(point.position, 1.0)).xyz;
  let clip = model.projection * vec4f(viewPosition, 1.0);
  if (clip.w <= 0.0 || clip.z < 0.0 || clip.z > clip.w || isClipped(viewPosition)) {
    return result;
  }

  let projectionFactor = -0.5 / (POINT_SIZE_RELATIVE_TO_SCREEN_HEIGHT * model.slope * viewPosition.z);
  let sizeScale = model.resolution.y * POINT_SIZE_RELATIVE_TO_SCREEN_HEIGHT;
  let size = model.size * sizeScale;
  var pointSize = size;
  if (SIZE_TYPE == SIZE_ATTENUATED) {
    pointSize = size * model.spacing * projectionFactor;
  } else if (SIZE_TYPE == SIZE_ADAPTIVE) {
    pointSize = 4.0 * size * model.spacing / exp2(lod) * projectionFactor;
  }
  pointSize = min(max(pointSize, model.minSize * sizeScale), model.maxSize * sizeScale);

  // WebGL draws every point at least one pixel wide
  let pixelSize = max(pointSize, 1.0);
  if (any(abs(clip.xy) > clip.w * (1.0 + pixelSize / model.resolution))) {
    return result;
  }
  return ProjectedPoint(true, viewPosition, clip, pixelSize, pointSize / projectionFactor);
}

fn isOutsideShape(pointCoord: vec2f) -> bool {
  if (SHAPE == SHAPE_SQUARE) {
    return any(pointCoord > vec2f(1.0));
  }
  return dot(pointCoord, pointCoord) > 1.0;
}
