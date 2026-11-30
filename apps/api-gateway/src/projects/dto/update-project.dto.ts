import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  buildingModes,
  colorLimits,
  exaggerationModes,
  filamentIdMaxLength,
  filamentIdPattern,
  filamentMaterials,
  frameShapes,
  frameSizesMm,
  nozzleSizesMm,
  projectSettingLimits,
  type BuildingMode,
  type ColorLimit,
  type ExaggerationMode,
  type FilamentMaterial,
  type FrameShape,
  type FrameSizeMm,
  type NozzleMm,
} from '@app/contracts';

const filamentIdMessage = '$property must be a filament id';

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
 * OSM buildings changes: on/off and the mode (landmarks or city blocks).
 */
export class UpdateBuildingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(buildingModes)
  mode?: BuildingMode;
}

/**
 * OSM major road changes (on/off).
 */
export class UpdateRoadsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/**
 * Printer changes: the nozzle size (0.4 or 0.2 mm).
 */
export class UpdatePrintDto {
  @IsOptional()
  @IsIn(nozzleSizesMm)
  nozzleMm?: NozzleMm;
}

/**
 * Filament id changes, one per color slot. Only the id shape is checked
 * here; project-service checks the catalog and the material.
 */
export class UpdateSlotFilamentsDto {
  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  terrain?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  water?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  forest?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  green?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  urban?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  snow?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  route?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  buildings?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  roads?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  base?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  plate?: string;

  @IsOptional()
  @MaxLength(filamentIdMaxLength)
  @Matches(filamentIdPattern, { message: filamentIdMessage })
  plateText?: string;
}

/**
 * Nameplate changes: the text lines (at most 2 strings of at most 200
 * characters here; project-service checks the characters and the limits of
 * the shape and size).
 */
export class UpdatePlateDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(projectSettingLimits.maxPlateLines)
  @IsString({ each: true })
  @MaxLength(projectSettingLimits.maxPlateLineChars, { each: true })
  lines?: string[];
}

/**
 * Color changes: the material, a filament per slot, and the color limit
 * (4 or 7). project-service checks the catalog and the limit.
 */
export class UpdateColorsDto {
  @IsOptional()
  @IsIn(filamentMaterials)
  material?: FilamentMaterial;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateSlotFilamentsDto)
  filaments?: UpdateSlotFilamentsDto;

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
  @Type(() => UpdateRoadsDto)
  roads?: UpdateRoadsDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdatePrintDto)
  print?: UpdatePrintDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateColorsDto)
  colors?: UpdateColorsDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdatePlateDto)
  plate?: UpdatePlateDto;
}
