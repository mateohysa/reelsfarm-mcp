import type { JsonObject, PageOptions } from '../types.js';
import { DomainBase } from './base.js';

export interface AccountOptions {
  /**
   * What the user promotes, in their own words (server 3.20), such as "my vitamin C serum". For an account
   * without a plan, the result's `startCard` then describes slideshows from the library for products like it.
   */
  topic?: string;
}

export class AccountDomain extends DomainBase {
  get(options: AccountOptions = {}) { return this.call('reelsfarm_get_account', options as JsonObject); }
  status(options: AccountOptions = {}) { return this.get(options); }
  getServerInfo() { return this.call('reelsfarm_get_mcp_server_info'); }
  getQueueStatus() { return this.call('reelsfarm_get_queue_status'); }
  getCredits(options: PageOptions = {}) { return this.call('reelsfarm_get_credit_usage_history', options as JsonObject); }
  getCreditUsageHistory(options: PageOptions = {}) { return this.call('reelsfarm_get_credit_usage_history', options as JsonObject); }
  getGenerationStats(options: { days?: number } = {}) { return this.call('reelsfarm_get_generation_stats', options as JsonObject); }
  getActivity(options: { limit?: number } = {}) { return this.call('reelsfarm_get_account_activity', options as JsonObject); }
  getGenerationPricing() { return this.call('reelsfarm_get_generation_pricing'); }
}
