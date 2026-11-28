import { zip, type AsyncZipOptions } from 'fflate';

/**
 * Zip files with fflate's async zip: large entries are deflated in worker
 * threads, so the main thread can do other work meanwhile. Entry order is
 * kept. Each worker is a separate JS engine with its own memory, and without
 * `consume` it gets a copy of its data.
 */
export function ZipAsync(
  files: Record<string, Uint8Array>,
  options: AsyncZipOptions,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(files, options, (error, data) => {
      if (error) {
        reject(error);

        return;
      }

      resolve(data);
    });
  });
}
