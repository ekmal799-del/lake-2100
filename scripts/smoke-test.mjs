import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ktx2': 'image/ktx2',
  '.bin': 'application/octet-stream',
};

function findChrome() {
  for (const bin of CHROME_CANDIDATES) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  throw new Error('No Chrome/Chromium binary found for WebGPU smoke test.');
}

function findLavapipeIcd() {
  const icdDir = '/usr/share/vulkan/icd.d';
  if (!fs.existsSync(icdDir)) return null;
  const match = fs.readdirSync(icdDir).find((f) => f.includes('lvp') && f.endsWith('.json'));
  return match ? path.join(icdDir, match) : null;
}

function startStaticServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let urlPath = (req.url || '/').split('?')[0];
      if (urlPath.startsWith('/lake-2100')) {
        urlPath = urlPath.slice('/lake-2100'.length) || '/';
      }
      if (urlPath === '/') urlPath = '/index.html';
      const filePath = path.join(distDir, urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          Connection: 'close',
        });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404, { Connection: 'close' });
        res.end('Not Found');
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0 });
    });
  });
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const addr = probe.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9237;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.openPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (err) => reject(err));
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
    this.ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) {
        reject(new Error('CDP WebSocket closed unexpectedly'));
      }
      this.pending.clear();
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  async send(method, params = {}, timeoutMs = 120_000) {
    await this.openPromise;
    const id = this.nextId++;
    let timer = null;
    const call = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${timeoutMs} ms) in ${method}`));
      }, timeoutMs);
    });
    return Promise.race([call, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  async evalJson(expression, timeoutMs = 120_000) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs,
    );
    if (res.exceptionDetails) {
      throw new Error(
        `Page exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description ?? ''}`,
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function captureAndVerifyFrame(cdp, label, captureDir, fileName) {
  const result = await cdp.evalJson(`(async () => {
    const dataUrl = await window.__LAKE2100__.capturePngAsync();
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let minLuma = 255;
    let maxLuma = 0;
    let nonBlack = 0;
    const buckets = new Set();
    for (let i = 0; i < d.length; i += 16) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
      if (luma > 2) nonBlack += 1;
      if (luma < minLuma) minLuma = luma;
      if (luma > maxLuma) maxLuma = luma;
      buckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    }
    return {
      width: img.width,
      height: img.height,
      minLuma,
      maxLuma,
      nonBlack,
      colorBuckets: buckets.size,
      base64: dataUrl.split(',')[1] || '',
    };
  })()`);

  if (captureDir && result.base64) {
    fs.writeFileSync(path.join(captureDir, fileName), Buffer.from(result.base64, 'base64'));
  }

  console.log(
    `[WEBGPU PIXEL CHECK: ${label}] ${result.width}x${result.height} | luma ${result.minLuma}-${result.maxLuma} | colorBuckets=${result.colorBuckets}`,
  );
  if (result.nonBlack === 0 || result.maxLuma - result.minLuma < 8 || result.colorBuckets < 4) {
    throw new Error(`Blank or flat WebGPU frame detected for ${label}: ${JSON.stringify({ ...result, base64: '...' })}`);
  }
}

async function main() {
  const chromeBin = findChrome();
  const lvpIcd = findLavapipeIcd();
  const distDir = path.resolve('dist');
  const captureDir = process.env.CAPTURE_DIR || '';
  if (captureDir) fs.mkdirSync(captureDir, { recursive: true });

  const { server, port } = await startStaticServer(distDir);
  const cdpPort = await findFreePort();
  let chrome = null;
  let cdp = null;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const baseUrl = `http://127.0.0.1:${port}/lake-2100/`;
    const chromeEnv = lvpIcd
      ? { ...process.env, VK_ICD_FILENAMES: lvpIcd, VK_DRIVER_FILES: lvpIcd }
      : { ...process.env };

    const chromeFlags = [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--ignore-gpu-blocklist',
      '--window-size=848,600',
      `--remote-debugging-port=${cdpPort}`,
    ];
    if (lvpIcd) {
      chromeFlags.push('--use-gl=angle', '--use-angle=vulkan');
    } else {
      chromeFlags.push('--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader');
    }
    chromeFlags.push('about:blank');

    console.log(`Launching headless Chrome WebGPU (ICD=${lvpIcd ?? 'default'})...`);
    chrome = spawn(chromeBin, chromeFlags, {
      env: chromeEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const killChromeGroup = () => {
      if (chrome?.pid) {
        try {
          process.kill(-chrome.pid, 'SIGKILL');
        } catch {
          try {
            chrome.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
      }
    };
    process.on('SIGINT', () => {
      killChromeGroup();
      process.exit(130);
    });
    process.on('SIGTERM', () => {
      killChromeGroup();
      process.exit(143);
    });

    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`);
    const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    const target = pages.find((p) => p.type === 'page');
    if (!target?.webSocketDebuggerUrl) throw new Error('No debuggable Chrome page found');

    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 848,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });

    cdp.on('Runtime.consoleAPICalled', (p) => {
      const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      if (p.type === 'error') {
        console.error('[PAGE CONSOLE ERROR]', text);
        consoleErrors.push(text);
      } else if (p.type === 'warning') {
        console.warn('[PAGE CONSOLE WARN]', text);
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      const msg = p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'Unknown exception';
      console.error('[PAGE EXCEPTION]', msg);
      pageErrors.push(msg);
    });

    await cdp.send('Page.navigate', { url: `${baseUrl}?view=1&freeze=1` });

    let ready = false;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 45000) {
      ready = Boolean(await cdp.evalJson('Boolean(window.__LAKE2100__ && window.__LAKE2100__.ready)'));
      if (ready) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!ready) {
      const bodyText = await cdp.evalJson('document.body.innerText');
      throw new Error(`App did not reach ready state within 45s. Body: ${bodyText}`);
    }

    await new Promise((r) => setTimeout(r, 900));

    const simpleState = await cdp.evalJson(`({
      backend: window.__LAKE2100__.backend,
      telemetry: window.__LAKE2100__.getTelemetry(),
      pacing: window.__LAKE2100__.getPacing(),
      errors: window.__LAKE2100__.getErrors(),
    })`);
    console.log('=== SIMPLE TERRAIN WEBGPU SMOKE ===');
    console.log(JSON.stringify(simpleState, null, 2));

    if (simpleState.backend !== 'WebGPU') {
      throw new Error(`Expected WebGPU backend, got: ${simpleState.backend}`);
    }
    if (
      simpleState.telemetry.mainTriangles <= 0 ||
      simpleState.telemetry.shadowTriangles <= 0 ||
      simpleState.telemetry.reflectionTriangles <= 0
    ) {
      throw new Error('Expected non-zero separate main, shadow, and reflection triangles on Simple Terrain');
    }

    await captureAndVerifyFrame(cdp, 'Phase 2 Morning View 1', captureDir, 'phase2-morning-view1.png');

    // Verify Phase 2 Dawn, Noon, and Night lighting states render cleanly without blank frames
    for (const [label, hours, weather, fname] of [
      ['Phase 2 Dawn View 3', 5.05, 'mist', 'phase2-dawn-view3.png'],
      ['Phase 2 Noon View 3', 12.5, 'clear', 'phase2-noon-view3.png'],
      ['Phase 2 Night View 3', 23.5, 'clear', 'phase2-night-view3.png'],
    ]) {
      await cdp.evalJson(`(async () => {
        window.__LAKE2100__.setView(3);
        window.__LAKE2100__.setWeather(${JSON.stringify(weather)});
        window.__LAKE2100__.setTime(${hours});
        await window.__LAKE2100__.renderFramesAsync(4);
      })()`);
      await captureAndVerifyFrame(cdp, label, captureDir, fname);
    }
    await cdp.evalJson(`(async () => {
      window.__LAKE2100__.setView(1);
      window.__LAKE2100__.setWeather('mist');
      window.__LAKE2100__.setTime(6.25);
      await window.__LAKE2100__.renderFramesAsync(3);
    })()`);

    // 20x Performance <-> Quality mode switch zero-leak check (Section 11)
    // A switch itself takes about 0.4 s; the software renderer then compiles the new shaders on the CPU,
    // which takes several seconds each time and has nothing to do with leaks
    const leakResult = await cdp.evalJson('window.__LAKE2100__.runModeSwitchLeakTest(20)', 480_000);
    console.log('=== 20x MODE SWITCH ZERO-LEAK TEST ===');
    console.log(JSON.stringify(leakResult, null, 2));
    if (leakResult.leaked) {
      throw new Error(`Memory leak detected across 20 mode switches: ${JSON.stringify(leakResult)}`);
    }

    // Synthetic Stress Scene: Performance (1.0x and 0.75x) + Quality (1.0x)
    await cdp.evalJson('window.__LAKE2100__.setScene("synthetic-stress")');
    await cdp.evalJson('window.__LAKE2100__.setMode("performance")');
    await new Promise((r) => setTimeout(r, 700));
    await captureAndVerifyFrame(cdp, 'Synthetic Stress Perf View 1', captureDir, 'phase1-stress-perf-webgpu-view1.png');
    const stressPerf = await cdp.evalJson('window.__LAKE2100__.getTelemetry()');
    console.log('=== SYNTHETIC STRESS (PERFORMANCE 1.0x) ===');
    console.log(JSON.stringify(stressPerf, null, 2));

    if (stressPerf.mainTriangles > 1_200_000 || stressPerf.mainTriangles < 700_000) {
      throw new Error(`Perf stress mainTriangles out of expected range (700k..1.2M): ${stressPerf.mainTriangles}`);
    }
    if (stressPerf.totalDrawCalls > 250) {
      throw new Error(`Perf stress totalDrawCalls exceeded 250 cap: ${stressPerf.totalDrawCalls}`);
    }

    await cdp.evalJson('window.__LAKE2100__.setOutputScale(0.75)');
    await new Promise((r) => setTimeout(r, 400));
    const stressPerf075 = await cdp.evalJson('window.__LAKE2100__.getTelemetry()');
    console.log('=== SYNTHETIC STRESS (PERFORMANCE 0.75x OUTPUT) ===');
    console.log(
      JSON.stringify({
        internal: `${stressPerf075.internalWidth}x${stressPerf075.internalHeight}`,
        output: `${stressPerf075.outputWidth}x${stressPerf075.outputHeight}`,
        outputScale: stressPerf075.outputScale,
      }),
    );
    if (stressPerf075.outputScale !== 0.75 || stressPerf075.outputWidth >= stressPerf.outputWidth) {
      throw new Error(`Expected 0.75x scaled output buffer, got ${JSON.stringify(stressPerf075)}`);
    }

    await cdp.evalJson('window.__LAKE2100__.setOutputScale(1.0)');
    await cdp.evalJson('window.__LAKE2100__.setMode("quality")');
    await new Promise((r) => setTimeout(r, 800));
    await captureAndVerifyFrame(cdp, 'Synthetic Stress Qual View 1', captureDir, 'phase1-stress-qual-webgpu-view1.png');
    const stressQual = await cdp.evalJson('window.__LAKE2100__.getTelemetry()');
    console.log('=== SYNTHETIC STRESS (QUALITY 1.0x) ===');
    console.log(JSON.stringify(stressQual, null, 2));

    if (stressQual.mainTriangles > 2_500_000 || stressQual.mainTriangles < 1_400_000) {
      throw new Error(`Quality stress mainTriangles out of expected range (1.4M..2.5M): ${stressQual.mainTriangles}`);
    }
    if (stressQual.totalDrawCalls > 400) {
      throw new Error(`Quality stress totalDrawCalls exceeded 400 cap: ${stressQual.totalDrawCalls}`);
    }

    // Verify formatted Synthetic Stress benchmark report (shortened duration for CI)
    const quickReport = await cdp.evalJson('window.__LAKE2100__.runQuickStressBenchmark(1.5)');
    console.log('=== QUICK SYNTHETIC STRESS REPORT PREVIEW ===');
    console.log(quickReport);
    for (const token of ['SYNTHETIC STRESS SCENE', 'Output Scale: 1.00x', 'Output Scale: 0.75x', 'Triangles (separate):', 'Errors (0):']) {
      if (!quickReport.includes(token)) {
        throw new Error(`Benchmark report missing expected section token: "${token}"`);
      }
    }
    if (quickReport.includes('Frames: 0')) {
      throw new Error('Benchmark report contained a segment with 0 counted frames!');
    }

    // Confirm returning to simple terrain after stress benchmark frees stress geometries/textures
    await new Promise((r) => setTimeout(r, 600));
    const afterBenchTel = await cdp.evalJson('window.__LAKE2100__.getTelemetry()');
    console.log('=== POST-STRESS MEMORY RECOVERY ===');
    console.log(
      JSON.stringify({
        textures: afterBenchTel.textureCount,
        geometries: afterBenchTel.geometryCount,
        gpuMemoryMB: Number((afterBenchTel.gpuMemoryEstimatedBytes / 1_000_000).toFixed(1)),
      }),
    );
    if (
      afterBenchTel.geometryCount > leakResult.afterGeometries + 2 ||
      afterBenchTel.textureCount > leakResult.afterTextures + 2
    ) {
      throw new Error(
        `Stress scene resources leaked after teardown: baseline=(tex:${leakResult.afterTextures}, geo:${leakResult.afterGeometries}), after=(tex:${afterBenchTel.textureCount}, geo:${afterBenchTel.geometryCount})`,
      );
    }

    const appErrors = await cdp.evalJson('window.__LAKE2100__.getErrors()');
    if (consoleErrors.length > 0 || pageErrors.length > 0 || appErrors.length > 0) {
      throw new Error(
        `Runtime errors detected!\nConsole: ${JSON.stringify(consoleErrors)}\nPage: ${JSON.stringify(pageErrors)}\nApp: ${JSON.stringify(appErrors)}`,
      );
    }

    console.log('ALL PHASE 2 WEBGPU SMOKE, PIXEL, BUDGET, REPORT & LEAK CHECKS PASSED.');
  } finally {
    if (cdp) cdp.close();
    if (chrome?.pid) {
      try {
        process.kill(-chrome.pid, 'SIGKILL');
      } catch {
        chrome.kill('SIGKILL');
      }
    }
    server.closeAllConnections?.();
    server.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
