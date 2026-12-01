import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RpcException } from '@nestjs/microservices';
import {
  apiErrorCodes,
  type FileObject,
  type PresignedUrl,
} from '@app/contracts';
import { IsSafeObjectKey } from './object-keys.js';
import { CreateRpcError } from './rpc-error.js';

/**
 * Size and type of one stored object.
 */
export interface ObjectInfo {
  bytes: number;
  contentType: string | null;
  lastModified: string | null;
}

/**
 * One page of a listing.
 */
export interface ObjectPage {
  objects: FileObject[];
  nextToken: string | null;
}

/**
 * Options of a presigned download URL.
 */
export interface PresignGetOptions {
  contentDisposition?: string;
  contentType?: string;
}

// S3 deletes at most 1000 keys per request
const deleteBatchSize = 1000;

const defaultPresignSeconds = 300;

/**
 * Throws for a key that is not a safe object key (`IsSafeObjectKey`).
 */
function CheckKey(key: string): void {
  if (!IsSafeObjectKey(key)) {
    throw new Error(`Unsafe object key: ${key}`);
  }
}

/**
 * A key as it goes into `CopySource`: each segment URL-encoded.
 */
function EncodeKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

/**
 * True for the error the SDK throws when an object does not exist.
 */
function IsNotFound(error: unknown): boolean {
  const candidate = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };

  return (
    candidate?.name === 'NotFound' ||
    candidate?.name === 'NoSuchKey' ||
    candidate?.$metadata?.httpStatusCode === 404
  );
}

/**
 * Reads and writes objects in the Cloudflare R2 bucket through its S3 API
 * (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
 * `R2_BUCKET`). Keys are relative POSIX paths such as
 * `Model/Current/<projectId>/<modelId>/body.stl`, checked by
 * `IsSafeObjectKey`. SDK errors are passed on as they are.
 */
