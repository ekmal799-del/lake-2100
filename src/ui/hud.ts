import type { BenchmarkSceneKind, GraphicsModeId } from '../config/types.ts';
import { APP_PHASE } from '../config/version.ts';
import type { WeatherId } from '../debug/camera-views.ts';
import type { StickVisualState } from '../player/input.ts';
import { copyTextSafe } from './error-panel.ts';
import {
  createTimeWeatherSection,
  type TimeSpeedMode,
  type TimeWeatherSectionHandle,
} from './time-controls.ts';

export interface HudCallbacks {
  readonly onModeChange: (mode: GraphicsModeId) => void;
  readonly onSceneChange: (scene: BenchmarkSceneKind) => void;
  readonly onTimeChange: (hours: number) => void;
  readonly onTimeSpeedChange: (speed: TimeSpeedMode) => void;
  readonly onWeatherChange: (weather: WeatherId) => void;
  readonly onSensitivityChange: (value: number) => void;
  readonly onBobToggle: (enabled: boolean) => void;
  readonly onStartSimpleBenchmark: () => void;
  readonly onStartStressBenchmark: () => void;
  readonly onStartEndurance: (mode: GraphicsModeId, scene: BenchmarkSceneKind) => void;
  readonly onCancelBenchmark: () => void;
  readonly onCapturePhoto: () => void;
  readonly onToggleFullscreen: () => void;
  readonly onResetPosition: () => void;
  readonly onTriggerErrorPanelTest: () => void;
}

/**
 * Minimal Arabic RTL HUD (Section 8 + Section 10 + Phase 0 Correction #4):
 * - Single floating menu button; fades out softly after 4 seconds of inactivity.
 * - Top-layer <dialog> settings panel with >=48px touch targets & safe-area insets.
 * - Time-of-day slider, 5 Section-6 presets, time flow speed, and weather selector.
 * - Separate buttons for Main World Benchmark, Synthetic Stress Benchmark (1.0x & 0.75x TAAU),
 *   and single-mode user-selected 10-minute Endurance Test.
 * - Prominent "نسخ التقرير" (Copy Report) button on benchmark completion.
 */
export class LakeHud {
  private readonly root: HTMLDivElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly stressBadge: HTMLDivElement;
  private readonly stickBase: HTMLDivElement;
  private readonly stickKnob: HTMLDivElement;

  private readonly settingsDialog: HTMLDialogElement;
  private readonly reportDialog: HTMLDialogElement;
  private readonly reportPre: HTMLPreElement;
  private readonly reportTitle: HTMLHeadingElement;
  private readonly reportCopyBtn: HTMLButtonElement;

  private readonly benchBanner: HTMLDivElement;
  private readonly benchLabelEl: HTMLSpanElement;
  private readonly benchStatsEl: HTMLSpanElement;
  private readonly benchProgressFill: HTMLDivElement;

  private readonly telemetryBox: HTMLDivElement;
  private readonly timeWeather: TimeWeatherSectionHandle;
  private readonly perfModeBtn: HTMLButtonElement;
  private readonly qualModeBtn: HTMLButtonElement;
  private readonly simpleSceneBtn: HTMLButtonElement;
  private readonly stressSceneBtn: HTMLButtonElement;
  private readonly endurPerfBtn: HTMLButtonElement;
  private readonly endurQualBtn: HTMLButtonElement;
  private readonly endurSimpleBtn: HTMLButtonElement;
  private readonly endurStressBtn: HTMLButtonElement;
  private readonly bobBtn: HTMLButtonElement;

  private enduranceMode: GraphicsModeId = 'performance';
  private enduranceScene: BenchmarkSceneKind = 'synthetic-stress';
  private fadeTimerId: number | null = null;
  private currentReportText = '';

