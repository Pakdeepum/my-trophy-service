import {
  BinaryStlTriangleCount,
  CreateRpcError,
  ParseStl,
  StlParseError,
  StlToManifold,
} from '@app/common';
import {
  apiErrorCodes,
  landmarkModelUpload,
  type LandmarkModelInspection,
  type LandmarkModelRejectReason,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';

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
 * (manifold-3d status `NoError`, some volume). Returns its triangle count
 * and the size of its bounding box in the file's units. Throws INVALID_FILE
 * with `details.reason` otherwise; no repair is tried.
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
    const box = manifold.boundingBox();

    manifold.delete();

    return {
      triangleCount: parsed.triangleCount,
      sizeUnits: [0, 1, 2].map((axis) => box.max[axis] - box.min[axis]) as [
        number,
        number,
        number,
      ],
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
