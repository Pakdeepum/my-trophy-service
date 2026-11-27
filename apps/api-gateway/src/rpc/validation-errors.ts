import { HttpStatus, type HttpException } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import { apiErrorCodes } from '@app/contracts';
import { CreateApiError } from './rpc-error-mapper.js';

/**
 * Flatten class-validator errors (including nested children) into messages
 * like "frame.sizeMm must be one of ...".
 */
export function FormatValidationErrors(
  errors: ValidationError[],
  parentPath = '',
): string[] {
  return errors.flatMap((error) => {
    const path = parentPath
      ? `${parentPath}.${error.property}`
      : error.property;
    const own = Object.values(error.constraints ?? {}).map((message) =>
      message.startsWith(error.property)
        ? `${path}${message.slice(error.property.length)}`
        : `${path}: ${message}`,
    );

    return [...own, ...FormatValidationErrors(error.children ?? [], path)];
  });
}

/**
 * ValidationPipe exception factory: 400 with code INVALID_PAYLOAD.
 */
export function CreateValidationException(
  errors: ValidationError[],
): HttpException {
  return CreateApiError(
    HttpStatus.BAD_REQUEST,
    apiErrorCodes.invalidPayload,
    FormatValidationErrors(errors).join('; ') || 'Invalid request',
  );
}
