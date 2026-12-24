export interface Disposable {
  dispose(): void;
}

export interface FrameTimingState {
  readonly fixedDt: number;
  readonly elapsedSec: number;
  readonly alpha: number;
  readonly frozen: boolean;
}

export interface SystemLifecycle<TContext = void> {
  init(ctx: TContext): Promise<void> | void;
  update(state: FrameTimingState): void;
  dispose(): void;
}

export class DisposableRegistry implements Disposable {
  private readonly items: Disposable[] = [];

  track<T extends Disposable>(item: T): T {
    this.items.push(item);
    return item;
  }

  dispose(): void {
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      this.items[i]?.dispose();
    }
    this.items.length = 0;
  }
}
