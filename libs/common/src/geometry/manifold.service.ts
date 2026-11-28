import { Injectable, type OnModuleInit } from '@nestjs/common';
import Module, { type ManifoldToplevel } from 'manifold-3d';

let toplevelPromise: Promise<ManifoldToplevel> | null = null;

/**
 * Load the manifold-3d WASM module once per process.
 * In Node it reads manifold.wasm next to manifold.js, so no locateFile is needed.
 */
export function LoadManifold(): Promise<ManifoldToplevel> {
  toplevelPromise ??= Module().then((wasm) => {
    wasm.setup();

    return wasm;
  });

  return toplevelPromise;
}

/**
 * Gives services the loaded manifold-3d module.
 */
@Injectable()
export class ManifoldService implements OnModuleInit {
  private toplevel: ManifoldToplevel | null = null;

  /**
   * Nest lifecycle hook: load the WASM module at start.
   */
  async onModuleInit(): Promise<void> {
    this.toplevel = await LoadManifold();
  }

  /**
   * The loaded module. Throws if called before module init.
   */
  GetToplevel(): ManifoldToplevel {
    if (!this.toplevel) {
      throw new Error('manifold-3d is not loaded yet');
    }

    return this.toplevel;
  }
}
