import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  colorLimits,
  exaggerationModes,
  frameShapes,
  frameSizesMm,
  hexColorPattern,
  projectSettingLimits,
  type ColorLimit,
  type ExaggerationMode,
  type FrameShape,
  type FrameSizeMm,
} from '@app/contracts';

const hexColorMessage = '$property must be a color like #a1b2c3';

/**
 * Frame changes.
 */
export class UpdateFrameDto {
  @IsOptional()
  @IsIn(frameShapes)
  shape?: FrameShape;

  @IsOptional()
  @IsIn(frameSizesMm)
  sizeMm?: FrameSizeMm;
}

/**
 * Area changes (padding only; the area is fitted to the route).
 */
export class UpdateAreaDto {
  @IsOptional()
  @IsInt()
  @Min(projectSettingLimits.minPaddingPct)
  @Max(projectSettingLimits.maxPaddingPct)
  paddingPct?: number;
}

/**
 * Vertical exaggeration changes.
 */
export class UpdateTerrainDto {
  @IsOptional()
  @IsIn(exaggerationModes)
  exaggerationMode?: ExaggerationMode;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @Min(projectSettingLimits.minExaggeration)
  @Max(projectSettingLimits.maxExaggeration)
  exaggeration?: number;
}

/**
 * Route changes (width only; 0.4 to 2.0 mm in 0.1 mm steps). One decimal
 * within the range means only the 0.1 mm steps pass.
 */
export class UpdateRouteDto {
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 1 })
  @Min(projectSettingLimits.minRouteWidthMm)
  @Max(projectSettingLimits.maxRouteWidthMm)
  widthMm?: number;
}

/**
 * OSM buildings changes (on/off).
 */
export class UpdateBuildingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/**
 * Terrain color changes, one `#rrggbb` color per type.
 */
export class UpdateTerrainColorsDto {
  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  terrain?: string;

  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  water?: string;

  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  forest?: string;

  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  green?: string;

  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  urban?: string;

  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  snow?: string;
}

/**
 * Color changes: base, route, building and terrain colors, and the color
 * limit (4 or 7). project-service checks the limit itself.
 */
export class UpdateColorsDto {
  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  baseColor?: string;

  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  routeColor?: string;

  @IsOptional()
  @Matches(hexColorPattern, { message: hexColorMessage })
  buildingColor?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateTerrainColorsDto)
  terrainColors?: UpdateTerrainColorsDto;

  @IsOptional()
  @IsIn(colorLimits)
  maxColors?: ColorLimit;
}

/**
 * Body of `PATCH /api/projects/:id`. Every part is optional.
 */
export class UpdateProjectDto {
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateFrameDto)
  frame?: UpdateFrameDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateAreaDto)
  area?: UpdateAreaDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateTerrainDto)
  terrain?: UpdateTerrainDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateRouteDto)
  route?: UpdateRouteDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateBuildingsDto)
  buildings?: UpdateBuildingsDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateColorsDto)
  colors?: UpdateColorsDto;
}