  constructor(
    parent: HTMLElement,
    initialMode: GraphicsModeId,
    initialScene: BenchmarkSceneKind,
    initialTimeHours: number,
    initialTimeSpeed: TimeSpeedMode,
    initialWeather: WeatherId,
    callbacks: HudCallbacks,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root';

    // Single minimal menu button
    this.menuBtn = document.createElement('button');
    this.menuBtn.className = 'hud-menu-btn hud-auto-fade hud-interactive';
    this.menuBtn.type = 'button';
    this.menuBtn.setAttribute('aria-label', 'فتح قائمة الإعدادات والاختبارات');
    this.menuBtn.textContent = 'القائمة';
    this.menuBtn.addEventListener('click', () => {
      this.openSettings();
    });

    // Clear permanent badge whenever the labelled Synthetic Stress Scene is active
    this.stressBadge = document.createElement('div');
    this.stressBadge.className = 'hud-stress-badge';
    this.stressBadge.textContent = 'مشهد ضغط اصطناعي — Synthetic Stress';
    this.stressBadge.hidden = initialScene !== 'synthetic-stress';

    // Floating virtual stick indicators
    this.stickBase = document.createElement('div');
    this.stickBase.className = 'touch-stick-base';
    this.stickKnob = document.createElement('div');
    this.stickKnob.className = 'touch-stick-knob';

    // Benchmark progress banner
    this.benchBanner = document.createElement('div');
    this.benchBanner.className = 'bench-banner hud-interactive';
    this.benchBanner.hidden = true;

    const bannerRow = document.createElement('div');
    bannerRow.className = 'bench-banner-row';

    this.benchLabelEl = document.createElement('span');
    this.benchStatsEl = document.createElement('span');
    this.benchStatsEl.className = 'muted-note';

    const cancelBenchBtn = document.createElement('button');
    cancelBenchBtn.className = 'danger';
    cancelBenchBtn.type = 'button';
    cancelBenchBtn.textContent = 'إيقاف الاختبار';
    cancelBenchBtn.addEventListener('click', () => callbacks.onCancelBenchmark());

    bannerRow.append(this.benchLabelEl, cancelBenchBtn);

    const track = document.createElement('div');
    track.className = 'bench-progress-track';
    this.benchProgressFill = document.createElement('div');
    this.benchProgressFill.className = 'bench-progress-fill';
    track.append(this.benchProgressFill);

    this.benchBanner.append(bannerRow, this.benchStatsEl, track);

    // Top-layer settings <dialog>
    this.settingsDialog = document.createElement('dialog');
    this.settingsDialog.className = 'lake-dialog hud-interactive';
    this.settingsDialog.setAttribute('aria-label', 'إعدادات بحيرة 2100');
    this.settingsDialog.addEventListener('click', (e) => {
      if (e.target === this.settingsDialog) this.settingsDialog.close();
    });

    const drawer = document.createElement('div');
    drawer.className = 'drawer-shell';

    const header = document.createElement('div');
    header.className = 'drawer-header';
    const h2 = document.createElement('h2');
    h2.textContent = `بحيرة 2100 — المرحلة ${APP_PHASE}`;
    const closeDrawerBtn = document.createElement('button');
    closeDrawerBtn.type = 'button';
    closeDrawerBtn.setAttribute('aria-label', 'إغلاق القائمة');
    closeDrawerBtn.textContent = 'إغلاق';
    closeDrawerBtn.addEventListener('click', () => this.settingsDialog.close());
    header.append(h2, closeDrawerBtn);

    // Time-of-day & Sky Weather section (Phase 2)
    this.timeWeather = createTimeWeatherSection(
      initialTimeHours,
      initialTimeSpeed,
      initialWeather,
      {
        onTimeChange: callbacks.onTimeChange,
        onTimeSpeedChange: callbacks.onTimeSpeedChange,
        onWeatherChange: callbacks.onWeatherChange,
      },
    );

    // Graphics mode section
    const modeSec = this.makeSection('وضع الرسوميات');
    const modeRow = document.createElement('div');
    modeRow.className = 'btn-row';
    this.perfModeBtn = this.makeBtn('الأداء (60/72 fps)', () => {
      callbacks.onModeChange('performance');
      this.setActiveMode('performance');
    });
    this.qualModeBtn = this.makeBtn('الجودة (30/36 fps)', () => {
      callbacks.onModeChange('quality');
      this.setActiveMode('quality');
    });
    modeRow.append(this.perfModeBtn, this.qualModeBtn);
    modeSec.append(modeRow);

    // Scene switcher (Main Landscape vs Labelled Synthetic Stress Scene)
    const sceneSec = this.makeSection('المشهد النشط');
    const sceneRow = document.createElement('div');
    sceneRow.className = 'btn-row';
    this.simpleSceneBtn = this.makeBtn('بحيرة 2100 (المشهد الرئيسي)', () => {
      callbacks.onSceneChange('simple-terrain');
      this.setActiveScene('simple-terrain');
    });
    this.stressSceneBtn = this.makeBtn('مشهد الضغط الاصطناعي', () => {
      callbacks.onSceneChange('synthetic-stress');
      this.setActiveScene('synthetic-stress');
    });
    sceneRow.append(this.simpleSceneBtn, this.stressSceneBtn);
    sceneSec.append(sceneRow);

    // Benchmarks & single-mode endurance section (Section 10 + Correction #4)
    const benchSec = this.makeSection('اختبارات الأداء والتحمل على الجهاز');

    const simpleBenchBtn = this.makeBtn(
      'اختبار المشهد الرئيسي (90 ثانية × الوضعين)',
      () => {
        this.settingsDialog.close();
        callbacks.onStartSimpleBenchmark();
      },
      'primary',
    );

    const stressBenchBtn = this.makeBtn(
      'اختبار الضغط الاصطناعي (1.0× و 0.75× TAAU)',
      () => {
        this.settingsDialog.close();
        callbacks.onStartStressBenchmark();
      },
      'primary',
    );

    const endurLabel = document.createElement('p');
    endurLabel.className = 'muted-note';
    endurLabel.textContent = 'اختر وضعاً واحداً لاختبار التحمل (10 دقائق — الدقيقة 1 مقابل 10):';

    const endurModeRow = document.createElement('div');
    endurModeRow.className = 'btn-row';
    this.endurPerfBtn = this.makeBtn('تحمل: الأداء', () => {
      this.enduranceMode = 'performance';
      this.syncEnduranceButtons();
    });
    this.endurQualBtn = this.makeBtn('تحمل: الجودة', () => {
      this.enduranceMode = 'quality';
      this.syncEnduranceButtons();
    });
    endurModeRow.append(this.endurPerfBtn, this.endurQualBtn);

    const endurSceneRow = document.createElement('div');
    endurSceneRow.className = 'btn-row';
    this.endurSimpleBtn = this.makeBtn('على: المشهد الرئيسي', () => {
      this.enduranceScene = 'simple-terrain';
      this.syncEnduranceButtons();
    });
    this.endurStressBtn = this.makeBtn('على: مشهد الضغط', () => {
      this.enduranceScene = 'synthetic-stress';
      this.syncEnduranceButtons();
    });
    endurSceneRow.append(this.endurSimpleBtn, this.endurStressBtn);

    const startEndurBtn = this.makeBtn('بدء اختبار التحمل (10 دقائق)', () => {
      this.settingsDialog.close();
      callbacks.onStartEndurance(this.enduranceMode, this.enduranceScene);
    });

    benchSec.append(
      simpleBenchBtn,
      stressBenchBtn,
      endurLabel,
      endurModeRow,
      endurSceneRow,
      startEndurBtn,
    );

    // Controls & display section
    const ctrlSec = this.makeSection('التحكم والعرض');
    const sensRow = document.createElement('label');
    sensRow.className = 'setting-row';
    const sensText = document.createElement('span');
    sensText.textContent = 'حساسية النظر';
    const sensInput = document.createElement('input');
    sensInput.type = 'range';
    sensInput.min = '0.4';
    sensInput.max = '2.2';
    sensInput.step = '0.1';
    sensInput.value = '1.0';
    sensInput.addEventListener('input', () => {
      callbacks.onSensitivityChange(Number.parseFloat(sensInput.value));
    });
    sensRow.append(sensText, sensInput);

    let bobEnabled = true;
    this.bobBtn = this.makeBtn('حركة الكاميرا أثناء المشي: مفعّلة', () => {
      bobEnabled = !bobEnabled;
      this.bobBtn.textContent = bobEnabled
        ? 'حركة الكاميرا أثناء المشي: مفعّلة'
        : 'حركة الكاميرا أثناء المشي: متوقفة';
      callbacks.onBobToggle(bobEnabled);
    });

    const utilRow = document.createElement('div');
    utilRow.className = 'btn-row';
    const fsBtn = this.makeBtn('ملء الشاشة', () => callbacks.onToggleFullscreen());
    const photoBtn = this.makeBtn('وضع التصوير (حفظ صورة)', () => {
      this.settingsDialog.close();
      callbacks.onCapturePhoto();
    });
    const resetPosBtn = this.makeBtn('العودة لنقطة البداية', () => {
      this.settingsDialog.close();
      callbacks.onResetPosition();
    });
    const testErrBtn = this.makeBtn('اختبار لوحة الأخطاء', () => {
      this.settingsDialog.close();
      callbacks.onTriggerErrorPanelTest();
    });
    utilRow.append(fsBtn, photoBtn, resetPosBtn, testErrBtn);

    ctrlSec.append(sensRow, this.bobBtn, utilRow);

    // Live telemetry box
    const telSec = this.makeSection('معلومات الجهاز واللحظة');
    this.telemetryBox = document.createElement('div');
    this.telemetryBox.className = 'telemetry-box';
    this.telemetryBox.textContent = 'Initializing...';
    telSec.append(this.telemetryBox);

    drawer.append(header, this.timeWeather.element, modeSec, sceneSec, benchSec, ctrlSec, telSec);
    this.settingsDialog.append(drawer);

    // Report Modal <dialog> with one large "Copy report" button
    this.reportDialog = document.createElement('dialog');
    this.reportDialog.className = 'lake-dialog hud-interactive';
    this.reportDialog.setAttribute('aria-label', 'تقرير الأداء');

    const reportCard = document.createElement('div');
    reportCard.className = 'modal-card';
    this.reportTitle = document.createElement('h2');
    this.reportTitle.textContent = 'تقرير الاختبار جاهز';

    const reportHint = document.createElement('p');
    reportHint.className = 'muted-note';
    reportHint.textContent = 'اضغط الزر بالأسفل لنسخ التقرير كاملاً ثم الصقه لي في المحادثة.';

    this.reportPre = document.createElement('pre');
    this.reportPre.className = 'modal-pre';

    this.reportCopyBtn = document.createElement('button');
    this.reportCopyBtn.className = 'primary copy-big-btn';
    this.reportCopyBtn.type = 'button';
    this.reportCopyBtn.textContent = 'نسخ التقرير (Copy Report)';
    this.reportCopyBtn.addEventListener('click', () => {
      void copyTextSafe(this.currentReportText).then((ok) => {
        this.reportCopyBtn.textContent = ok
          ? 'تم نسخ التقرير بنجاح ✓'
          : 'حدد النص بالأسفل وانسخه';
        window.setTimeout(() => {
          this.reportCopyBtn.textContent = 'نسخ التقرير (Copy Report)';
        }, 2500);
      });
    });

    const closeReportBtn = this.makeBtn('إغلاق التقرير', () => this.reportDialog.close());
    reportCard.append(this.reportTitle, reportHint, this.reportPre, this.reportCopyBtn, closeReportBtn);
    this.reportDialog.append(reportCard);

    this.root.append(
      this.menuBtn,
      this.stressBadge,
      this.stickBase,
      this.stickKnob,
      this.benchBanner,
      this.settingsDialog,
      this.reportDialog,
    );
    parent.append(this.root);

    this.setActiveMode(initialMode);
    this.setActiveScene(initialScene);
    this.syncEnduranceButtons();
    this.bumpAutoFade();
  }

