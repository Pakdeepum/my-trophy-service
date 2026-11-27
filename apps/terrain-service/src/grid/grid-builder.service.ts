import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CreateRpcError,
  GridPaths,
  LocalMetersToLonLat,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  generationLimits,
  type BuildGridPayload,
  type BuildGridResult,
  type TerrainGridHeader,
} from '@app/contracts';
import { MapWithConcurrency } from '../tiles/concurrency.js';
import {
  ChooseTileZoom,
  CountTiles,
  LonLatToGlobalPixel,
  TileRangeForPixelBounds,
  WrapTileX,
  type TileRange,
} from '../tiles/tile-math.js';
import { TileSourceService } from '../tiles/tile-source.service.js';
import {
  BuildGridSpec,
  ComputeGridId,
  ValidateGridPayload,
  type GridSpec,
} from './grid-spec.js';
import {
  BuildMosaic,
  ClampBelowSeaLevel,
  ComputeHeightStats,
  ResampleToLocalGrid,
} from './resample.js';

const defaultConcurrency = 6;

/**
 * Builds height grids from elevation tiles and caches them in storage/grids.
 * The header JSON is written after the .f32 file, so a header means a complete grid.
 */
@Injectable()
export class GridBuilderService {
  private readonly logger = new Logger(GridBuilderService.name);
  private readonly concurrency: number;

  constructor(
    private readonly storageService: StorageService,
    private readonly tileSourceService: TileSourceService,
    configService: ConfigService,
  ) {
    this.concurrency = Number(
      configService.get<string>('TERRAIN_TILE_CONCURRENCY') ??
        defaultConcurrency,
    );
  }

  /**
   * Build (or reuse) the height grid for an area.
   */
  async BuildGrid(payload: BuildGridPayload): Promise<BuildGridResult> {
    ValidateGridPayload(payload);

    const spec = BuildGridSpec(payload);
    const zoom = ChooseTileZoom(
      spec.centerLat,
      spec.cellMeters,
      generationLimits.maxTileZoom,
    );
    const gridId = ComputeGridId(spec, zoom);
    const paths = GridPaths(gridId);
    const cached = await this.ReadCachedHeader(paths, spec);

    if (cached) {
      return this.ToResult(cached, paths, true);
    }

    const startedAt = Date.now();
    const range = this.ComputeTileRange(spec, zoom);
    const tileCount = CountTiles(range);

    if (tileCount > generationLimits.maxTiles) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `Area needs ${tileCount} tiles (limit ${generationLimits.maxTiles})`,
      );
    }

    const { tiles, cachedTileCount } = await this.LoadTiles(range);
    const mosaic = BuildMosaic(tiles, range);
    const heights = ResampleToLocalGrid(mosaic, spec);
    const clampedCellCount = ClampBelowSeaLevel(heights);
    const header: TerrainGridHeader = {
      version: 1,
      gridId,
      centerLat: spec.centerLat,
      centerLon: spec.centerLon,
      widthMeters: spec.widthMeters,
      heightMeters: spec.heightMeters,
      cellMeters: spec.cellMeters,
      cols: spec.cols,
      rows: spec.rows,
      originX: spec.originX,
      originY: spec.originY,
      rowOrder: 'southToNorth',
      valueType: 'float32le',
      stats: {
        ...ComputeHeightStats(heights),
        zoom,
        tileCount,
        cachedTileCount,
        clampedCellCount,
      },
      createdAt: new Date().toISOString(),
    };

    await this.storageService.WriteFile(
      paths.heightPath,
      new Uint8Array(heights.buffer, heights.byteOffset, heights.byteLength),
    );
    await this.storageService.WriteFile(
      paths.headerPath,
      `${JSON.stringify(header, null, 2)}\n`,
    );
    this.logger.log(
      `Grid ${gridId} ${spec.cols}x${spec.rows} z${zoom}, ${tileCount} tiles (${cachedTileCount} cached) in ${Date.now() - startedAt} ms`,
    );

    return this.ToResult(header, paths, false);
  }

  /**
   * Tiles covering the four grid corners at the chosen zoom.
   */
  private ComputeTileRange(spec: GridSpec, zoom: number): TileRange {
    const origin: [number, number] = [spec.centerLon, spec.centerLat];
    const corners: Array<[number, number]> = [
      [spec.originX, spec.originY],
      [-spec.originX, spec.originY],
      [spec.originX, -spec.originY],
      [-spec.originX, -spec.originY],
    ];
    const pixels = corners.map((corner) => {
      const [lon, lat] = LocalMetersToLonLat(corner, origin);

      return LonLatToGlobalPixel(lon, lat, zoom);
    });
    const xs = pixels.map((pixel) => pixel[0]);
    const ys = pixels.map((pixel) => pixel[1]);

    return TileRangeForPixelBounds(
      zoom,
      Math.min(...xs),
      Math.min(...ys),
      Math.max(...xs),
      Math.max(...ys),
    );
  }

  /**
   * Load every tile in the range (row by row, west to east) with limited concurrency.
   */
  private async LoadTiles(
    range: TileRange,
  ): Promise<{ tiles: Float32Array[]; cachedTileCount: number }> {
    const coordinates: Array<[number, number]> = [];

    for (let y = range.minY; y <= range.maxY; y++) {
      for (let x = range.minX; x <= range.maxX; x++) {
        coordinates.push([x, y]);
      }
    }

    const loaded = await MapWithConcurrency(
      coordinates,
      this.concurrency,
      ([x, y]) =>
        this.tileSourceService.GetTileHeights(
          range.z,
          WrapTileX(x, range.z),
          y,
        ),
    );

    return {
      tiles: loaded.map((tile) => tile.heights),
      cachedTileCount: loaded.filter((tile) => tile.fromCache).length,
    };
  }

  /**
   * Reuse a grid built earlier when its header and height file are complete.
   */
  private async ReadCachedHeader(
    paths: { headerPath: string; heightPath: string },
    spec: GridSpec,
  ): Promise<TerrainGridHeader | null> {
    const headerInfo = await this.storageService.Stat(paths.headerPath);
    const heightInfo = await this.storageService.Stat(paths.heightPath);

    if (!headerInfo || !heightInfo) {
      return null;
    }

    try {
      const header = JSON.parse(
        (await this.storageService.ReadFile(paths.headerPath)).toString('utf8'),
      ) as TerrainGridHeader;
      const complete =
        header.cols === spec.cols &&
        header.rows === spec.rows &&
        heightInfo.bytes === spec.cols * spec.rows * 4;

      return complete ? header : null;
    } catch {
      return null;
    }
  }

  /**
   * TCP result from a grid header.
   */
  private ToResult(
    header: TerrainGridHeader,
    paths: { headerPath: string; heightPath: string },
    cached: boolean,
  ): BuildGridResult {
    return {
      gridId: header.gridId,
      cols: header.cols,
      rows: header.rows,
      cellMeters: header.cellMeters,
      originX: header.originX,
      originY: header.originY,
      headerPath: paths.headerPath,
      heightPath: paths.heightPath,
      classPath: null,
      stats: header.stats,
      cached,
    };
  }
}
