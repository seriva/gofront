struct Uniforms {
	angle: f32,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexOut {
	@builtin(position) pos: vec4<f32>,
	@location(0) color: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> VertexOut {
	var positions = array<vec2<f32>, 3>(
		vec2<f32>(0.0, 0.65),
		vec2<f32>(-0.58, -0.45),
		vec2<f32>(0.58, -0.45),
	);
	var colors = array<vec3<f32>, 3>(
		vec3<f32>(0.0, 0.68, 0.85),
		vec3<f32>(0.65, 0.55, 0.98),
		vec3<f32>(0.43, 0.91, 0.72),
	);

	let p = positions[idx];
	let c = cos(uniforms.angle);
	let s = sin(uniforms.angle);
	let rotated = vec2<f32>(p.x * c - p.y * s, p.x * s + p.y * c);

	var out: VertexOut;
	out.pos = vec4<f32>(rotated, 0.0, 1.0);
	out.color = colors[idx];
	return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
	return vec4<f32>(in.color, 1.0);
}
