import type * as THREE from 'three/webgpu';

interface WebGpuBackendInternals {
  isWebGPUBackend?: boolean;
  device?: GPUDevice;
  context?: GPUCanvasContext;
}

/**
 * Captures the currently rendered WebGPU swapchain texture as a lossless PNG data URL.
 * Must be invoked synchronously right after renderFrame() before yielding to presentation
 * so copyTextureToBuffer reads exact post-TAAU/AgX pixels across Android & headless Vulkan.
 */
export async function captureWebGpuSwapchainPngAsync(
  renderer: THREE.WebGPURenderer,
): Promise<string> {
  const backend = renderer.backend as unknown as WebGpuBackendInternals;
  if (backend.isWebGPUBackend && backend.device && backend.context) {
    const tex = backend.context.getCurrentTexture();
    const { width, height } = tex;
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const readBuffer = backend.device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = backend.device.createCommandEncoder();
    encoder.copyTextureToBuffer(
      { texture: tex },
      { buffer: readBuffer, bytesPerRow },
      { width, height },
    );
    backend.device.queue.submit([encoder.finish()]);
    await readBuffer.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(readBuffer.getMappedRange());
    const rgba = new Uint8ClampedArray(width * height * 4);
    const isBgra = tex.format === 'bgra8unorm' || tex.format === 'bgra8unorm-srgb';
    for (let y = 0; y < height; y += 1) {
      const sOff = y * bytesPerRow;
      const dOff = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const si = sOff + x * 4;
        const di = dOff + x * 4;
        rgba[di] = src[si + (isBgra ? 2 : 0)] ?? 0;
        rgba[di + 1] = src[si + 1] ?? 0;
        rgba[di + 2] = src[si + (isBgra ? 0 : 2)] ?? 0;
        rgba[di + 3] = 255;
      }
    }
    readBuffer.unmap();
    readBuffer.destroy();
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const ctx2d = offscreen.getContext('2d');
    if (ctx2d) {
      ctx2d.putImageData(new ImageData(rgba, width, height), 0, 0);
      return offscreen.toDataURL('image/png');
    }
  }
  return renderer.domElement.toDataURL('image/png');
}

export function downloadDataUrlPng(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  link.click();
}
