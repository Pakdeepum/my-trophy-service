import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  landmarkModelUpload,
  placeSearchLanguages,
  placeSearchLimits,
  type PlaceSearchLanguage,
} from '@app/contracts';

/**
 * Trimmed string value of a multipart or query field.
 */
function Trim({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Text fields of `POST` and `PATCH /api/landmark-models` (multipart, next to
 * the `stl` file). Every field is optional here: project-service checks that
 * a new model has all of them. `wikidata` sent empty clears the QID;
 * `osmId` sent empty places the model on its point (no building). `lon`
 * and `lat` go together as the model's point.
 */
export class LandmarkModelFieldsDto {
  @IsOptional()
  @Transform(Trim)
  @IsString()
  @MaxLength(landmarkModelUpload.maxNameLength)
  name?: string;

  @IsOptional()
  @Transform(Trim)
  @IsString()
  @Matches(/^(Q[1-9][0-9]{0,11})?$/, {
    message: '$property must be a QID or empty',
  })
  wikidata?: string;

  @IsOptional()
  @Transform(Trim)
  @IsString()
  @Matches(/^((way|relation)\/[1-9][0-9]{0,15})?$/, {
    message: '$property must be way/<id>, relation/<id> or empty',
  })
  osmId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lon?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-85)
  @Max(85)
  lat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(359)
  rotationDeg?: number;
}

/**
 * Query of `GET /api/landmark-models/places`.
 */
export class PlaceSearchQueryDto {
  @Transform(Trim)
  @IsString()
  @MinLength(placeSearchLimits.minQueryLength)
  @MaxLength(placeSearchLimits.maxQueryLength)
  q!: string;

  @IsOptional()
  @IsIn(placeSearchLanguages)
  lang?: PlaceSearchLanguage;
}

/**
 * Query of `GET /api/landmark-models/buildings`.
 */
export class BuildingsNearQueryDto {
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lon!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-85)
  @Max(85)
  lat!: number;
}
