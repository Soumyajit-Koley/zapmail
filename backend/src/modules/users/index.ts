import { Router } from 'express';
import { prisma } from '../../database';
import { ApiError } from '../../utils/ApiError';
import { asyncHandler } from '../../utils/asyncHandler';
import { sendSuccess } from '../../utils/response';

export const usersRouter = Router();

usersRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw ApiError.unauthorized('Authentication required');
    }

    const user = await prisma.user.findUnique({
      where: { id: req.auth.user.id },
      select: {
        id: true,
        name: true,
        email: true,
        avatar: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!user) {
      throw ApiError.notFound('User not found');
    }

    sendSuccess(req, res, {
      user,
      activeTenant: req.auth.tenant,
      memberships: req.auth.memberships,
    });
  }),
);
