import type { ExtensionStatePayload } from './types';
import { detectWorkspaceState } from './detect';

/** In-memory snapshot shared by panel + watcher. */
export class GateStateStore {
  private payload: ExtensionStatePayload | null = null;
  private listeners = new Set<(p: ExtensionStatePayload) => void>();

  get(): ExtensionStatePayload | null {
    return this.payload;
  }

  onChange(listener: (p: ExtensionStatePayload) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(p: ExtensionStatePayload): void {
    this.payload = p;
    for (const l of this.listeners) l(p);
  }

  async refresh(forceEmpty = false): Promise<ExtensionStatePayload> {
    const next = await detectWorkspaceState(forceEmpty);
    this.emit(next);
    return next;
  }

  async reset(): Promise<ExtensionStatePayload> {
    return this.refresh(true);
  }
}