@Injectable()
export class ObjectStorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly presignSeconds: number;

  constructor(configService: ConfigService) {
    const accountId = configService.get<string>('R2_ACCOUNT_ID') ?? '';
    const accessKeyId = configService.get<string>('R2_ACCESS_KEY_ID') ?? '';
    const secretAccessKey =
      configService.get<string>('R2_SECRET_ACCESS_KEY') ?? '';
    const presignSeconds = Number(
      configService.get<string>('R2_PRESIGN_EXPIRES_SEC') ??
        defaultPresignSeconds,
    );

    this.bucket = configService.get<string>('R2_BUCKET') ?? '';

    if (!accountId || !accessKeyId || !secretAccessKey || !this.bucket) {
      throw new Error(
        'Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET in .env',
      );
    }

    this.presignSeconds =
      Number.isInteger(presignSeconds) && presignSeconds > 0
        ? presignSeconds
        : defaultPresignSeconds;

    // Checksums only when an operation requires them: the SDK default adds
    // CRC32 headers that a presigned browser upload cannot send
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  /**
   * Write an object (replaces an object with the same key).
   */
  async PutObject(
    key: string,
    body: Buffer | Uint8Array,
    contentType: string,
  ): Promise<void> {
    CheckKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  /**
   * Read a whole object into memory.
   */
  async GetObject(key: string): Promise<Buffer> {
    CheckKey(key);

    const response = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );

    if (!response.Body) {
      throw new Error(`Object ${key} has no body`);
    }

    return Buffer.from(await response.Body.transformToByteArray());
  }

  /**
   * Read a whole object into memory, or null when it does not exist.
   */
  async GetObjectOrNull(key: string): Promise<Buffer | null> {
    try {
      return await this.GetObject(key);
    } catch (error) {
      if (IsNotFound(error)) {
        return null;
      }

      throw error;
    }
  }

  /**
   * Read an object as a stream.
   */
  async GetObjectStream(key: string): Promise<Readable> {
    CheckKey(key);

    const response = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );

    if (!response.Body) {
      throw new Error(`Object ${key} has no body`);
    }

    // In Node the body is a Readable
    return response.Body as Readable;
  }

  /**
   * SHA-256 (hex) of an object, read as a stream.
   */
  async HashObject(key: string): Promise<string> {
    const hash = createHash('sha256');

    for await (const chunk of await this.GetObjectStream(key)) {
      hash.update(chunk as Buffer);
    }

    return hash.digest('hex');
  }

  /**
   * Size and type of an object, or null when it does not exist.
   */
  async HeadObject(key: string): Promise<ObjectInfo | null> {
    CheckKey(key);

    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );

      return {
        bytes: response.ContentLength ?? 0,
        contentType: response.ContentType ?? null,
        lastModified: response.LastModified?.toISOString() ?? null,
      };
    } catch (error) {
      if (IsNotFound(error)) {
        return null;
      }

      throw error;
    }
  }

  /**
   * One page of the objects under a prefix (at most `maxKeys`, 1–1000).
   */
  async ListObjects(
    prefix: string,
    continuationToken?: string,
    maxKeys = 1000,
  ): Promise<ObjectPage> {
    CheckKey(prefix);

    const response = await this.client.send(
      new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
        MaxKeys: maxKeys,
      }),
    );

    return {
      objects: (response.Contents ?? []).map((item) => ({
        key: item.Key ?? '',
        bytes: item.Size ?? 0,
        lastModified: item.LastModified?.toISOString() ?? null,
      })),
      nextToken: response.IsTruncated
        ? (response.NextContinuationToken ?? null)
        : null,
    };
  }

  /**
   * Every object under a prefix (all pages).
   */
  async ListAllObjects(prefix: string): Promise<FileObject[]> {
    const objects: FileObject[] = [];
    let token: string | undefined;

    do {
      const page = await this.ListObjects(prefix, token);

      objects.push(...page.objects);
      token = page.nextToken ?? undefined;
    } while (token);

    return objects;
  }

  /**
   * Copy an object to another key in the same bucket.
   */
  async CopyObject(sourceKey: string, targetKey: string): Promise<void> {
    CheckKey(sourceKey);
    CheckKey(targetKey);
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        CopySource: `${this.bucket}/${EncodeKey(sourceKey)}`,
        Key: targetKey,
      }),
    );
  }

  /**
   * Delete one object. Deleting a key that does not exist is not an error.
   */
  async DeleteObject(key: string): Promise<void> {
    CheckKey(key);
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  /**
   * Delete many objects, 1000 per request. Throws when any key failed.
   */
  async DeleteObjects(keys: string[]): Promise<void> {
    keys.forEach(CheckKey);

    for (let start = 0; start < keys.length; start += deleteBatchSize) {
      const batch = keys.slice(start, start + deleteBatchSize);
      const response = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: batch.map((key) => ({ Key: key })), Quiet: true },
        }),
      );

      if (response.Errors && response.Errors.length > 0) {
        const first = response.Errors[0];

        throw new Error(
          `Could not delete ${response.Errors.length} object(s), first ${first.Key}: ${first.Message}`,
        );
      }
    }
  }

  /**
   * A presigned GET URL, valid for `R2_PRESIGN_EXPIRES_SEC` (default 300 s).
   * The response headers can set the download name and type.
   */
  async PresignGet(
    key: string,
    options: PresignGetOptions = {},
  ): Promise<PresignedUrl> {
    CheckKey(key);

    const url = await getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: options.contentDisposition,
        ResponseContentType: options.contentType,
      }),
      { expiresIn: this.presignSeconds },
    );

    return { url, expiresAt: this.ExpiresAt() };
  }

  /**
   * A presigned PUT URL for one key; the upload must send this content type.
   */
  async PresignPut(key: string, contentType: string): Promise<PresignedUrl> {
    CheckKey(key);

    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
      { expiresIn: this.presignSeconds },
    );

    return { url, expiresAt: this.ExpiresAt() };
  }

  /**
   * When a URL signed now stops working.
   */
  private ExpiresAt(): string {
    return new Date(Date.now() + this.presignSeconds * 1000).toISOString();
  }
}

/**
 * Run an R2 call inside a TCP service. A failure becomes
 * `STORAGE_UNAVAILABLE` (the gateway answers 503) with the SDK message in
 * `details.reason`; an RPC error passes through as it is.
 */
export async function CallObjectStorage<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RpcException) {
      throw error;
    }

    throw CreateRpcError(
      apiErrorCodes.storageUnavailable,
      'File storage is unavailable',
      { reason: error instanceof Error ? error.message : String(error) },
    );
  }
}