  private makeSection(title: string): HTMLElement {
    const sec = document.createElement('section');
    sec.className = 'drawer-section';
    const h3 = document.createElement('h3');
    h3.textContent = title;
    sec.append(h3);
    return sec;
  }

  private makeBtn(text: string, onClick: () => void, extraClass = ''): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    if (extraClass) btn.className = extraClass;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private syncEnduranceButtons(): void {
    this.endurPerfBtn.classList.toggle('active-choice', this.enduranceMode === 'performance');
    this.endurQualBtn.classList.toggle('active-choice', this.enduranceMode === 'quality');
    this.endurSimpleBtn.classList.toggle('active-choice', this.enduranceScene === 'simple-terrain');
    this.endurStressBtn.classList.toggle('active-choice', this.enduranceScene === 'synthetic-stress');
  }

  setActiveMode(mode: GraphicsModeId): void {
    this.perfModeBtn.classList.toggle('active-choice', mode === 'performance');
    this.qualModeBtn.classList.toggle('active-choice', mode === 'quality');
  }

  setActiveScene(scene: BenchmarkSceneKind): void {
    this.simpleSceneBtn.classList.toggle('active-choice', scene === 'simple-terrain');
    this.stressSceneBtn.classList.toggle('active-choice', scene === 'synthetic-stress');
    this.stressBadge.hidden = scene !== 'synthetic-stress';
  }

