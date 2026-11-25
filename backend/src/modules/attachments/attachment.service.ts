import { AttachmentResourceType } from '@prisma/client';
import { logger } from '../../config/logger';
import { prisma, withTenantTransaction } from '../../database';
import {
  deleteAssetFromCloudinary,
  uploadAssetToCloudinary,
  type CloudinaryResourceType,
  type UploadedAssetResult,
} from '../../services/cloudinary.service';
import { ApiError } from '../../utils/ApiError';

export interface UploadedAttachmentRecord {
  id: string;
  originalFilename: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  cloudinaryPublicId: string;
  cloudinarySecureUrl: string;
  cloudinaryResourceType: AttachmentResourceType;
  thumbnailUrl: string | null;
  createdAt: Date;
}

export function mapCloudinaryToPrismaResourceType(
  resourceType: CloudinaryResourceType,
): AttachmentResourceType {
  switch (resourceType) {
    case 'image':
      return AttachmentResourceType.IMAGE;
    case 'video':
      return AttachmentResourceType.VIDEO;
    default:
      return AttachmentResourceType.RAW;
  }
}

export function mapPrismaToCloudinaryResourceType(
  resourceType: AttachmentResourceType,
): CloudinaryResourceType {
  switch (resourceType) {
    case AttachmentResourceType.IMAGE:
      return 'image';
    case AttachmentResourceType.VIDEO:
      return 'video';
    default:
      return 'raw';
  }
}

export async function uploadFilesToCloudinaryWithRollback(
  tenantId: string,
  files: Express.Multer.File[],
): Promise<UploadedAssetResult[]> {
  const uploaded: UploadedAssetResult[] = [];

  try {
    for (const file of files) {
      const asset = await uploadAssetToCloudinary({
        buffer: file.buffer,
        originalFilename: file.originalname,
        mimeType: file.mimetype || 'application/octet-stream',
        subfolder: `tenants/${tenantId}`,
      });
      uploaded.push(asset);
    }
    return uploaded;
  } catch (error) {
    await rollbackCloudinaryUploads(uploaded);
    throw error;
  }
}

export async function rollbackCloudinaryUploads(assets: UploadedAssetResult[]): Promise<void> {
  if (assets.length === 0) return;

  await Promise.allSettled(
    assets.map(async (asset) => {
      try {
        await deleteAssetFromCloudinary(asset.publicId, asset.resourceType);
      } catch (cleanupError) {
        logger.error(
          { err: cleanupError, publicId: asset.publicId },
          'Failed to clean up Cloudinary asset during rollback',
        );
      }
    }),
  );
}

/**
 * Standalone upload flow: imports local machine files into Cloudinary and stores
 * unattached EmailAttachment rows owned by the authenticated tenant.
 */
export async function importTenantAttachments(params: {
  tenantId: string;
  uploadedByUserId: string;
  files: Express.Multer.File[];
}): Promise<UploadedAttachmentRecord[]> {
  if (params.files.length === 0) {
    throw ApiError.badRequest('At least one attachment file is required');
  }

  const uploadedAssets = await uploadFilesToCloudinaryWithRollback(
    params.tenantId,
    params.files,
  );

  try {
    return await withTenantTransaction(params.tenantId, async (tx) => {
      const records: UploadedAttachmentRecord[] = [];
      for (const asset of uploadedAssets) {
        const created = await tx.emailAttachment.create({
          data: {
            tenantId: params.tenantId,
            uploadedByUserId: params.uploadedByUserId,
            originalFilename: asset.originalFilename,
            mimeType: asset.mimeType,
            extension: asset.extension,
            sizeBytes: asset.bytes,
            cloudinaryPublicId: asset.publicId,
            cloudinarySecureUrl: asset.secureUrl,
            cloudinaryResourceType: mapCloudinaryToPrismaResourceType(asset.resourceType),
            thumbnailUrl: asset.thumbnailUrl,
          },
          select: {
            id: true,
            originalFilename: true,
            mimeType: true,
            extension: true,
            sizeBytes: true,
            cloudinaryPublicId: true,
            cloudinarySecureUrl: true,
            cloudinaryResourceType: true,
            thumbnailUrl: true,
            createdAt: true,
          },
        });
        records.push(created);
      }
      return records;
    });
  } catch (error) {
    await rollbackCloudinaryUploads(uploadedAssets);
    throw error;
  }
}

export async function deleteUnattachedTenantAttachment(
  tenantId: string,
  attachmentId: string,
): Promise<{ deleted: true; id: string }> {
  const existing = await prisma.emailAttachment.findFirst({
    where: { id: attachmentId, tenantId },
    select: {
      id: true,
      campaignId: true,
      emailId: true,
      cloudinaryPublicId: true,
      cloudinaryResourceType: true,
    },
  });

  if (!existing) {
    throw ApiError.notFound('Attachment not found');
  }

  if (existing.campaignId || existing.emailId) {
    throw ApiError.conflict(
      'Cannot delete an attachment that is already linked to a scheduled campaign or email',
    );
  }

  await deleteAssetFromCloudinary(
    existing.cloudinaryPublicId,
    mapPrismaToCloudinaryResourceType(existing.cloudinaryResourceType),
  );

  await prisma.emailAttachment.delete({
    where: { id: existing.id },
  });

  return { deleted: true, id: existing.id };
}
