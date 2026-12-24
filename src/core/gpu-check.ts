export interface GpuAdapterSummary {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly isFallbackAdapter: boolean;
  readonly features: readonly string[];
  readonly hasTimestampQuery: boolean;
  readonly hasRg11b10ufloatRenderable: boolean;
  readonly hasClipDistances: boolean;
  readonly hasAstc: boolean;
  readonly hasFloat32Filterable: boolean;
  readonly maxTextureDimension2D: number;
  readonly maxColorAttachments: number;
  readonly maxBufferSize: number;
}

export type GpuProbeResult =
  | {
      readonly ok: true;
      readonly backend: 'webgpu';
      readonly adapterSummary: GpuAdapterSummary;
    }
  | {
      readonly ok: true;
      readonly backend: 'webgl2-qa';
      readonly adapterSummary: GpuAdapterSummary;
    }
  | {
      readonly ok: false;
      readonly code: 'insecure-context' | 'no-navigator-gpu' | 'no-adapter' | 'probe-error';
      readonly titleAr: string;
      readonly reasonAr: string;
      readonly technicalDetail: string;
    };

export async function probeWebGpuSupport(allowWebGlQaFallback: boolean): Promise<GpuProbeResult> {
  if (allowWebGlQaFallback) {
    return {
      ok: true,
      backend: 'webgl2-qa',
      adapterSummary: {
        vendor: 'webgl2-qa',
        architecture: 'webgl2-fallback',
        device: 'QA Layout Fallback (?backend=webgl)',
        description: 'Explicit WebGL 2 QA layout capture mode',
        isFallbackAdapter: true,
        features: [],
        hasTimestampQuery: false,
        hasRg11b10ufloatRenderable: false,
        hasClipDistances: false,
        hasAstc: false,
        hasFloat32Filterable: false,
        maxTextureDimension2D: 4096,
        maxColorAttachments: 4,
        maxBufferSize: 0,
      },
    };
  }

  if (!window.isSecureContext) {
    return {
      ok: false,
      code: 'insecure-context',
      titleAr: 'يتطلب WebGPU اتصالاً آمناً (HTTPS)',
      reasonAr: 'هذه الصفحة مفتوحة عبر اتصال غير آمن. يرجى فتح رابط GitHub Pages الآمن (HTTPS) لتشغيل بحيرة 2100.',
      technicalDetail: `window.isSecureContext === false (origin: ${window.location.origin})`,
    };
  }

  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
    return {
      ok: false,
      code: 'no-navigator-gpu',
      titleAr: 'المتصفح لا يدعم WebGPU حالياً',
      reasonAr:
        'يعتمد مشروع بحيرة 2100 على تقنية WebGPU. يرجى استخدام أحدث إصدار من متصفح Google Chrome على Android والتأكد من تفعيل تسريع الرسوميات.',
      technicalDetail: `navigator.gpu is undefined | UA: ${navigator.userAgent}`,
    };
  }

  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return {
        ok: false,
        code: 'no-adapter',
        titleAr: 'لم يتم العثور على محوّل رسوميات WebGPU',
        reasonAr:
          'المتصفح يدعم WebGPU لكنه لم يتمكن من الوصول إلى معالج الرسوميات. تأكد من تحديث Chrome وعدم حظر تسريع الأجهزة على جهازك.',
        technicalDetail: `navigator.gpu.requestAdapter() returned null | UA: ${navigator.userAgent}`,
      };
    }

    const info = adapter.info as GPUAdapterInfo & { isFallbackAdapter?: boolean };
    const features = Array.from(adapter.features);
    const isFallback =
      Boolean(info?.isFallbackAdapter) ||
      (info?.architecture?.toLowerCase().includes('swiftshader') ?? false);

    return {
      ok: true,
      backend: 'webgpu',
      adapterSummary: {
        vendor: info?.vendor || 'unknown',
        architecture: info?.architecture || 'unknown',
        device: info?.device || '',
        description: info?.description || '',
        isFallbackAdapter: isFallback,
        features,
        hasTimestampQuery: adapter.features.has('timestamp-query'),
        hasRg11b10ufloatRenderable: adapter.features.has('rg11b10ufloat-renderable'),
        hasClipDistances: adapter.features.has('clip-distances'),
        hasAstc: adapter.features.has('texture-compression-astc'),
        hasFloat32Filterable: adapter.features.has('float32-filterable'),
        maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
        maxColorAttachments: adapter.limits.maxColorAttachments,
        maxBufferSize: adapter.limits.maxBufferSize,
      },
    };
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return {
      ok: false,
      code: 'probe-error',
      titleAr: 'حدث خطأ أثناء تهيئة WebGPU',
      reasonAr: 'تعذّر فحص محوّل الرسوميات على الجهاز. يمكنك نسخ تفاصيل الخطأ أدناه وإرسالها للمتابعة.',
      technicalDetail: detail,
    };
  }
}
