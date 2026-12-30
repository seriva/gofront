package main

import (
	_ "embed"
	"gofront/dom"
	"gofront/webgpu"
	"math"
)

//go:embed shader.wgsl
var shaderSource string

const (
	gpuUsageCopyDst = 0x08
	gpuUsageUniform = 0x40
)

var (
	device      webgpu.Device
	ctx         webgpu.CanvasContext
	pipeline    webgpu.RenderPipeline
	uniformBuf  webgpu.Buffer
	bindGroup   webgpu.BindGroup
	uniformData = []float32{0, 0, 0, 0}
	angle       float32
)

func setStatus(msg string) {
	el := document.getElementById("gpu-status")
	if el != nil {
		el.textContent = msg
	}
}

func renderFrame(now float64) {
	angle += 0.015
	if float64(angle) > 2*math.Pi {
		angle -= float32(2 * math.Pi)
	}
	uniformData[0] = angle
	device.queue.writeBuffer(uniformBuf, 0, uniformData)

	encoder := device.createCommandEncoder()
	pass := encoder.beginRenderPass(map[string]any{
		"colorAttachments": []webgpu.RenderPassColorAttachment{
			map[string]any{
				"view":       ctx.getCurrentTexture().createView(),
				"clearValue": map[string]any{"r": 0.05, "g": 0.06, "b": 0.08, "a": 1.0},
				"loadOp":     "clear",
				"storeOp":    "store",
			},
		},
	})
	pass.setPipeline(pipeline)
	pass.setBindGroup(0, bindGroup)
	pass.draw(3)
	pass.end()

	device.queue.submit([]webgpu.CommandBuffer{encoder.finish()})
	requestAnimationFrame(renderFrame)
}

async func main() {
	if navigator.gpu == nil {
		setStatus("WebGPU unavailable in this browser")
		return
	}

	adapter := await navigator.gpu.requestAdapter()
	if adapter == nil {
		setStatus("WebGPU unavailable (no adapter)")
		return
	}

	device = await adapter.requestDevice()
	canvas := document.getElementById("gpucanvas").(dom.HTMLCanvasElement)
	ctx = canvas.getContext("webgpu").(webgpu.CanvasContext)
	format := navigator.gpu.getPreferredCanvasFormat()

	ctx.configure(map[string]any{
		"device":    device,
		"format":    format,
		"alphaMode": "premultiplied",
	})

	shader := device.createShaderModule(map[string]any{
		"code": shaderSource,
	})

	pipeline = device.createRenderPipeline(map[string]any{
		"layout": "auto",
		"vertex": map[string]any{
			"module":     shader,
			"entryPoint": "vs_main",
		},
		"fragment": map[string]any{
			"module":     shader,
			"entryPoint": "fs_main",
			"targets": []webgpu.ColorTargetState{
				map[string]any{"format": format},
			},
		},
		"primitive": map[string]any{
			"topology": "triangle-list",
		},
	})

	uniformBuf = device.createBuffer(map[string]any{
		"size":  16,
		"usage": gpuUsageUniform | gpuUsageCopyDst,
	})

	bindGroup = device.createBindGroup(map[string]any{
		"layout": pipeline.getBindGroupLayout(0),
		"entries": []webgpu.BindGroupEntry{
			map[string]any{
				"binding":  0,
				"resource": map[string]any{"buffer": uniformBuf},
			},
		},
	})

	setStatus("Running")
	requestAnimationFrame(renderFrame)
}
