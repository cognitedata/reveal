// Copies the points drawn by pointcloudCompute.wgsl into the color and depth textures

struct Pixel {
  depth: u32,
  color: u32,
};

@group(0) @binding(0) var<storage, read> pixels: array<Pixel>;
@group(0) @binding(1) var<uniform> width: u32;

struct Output {
  @location(0) color: vec4f,
  @builtin(frag_depth) depth: f32,
};

@vertex fn vertexMain(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
  return vec4f(f32(vertex & 1u) * 4.0 - 1.0, f32(vertex >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment fn fragmentMain(@builtin(position) position: vec4f) -> Output {
  let pixel = pixels[u32(position.y) * width + u32(position.x)];
  if (pixel.depth == 0u) {
    discard;
  }
  return Output(unpack4x8unorm(pixel.color), bitcast<f32>(pixel.depth));
}