  syncTime(hours: number): void {
    this.timeWeather.syncTime(hours);
  }

  syncWeather(weather: WeatherId): void {
    this.timeWeather.syncWeather(weather);
  }

  openSettings(): void {
    this.bumpAutoFade();
    if (!this.settingsDialog.open) this.settingsDialog.showModal();
  }

  isModalOpen(): boolean {
    return this.settingsDialog.open || this.reportDialog.open;
  }

  setHiddenForCapture(hidden: boolean): void {
    this.root.classList.toggle('hud-hidden', hidden);
  }

  bumpAutoFade(): void {
    this.root.classList.remove('hud-faded');
    if (this.fadeTimerId !== null) window.clearTimeout(this.fadeTimerId);
    // Section 8: HUD fades cleanly after 4 seconds
    this.fadeTimerId = window.setTimeout(() => {
      if (!this.isModalOpen() && this.benchBanner.hidden) {
        this.root.classList.add('hud-faded');
      }
    }, 4000);
  }

  updateStickVisual(state: StickVisualState): void {
    this.stickBase.classList.toggle('visible', state.active);
    this.stickKnob.classList.toggle('visible', state.active);
    this.stickBase.classList.toggle('jogging', state.jogging);
    if (state.active) {
      this.stickBase.style.left = `${state.originX}px`;
      this.stickBase.style.top = `${state.originY}px`;
      this.stickKnob.style.left = `${state.knobX}px`;
      this.stickKnob.style.top = `${state.knobY}px`;
    }
  }

  updateTelemetryText(text: string): void {
    if (this.settingsDialog.open) {
      this.telemetryBox.textContent = text;
    }
  }

  showBenchmarkProgress(label: string, statsLine: string, ratio01: number): void {
    this.benchBanner.hidden = false;
    this.root.classList.remove('hud-faded');
    this.benchLabelEl.textContent = label;
    this.benchStatsEl.textContent = statsLine;
    this.benchProgressFill.style.width = `${Math.max(0, Math.min(100, ratio01 * 100)).toFixed(1)}%`;
  }

  hideBenchmarkProgress(): void {
    this.benchBanner.hidden = true;
    this.bumpAutoFade();
  }

  showReportModal(title: string, reportText: string): void {
    this.currentReportText = reportText;
    this.reportTitle.textContent = title;
    this.reportPre.textContent = reportText;
    if (!this.reportDialog.open) this.reportDialog.showModal();
  }

  dispose(): void {
    if (this.fadeTimerId !== null) window.clearTimeout(this.fadeTimerId);
    if (this.settingsDialog.open) this.settingsDialog.close();
    if (this.reportDialog.open) this.reportDialog.close();
    this.root.remove();
  }
}
