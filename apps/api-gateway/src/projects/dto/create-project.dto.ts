import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { gpxUpload } from '@app/contracts';

/**
 * Text fields of `POST /api/projects` (multipart, next to the `gpx` file).
 */
export class CreateProjectDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(gpxUpload.maxNameLength)
  name?: string;
}
