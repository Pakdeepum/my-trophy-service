import {
  BinaryStlTriangleCount,
  CleanLandmarkModel,
  CreateRpcError,
  ParseStl,
  StlParseError,
  StlToManifold,
} from '@app/common';
import {
  apiErrorCodes,
  frameSizesMm,
  landmarkModelUpload,
  nozzleProfiles,
  nozzleSizesMm,
  type LandmarkModelInspection,
  type LandmarkModelRejectReason,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';

// The floating test is strictest where the model prints largest: the largest
// frame size with the nozzle that has the largest landmark model size
const largestFrameSizeMm = frameSizesMm[frameSizesMm.length - 1];
const largestModelNozzleMm = nozzleSizesMm.reduce((best, nozzle) =>
  nozzleProfiles[nozzle].landmarkModelBaseMm[largestFrameSizeMm] >
  nozzleProfiles[best].landmarkModelBaseMm[largestFrameSizeMm]
    ? nozzle
    : best,
);

/**
 * The INVALID_FILE error of a rejected landmark model, with the reason the
 * upload page shows.
 */
function RejectError(reason: LandmarkModelRejectReason, message: string) {
  return CreateRpcError(apiErrorCodes.invalidFile, message, { reason });
}

/**
 * Check an uploaded landmark model: an STL (binary or ASCII) of at most
 * `landmarkModelUpload.maxTriangles` triangles that is a closed solid
 * (manifold-3d status `NoError`, some volume), with no piece that floats
 * once its shells are joined (`CleanLandmarkModel`). Returns its triangle
 * count and the size of its cleaned bounding box in the file's units.
 * Throws INVALID_FILE with `details.reason` otherwise; holes and crossing
 * surfaces are not repaired.
 */
export function InspectLandmarkModel(
  wasm: ManifoldToplevel,
  bytes: Uint8Array,
): LandmarkModelInspection {
  const { maxTriangles } = landmarkModelUpload;
  const binaryCount = BinaryStlTriangleCount(bytes);

  // Checked before parsing, so a huge binary file is not read at all
  if (binaryCount !== null && binaryCount > maxTriangles) {
    throw RejectError(
      'tooManyTriangles',
      `The model has ${binaryCount} triangles (at most ${maxTriangles})`,
    );
  }

  try {
    const parsed = ParseStl(bytes);

    if (parsed.triangleCount > maxTriangles) {
      throw RejectError(
        'tooManyTriangles',
        `The model has ${parsed.triangleCount} triangles (at most ${maxTriangles})`,
      );
    }

    const manifold = StlToManifold(wasm, parsed);

    const clean = CleanLandmarkModel(
      wasm,
      manifold,
      largestFrameSizeMm,
      largestModelNozzleMm,
    );

    manifold.delete();
    clean.solid.delete();

    if (clean.floatingCount > 0) {
      throw RejectError(
        'floatingParts',
        `${clean.floatingCount} pieces of the model do not reach its bottom`,
      );
    }

    return {
      triangleCount: parsed.triangleCount,
      sizeUnits: clean.sizeUnits,
    };
  } catch (error) {
    if (error instanceof StlParseError) {
      throw RejectError(
        error.reason,
        `The model was rejected: ${error.reason}`,
      );
    }

    throw error;
  }
}
