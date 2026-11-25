import path from 'node:path';
import type { UploadApiOptions, UploadApiResponse } from 'cloudinary';
import { cloudinary } from '../config/cloudinary';
import { env } from '../config/env';
import type { DependencyHealth } from '../types/common';
import { ApiError } from '../utils/ApiError';

export type CloudinaryResourceType = 'image' | 'video' | 'raw';

export interface UploadAssetInput {
  buffer: Buffer;
  originalFilename: string;
  mimeType: string;
  subfolder?: string;
}

export interface UploadedAssetResult {
  publicId: string;
  secureUrl: string;
  resourceType: CloudinaryResourceType;
  bytes: number;
  format: string;
  originalFilename: string;
  mimeType: string;
  extension: string;
  thumbnailUrl: string | null;
}

export function resolveCloudinaryResourceType(mimeType: string): CloudinaryResourceType {
  if (mimeType.startsWith('image/')) {
    return 'image';
  }
  if (mimeType.startsWith('video/')) {
    return 'video';
  }
  return 'raw';
}

export function extractFileExtension(filename: string): string {
  const ext = path.extname(filename).replace('.', '').toLowerCase();
  return ext || 'bin';
}

export function buildPreviewThumbnailUrl(
  publicId: string,
  resourceType: CloudinaryResourceType,
): string | null {
  if (resourceType === 'image') {
    return cloudinary.url(publicId, {
      resource_type: 'image',
      secure: true,
      transformation: [
        { width: 320, height: 320, crop: 'limit', quality: 'auto', fetch_format: 'auto' },
      ],
    });
  }

  if (resourceType === 'video') {
    return cloudinary.url(publicId, {
      resource_type: 'video',
      secure: true,
      format: 'jpg',
      transformation: [{ width: 320, height: 320, crop: 'limit', quality: 'auto' }],
    });
  }

  return null;
}

export async function uploadAssetToCloudinary(
  input: UploadAssetInput,
): Promise<UploadedAssetResult> {
  const maxBytes = env.MAX_ATTACHMENT_SIZE_MB * 1024 * 1024;
  if (input.buffer.byteLength > maxBytes) {
    throw ApiError.badRequest(
      `Attachment exceeds maximum allowed size of ${env.MAX_ATTACHMENT_SIZE_MB}MB`,
    );
  }

  const resourceType = resolveCloudinaryResourceType(input.mimeType);
  const extension = extractFileExtension(input.originalFilename);
  const folder = input.subfolder
    ? `${env.CLOUDINARY_BASE_FOLDER}/${input.subfolder}`
    : env.CLOUDINARY_BASE_FOLDER;

  const uploadOptions: UploadApiOptions = {
    folder,
    resource_type: resourceType,
    use_filename: true,
    unique_filename: true,
    overwrite: false,
  };

  const result = await new Promise<UploadApiResponse>((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(uploadOptions, (error, response) => {
      if (error || !response) {
        reject(error ?? new Error('Cloudinary upload failed without response'));
        return;
      }
      resolve(response);
    });

    uploadStream.end(input.buffer);
  });

  return {
    publicId: result.public_id,
    secureUrl: result.secure_url,
    resourceType,
    bytes: result.bytes,
    format: result.format || extension,
    originalFilename: input.originalFilename,
    mimeType: input.mimeType,
    extension,
    thumbnailUrl: buildPreviewThumbnailUrl(result.public_id, resourceType),
  };
}

export async function deleteAssetFromCloudinary(
  publicId: string,
  resourceType: CloudinaryResourceType,
): Promise<void> {
  await cloudinary.uploader.destroy(publicId, {
    resource_type: resourceType,
    invalidate: true,
  });
}

export async function checkCloudinaryHealth(): Promise<DependencyHealth> {
  const start = Date.now();
  try {
    const response = await cloudinary.api.ping();
    return {
      status: response?.status === 'ok' ? 'up' : 'degraded',
      latencyMs: Date.now() - start,
    };
  } catch (error) {
    return {
      status: 'degraded',
      latencyMs: Date.now() - start,
      message: error instanceof Error ? error.message : 'Cloudinary ping failed',
    };
  }
}
