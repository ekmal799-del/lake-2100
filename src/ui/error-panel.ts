export interface CapturedErrorEntry {
  readonly timestampIso: string;
  readonly source: string;
  readonly message: string;
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * On-screen Arabic RTL error & shader-failure panel (Section 10).
 * Captures uncaught exceptions, rejected promises, WebGPU uncaptured errors, and device loss.
 * Never fails silently; always offers a readable message and one-tap Copy button.
 */
export class ErrorPanel {
  private readonly dialog: HTMLDialogElement;
  private readonly summaryEl: HTMLParagraphElement;
  private readonly logEl: HTMLPreElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly entries: CapturedErrorEntry[] = [];

  constructor(parent: HTMLElement) {
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'lake-dialog hud-interactive';
    this.dialog.setAttribute('aria-label', 'لوحة الأخطاء');

    const card = document.createElement('div');
    card.className = 'modal-card error-card';

    const title = document.createElement('h2');
    title.className = 'error-title';
    title.textContent = 'تم رصد خطأ تقني';

    this.summaryEl = document.createElement('p');
    this.summaryEl.className = 'muted-note';
    this.summaryEl.textContent =
      'حدث خطأ في الرسوميات أو التشغيل. يمكنك نسخ التفاصيل أدناه وإرسالها لإصلاح السبب.';

    this.logEl = document.createElement('pre');
    this.logEl.className = 'modal-pre';

    const btnRow = document.createElement('div');
    btnRow.className = 'btn-row';

    this.copyBtn = document.createElement('button');
    this.copyBtn.className = 'primary copy-big-btn';
    this.copyBtn.textContent = 'نسخ تفاصيل الخطأ';
    this.copyBtn.addEventListener('click', () => {
      void copyTextSafe(this.formatAllErrors()).then((ok) => {
        this.copyBtn.textContent = ok ? 'تم النسخ بنجاح ✓' : 'حدد النص وانسخه يدوياً';
        window.setTimeout(() => {
          this.copyBtn.textContent = 'نسخ تفاصيل الخطأ';
        }, 2000);
      });
    });

    const closeBtn = document.createElement('button');
    closeBtn.textContent = 'إغلاق';
    closeBtn.addEventListener('click', () => {
      this.dialog.close();
    });

    btnRow.append(this.copyBtn, closeBtn);
    card.append(title, this.summaryEl, this.logEl, btnRow);
    this.dialog.append(card);
    parent.append(this.dialog);

    window.addEventListener('error', this.onWindowError);
    window.addEventListener('unhandledrejection', this.onUnhandledRejection);
  }

  private readonly onWindowError = (event: ErrorEvent): void => {
    const stack = event.error instanceof Error && event.error.stack ? `\n${event.error.stack}` : '';
    this.report('window.error', `${event.message || 'Unknown error'}${stack}`);
  };

  private readonly onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    const reason = event.reason;
    const msg =
      reason instanceof Error ? `${reason.name}: ${reason.message}\n${reason.stack ?? ''}` : String(reason);
    this.report('unhandledrejection', msg);
  };

  report(source: string, message: string, showOverlay = true): void {
    const entry: CapturedErrorEntry = {
      timestampIso: new Date().toISOString(),
      source,
      message: message.trim(),
    };
    this.entries.push(entry);
    if (this.entries.length > 30) this.entries.shift();

    this.logEl.textContent = this.formatAllErrors();
    if (showOverlay && this.dialog.isConnected && !this.dialog.open) {
      this.dialog.showModal();
    }
  }

  getErrorMessages(): readonly string[] {
    return this.entries.map((e) => `[${e.source}] ${e.message}`);
  }

  formatAllErrors(): string {
    return this.entries
      .map((e, i) => `#${i + 1} [${e.timestampIso}] (${e.source})\n${e.message}`)
      .join('\n\n');
  }

  dispose(): void {
    window.removeEventListener('error', this.onWindowError);
    window.removeEventListener('unhandledrejection', this.onUnhandledRejection);
    if (this.dialog.open) this.dialog.close();
    this.dialog.remove();
  }
}

export function renderWebGpuUnavailableScreen(
  parent: HTMLElement,
  titleAr: string,
  reasonAr: string,
  technicalDetail: string,
): void {
  const wrap = document.createElement('main');
  wrap.className = 'fallback-screen';

  const box = document.createElement('section');
  box.className = 'fallback-box';

  const h1 = document.createElement('h1');
  h1.textContent = titleAr;

  const p = document.createElement('p');
  p.textContent = reasonAr;

  const pre = document.createElement('pre');
  pre.className = 'modal-pre';
  pre.textContent = technicalDetail;

  const copyBtn = document.createElement('button');
  copyBtn.className = 'primary copy-big-btn';
  copyBtn.textContent = 'نسخ التشخيص';
  copyBtn.addEventListener('click', () => {
    void copyTextSafe(`${titleAr}\n${reasonAr}\n${technicalDetail}`).then((ok) => {
      copyBtn.textContent = ok ? 'تم النسخ ✓' : 'حدد النص وانسخه يدوياً';
    });
  });

  box.append(h1, p, pre, copyBtn);
  wrap.append(box);
  parent.append(wrap);
}

export { copyTextSafe };
