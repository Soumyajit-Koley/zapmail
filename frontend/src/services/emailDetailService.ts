import type { EmailDetail, EmailDetailService } from '@/types/emailDetail';

/**
 * Future Backend Integration Boundary for Email Detail
 * ----------------------------------------------------
 * No API endpoints are invented here. Once the Express backend endpoints
 * for fetching a single email and updating star/archive/delete states are
 * specified, connect them inside `createEmailDetailService`.
 */
export function createEmailDetailService(): EmailDetailService {
  return {
    async getEmailById(
      _id: string,
      _signal?: AbortSignal
    ): Promise<EmailDetail | null> {
      return null;
    },

    async toggleStar(_id: string, _isStarred: boolean): Promise<void> {
      // Ready for backend persistence endpoint
    },

    async archiveEmail(_id: string): Promise<void> {
      // Ready for backend archive endpoint
    },

    async deleteEmail(_id: string): Promise<void> {
      // Ready for backend delete endpoint
    },
  };
}

export const emailDetailService: EmailDetailService =
  createEmailDetailService();
