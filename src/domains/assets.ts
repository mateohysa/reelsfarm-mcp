import { unwrapStatusWithProvenance } from '../utils/provenance.js';
import type { JobStatusOptions } from '../types.js';
import type { AssetCategory, JsonObject, MaybePrepared, MutationOptions, PageOptions } from '../types.js';
import { ReelsFarmJob } from '../jobs/job.js';
import { DomainBase } from './base.js';

export interface BulkImportItem { url: string; name?: string }

export interface ProductUploadFile {
  clientId: string;
  filename: string;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  size: number;
  displayName?: string;
}

/** A photo to save with `saveAttachedFiles`: a chat attachment, or any HTTPS link to a PNG, JPEG or WebP. */
export interface AttachedFile {
  /** HTTPS download link of the photo, up to 10 MB. */
  download_url: string;
  /** The chat's ID of the file, or any ID of your own. */
  file_id: string;
  mime_type?: string;
  file_name?: string;
}

export interface SaveAttachedFilesParams {
  /** 1 to 6 photos. */
  files: AttachedFile[];
  /** product makes each photo a product, person saves it with the characters, reference (default) keeps it for other tools. */
  purpose?: 'product' | 'person' | 'reference';
  /** With purpose product: the product name. */
  productName?: string;
  /** With purpose product and productName: a short description. */
  productDescription?: string;
}

export interface SaveAttachedFilesResult extends JsonObject {
  files: Array<{ fileName: string | null; saved: boolean; url?: string; error?: string }>;
  /** With purpose product: the products made from the photos. */
  products?: Array<{ productContextId: string; name: string; imageUrl: string }>;
  nextStep: string;
}

export class AssetsDomain extends DomainBase {
  /**
   * Save photos attached in a chat, or photos at HTTPS links, so other tools can use them (server 3.19). It runs
   * without a Review confirmation, because it only stores the user's own files. Each saved photo returns a url for
   * startImageUrl, referenceImageUrls, avatarUrl or a slide photo; purpose product also returns productContextId.
   */
  saveAttachedFiles(params: SaveAttachedFilesParams): Promise<SaveAttachedFilesResult> {
    return this.call<SaveAttachedFilesResult>('reelsfarm_save_attached_files', params as unknown as JsonObject);
  }

  list(category: AssetCategory, options: PageOptions = {}) {
    return this.call('reelsfarm_list_assets', { category, ...options });
  }

  search(query: string, options: { category?: AssetCategory; limit?: number } = {}) {
    return this.call('reelsfarm_search_assets', { query, ...options });
  }

  import(params: { category: AssetCategory; url: string; name?: string } & MutationOptions) {
    return this.call('reelsfarm_import_media_from_url', params as unknown as JsonObject);
  }

  importBulk(params: { category: AssetCategory; items: BulkImportItem[] } & MutationOptions) {
    return this.call('reelsfarm_bulk_import_media', params as unknown as JsonObject);
  }

  createProductUploadSessions(
    files: ProductUploadFile[],
    options: MutationOptions = {},
  ): Promise<MaybePrepared<JsonObject>> {
    return this.call('reelsfarm_create_product_upload_sessions', { files, ...options } as unknown as JsonObject);
  }

  completeProductUploadSessions(sessionIds: string[]) {
    return this.call('reelsfarm_complete_product_upload_sessions', { sessionIds });
  }

  async startBulkImport(params: { category: AssetCategory; items: BulkImportItem[] } & MutationOptions) {
    const result = await this.call('reelsfarm_start_bulk_import_media', params as unknown as JsonObject);
    const jobId = typeof result.jobId === 'string' ? result.jobId : undefined;
    return jobId ? new ReelsFarmJob(jobId, 'MEDIA_IMPORT', (id, options) => this.getBulkImportStatus(id, options)) : result;
  }

  async getBulkImportStatus(jobId: string, options: JobStatusOptions = {}) {
    const result = await this.call('reelsfarm_get_bulk_import_media_job_status', { jobId, ...options });
    return unwrapStatusWithProvenance(result);
  }

  getInfo(category: AssetCategory, filename: string) {
    return this.call('reelsfarm_get_asset_info', { category, filename });
  }

  rename(params: { category: AssetCategory; filename: string; name: string }) {
    return this.call('reelsfarm_rename_asset', params as JsonObject);
  }

  move(params: { fromCategory: AssetCategory; toCategory: AssetCategory; filename: string }) {
    return this.call('reelsfarm_move_asset', params as JsonObject);
  }

}
