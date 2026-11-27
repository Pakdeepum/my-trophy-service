import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ClassGridPath,
  CreateRpcError,
  GridPaths,
  LocalMetersToLonLat,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  generationLimits,
  landCoverNoData,
  terrainTypes,
  type BuildGridPayload,
  type BuildGridResult,
  type TerrainGridHeader,
} from '@app/contracts';
import {
  BuildSampleAxes,
  CollectBlocks,
  ResampleClasses,
} from '../landcover/class-resample.js';
import { WorldCoverSourceService } from '../landcover/worldcover-source.service.js';
import { ChooseWorldCoverLevel } from '../landcover/worldcover-tiles.js';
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
const maxLandCoverBlocks = 64;

/**
 * Builds height grids from elevation tiles and, on request, land-cover class
 * grids from ESA WorldCover, and caches both in storage/grids.
 * The header JSON is written after the .f32 file, so a header means a complete grid.
 */
@Injectable()
export class GridBuilderService {
  private readonly logger = new Logger(GridBuilderService.name);
  private readonly concurrency: number;

  constructor(
    private readonly storageService: StorageService,
    private readonly tileSourceService: TileSourceService,
    private readonly worldCoverSourceService: WorldCoverSourceService,
    configService: ConfigService,
  ) {
    this.concurrency = Number(
      configService.get<string>('TERRAIN_TILE_CONCURRENCY') ??
        defaultConcurrency,
    );
  }

  /**
   * Build (or reuse) the height grid for an area, and with `withLandCover`
   * the class grid too. Both are built in parallel.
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
    const [result, classPath] = await Promise.all([
      this.BuildHeights(spec, zoom, gridId),
      payload.withLandCover
        ? this.EnsureClassGrid(spec, gridId)
        : Promise.resolve(null),
    ]);

    return { ...result, classPath };
  }

  /**
   * Build (or reuse) the height grid.
   */
  private async BuildHeights(
    spec: GridSpec,
    zoom: number,
    gridId: string,
  ): Promise<BuildGridResult> {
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
   * Build (or reuse) the class grid `grids/<gridId>.lc1.u8`: one byte per
   * node, same layout as the heights, holding the index in `terrainTypes` or
   * 255 for no data. A file of the right size is complete (it is written
   * atomically).
   */
  private async EnsureClassGrid(spec: GridSpec, gridId: string): Promise<string> {
    const classPath = ClassGridPath(gridId);
    const existing = await this.storageService.Stat(classPath);

    if (existing?.bytes === spec.cols * spec.rows) {
      return classPath;
    }

    const startedAt = Date.now();
    const level = ChooseWorldCoverLevel(spec.cellMeters);
    const axes = BuildSampleAxes(spec, level);
    const blocks = CollectBlocks(axes);

    if (blocks.length > maxLandCoverBlocks) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `Area needs ${blocks.length} land-cover blocks (limit ${maxLandCoverBlocks})`,
      );
    }

    const loaded = await this.worldCoverSourceService.LoadBlocks(
      blocks,
      level.width,
    );
    const { classes, counts } = ResampleClasses(spec, level, axes, loaded.blocks);
    const histogram = [...counts]
      .sort((a, b) => b[1] - a[1])
      .map(
        ([value, count]) =>
          `${value === landCoverNoData ? 'noData' : terrainTypes[value]} ${count}`,
      )
      .join(', ');

    await this.storageService.WriteFile(classPath, classes);
    this.logger.log(
      `Land cover ${gridId} level ${level.width} px, ${level.samplesPerCell}x${level.samplesPerCell} samples, ${blocks.length} blocks (${loaded.cachedCount} cached) in ${Date.now() - startedAt} ms: ${histogram}`,
    );

    return classPath;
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
