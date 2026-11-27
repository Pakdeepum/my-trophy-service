/**
 * Any manifold-3d WASM object.
 */
export interface Deletable {
  delete(): void;
}

/**
 * Tracks manifold-3d WASM objects so every one is deleted in one place.
 * `Release` hands an object over to the caller, who must delete it.
 */
export class WasmScope {
  private readonly handles = new Set<Deletable>();

  /**
   * Track an object and return it.
   */
  Track<T extends Deletable>(handle: T): T {
    this.handles.add(handle);

    return handle;
  }

  /**
   * Stop tracking an object; the caller now owns it.
   */
  Release<T extends Deletable>(handle: T): T {
    this.handles.delete(handle);

    return handle;
  }

  /**
   * Delete one tracked object now.
   */
  Free(handle: Deletable): void {
    if (this.handles.delete(handle)) {
      handle.delete();
    }
  }

  /**
   * Delete every tracked object.
   */
  Dispose(): void {
    for (const handle of this.handles) {
      handle.delete();
    }

    this.handles.clear();
  }
}
