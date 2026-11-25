import { unwrapStatusWithProvenance } from '../utils/provenance.js';
import type { JobProgress, JobStatusOptions } from '../types.js';
import type {
  HookGenerationPreset,
  JsonObject,
  MaybePrepared,
  MutationOptions,
  PageOptions,
  SeedanceQuality,
  VideoAspectRatio,
  VideoCameraMove,
  VideoCategory,
  VideoLook,
  VideoGenerationModel,
  VideoResolution,
  VideoShots,
} from '../types.js';
import type { SlideshowVideoArtifact } from '../contracts/slideshows.js';
import { ReelsFarmJob } from '../jobs/job.js';
import { prepareAndConfirm } from '../utils/prepare-confirm.js';
import { DomainBase } from './base.js';

export type VideoArtifact = SlideshowVideoArtifact;

export interface UgcVideoGenerationParams extends MutationOptions {
  /**
   * Ordered video parts. Each part can carry up to 6 textItems, with the same fields as slideshow text items
   * (font, mode, colour, size, slot or point); the older caption and textPosition become one text item.
   */
  parts?: unknown[];
  hookUrl?: string;
  demoUrl?: string;
  caption?: string;
  textPosition?: 'TOP' | 'MIDDLE' | 'BOTTOM';
  audioUrl?: string;
  quality?: 'medium' | 'high';
}

/** Videos workbench request. Check rf.account.getGenerationPricing() for each model's limits. */
export interface VideoGenerationParams extends MutationOptions {
  /** Up to 4000 characters. Describe sound here when the model generates audio. */
  prompt: string;
  /** Defaults to seedance-2.5. */
  model?: VideoGenerationModel;
  /** 4, 6, 8, 10, 12, or 15. Each model supports a subset. Defaults to 4. */
  durationSeconds?: number;
  /** Defaults to 9:16. 1:1, 3:4, 4:3 and 21:9 are available only with Seedance models. */
  aspectRatio?: VideoAspectRatio;
  /**
   * seedance-2.5: 480p, 720p or 1080p (default 1080p). gemini-omni-1.2-flash: 720p or 1080p (default 720p).
   * Veo models use their own resolution; omit it.
   */
  resolution?: VideoResolution;
  /** seedance-2.5 only, at 720p or 1080p. Defaults to eco. Ignored by other models. */
  quality?: SeedanceQuality;
  /** Veo models always include audio. Must be true for gemini-omni-1.2-flash. */
  includeAudio?: boolean;
  /** Library category for the finished video. Defaults to scenes. */
  category?: VideoCategory;
  /** User-owned media collection that receives the finished video. */
  collectionId?: string;
  /** Owned ReelsFarm image URL to animate. Do not combine frames with reference media. */
  firstFrameUrl?: string;
  /** Owned ReelsFarm image URL for the ending frame. Requires firstFrameUrl. */
  lastFrameUrl?: string;
  /**
   * With a firstFrameUrl of a person, the hook reaction the video opens with. It adds the reaction and
   * the hook timing rules before the prompt. Ignored without a firstFrameUrl.
   */
  motionPreset?: HookGenerationPreset;
  /**
   * With includeAudio and someone speaking, rewrite the prompt so the voice sounds like a real person: a
   * tone and an action per line, the sound of the place, a still close shot for lip sync. The spoken words
   * never change. Defaults to true; false keeps the delivery of spoken lines as written. To send the whole
   * prompt exactly as written, set both improvePrompt and naturalSpeech to false.
   */
  naturalSpeech?: boolean;
  /**
   * Rewrite the prompt into the form the model follows best: one action that fits the clip length, the place,
   * the look and its light, the shot and one camera move, and the sound with includeAudio. Every detail and
   * spoken word stays. Defaults to true. The status returns the rewritten prompt as improvedPrompt.
   */
  improvePrompt?: boolean;
  /** Camera move for the whole clip. It wins over camera words in the prompt. Not with motionPreset. */
  camera?: VideoCameraMove;
  /** Look and light. It wins over look words in the prompt. Not with firstFrameUrl or motionPreset. */
  look?: VideoLook;
  /** cuts makes two or three shots joined by hard cuts; it needs a Seedance model and 8 seconds or more. Not with motionPreset. */
  shots?: VideoShots;
  /** Up to three owned ReelsFarm image URLs that guide the subject, product, scene, or style. */
  referenceImageUrls?: string[];
  /** Up to one owned ReelsFarm video URL. Seedance models only. */
  referenceVideoUrls?: string[];
  /** Up to one owned ReelsFarm audio URL. Seedance models only, with an image or video reference. */
  referenceAudioUrls?: string[];
  /** Groups related videos in the dashboard Videos history. Omit it to start a new conversation. */
  conversationId?: string;
}

export interface VideoGenerationStatus extends JsonObject {
  jobProgress?: JobProgress;
  jobId: string;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  prompt: string | null;
  /** The rewritten prompt the model got, or null when the prompt was sent as written. */
  improvedPrompt: string | null;
  model: VideoGenerationModel | null;
  durationSeconds: number | null;
  aspectRatio: VideoAspectRatio | null;
  resolution: VideoResolution | null;
  includeAudio: boolean;
  category: VideoCategory | null;
  conversationId: string | null;
  collectionId: string | null;
  creditsCost: number;
  createdAt: string;
  completedAt: string | null;
  /** Where the finished video was saved. fallbackToGallery is true when the collection was removed. */
  destination: { collectionId: string | null; collectionName: string | null; fallbackToGallery: boolean } | null;
  /** The finished library video. Publish it with contentType UGC_VIDEO and video.id. */
  video: VideoArtifact | null;
  errorMessage: string | null;
  error?: { category: string; message: string };
}

export interface VideoListResult extends JsonObject {
  videos: VideoArtifact[];
  /** Matching library videos across all pages. Excludes trashed videos and imported hook clips. */
  totalCount: number;
  nextCursor: string | null;
  hasMore: boolean;
}

/** One row of example clips: every Look, the two Shots choices, or every camera move of the Videos box. */
export interface VideoExampleGroup extends JsonObject {
  id: 'looks' | 'shots' | 'camera';
  title: string;
  /** The generateVideo(...) field that each item's value goes in. */
  field: 'look' | 'shots' | 'camera';
  items: Array<{ id: string; value: string; title: string; description: string; videoUrl: string; posterUrl: string }>;
}

export interface VideoExamplesResult extends JsonObject {
  groups: VideoExampleGroup[];
  note: string;
  planRequiredToCreate: boolean;
}

export class VideosDomain extends DomainBase {
  /** Example clips of every Look, Shots choice and camera move (server 3.18). Free on every account. */
  examples(params: { request?: string } = {}): Promise<VideoExamplesResult> {
    return this.call<VideoExamplesResult>('reelsfarm_show_video_examples', params as JsonObject);
  }

  list(options: PageOptions & {
    sourceType?: 'UGC_COMPOSITION' | 'SLIDESHOW' | 'GENERATED_HOOK' | 'AI_CLONE';
    category?: VideoCategory;
  } = {}): Promise<VideoListResult> { return this.call<VideoListResult>('reelsfarm_list_videos', options as JsonObject); }

  async generate(params: UgcVideoGenerationParams): Promise<MaybePrepared<ReelsFarmJob | JsonObject>> {
    const result = await prepareAndConfirm<JsonObject>(this.context, 'reelsfarm_prepare_generate_ugc_video', params as unknown as JsonObject);
    if ('confirmationId' in result) return result;
    const jobId = typeof result.jobId === 'string' ? result.jobId : undefined;
    return jobId ? new ReelsFarmJob(jobId, 'UGC_VIDEO', (id, options) => this.getJobStatus(id, options)) : result;
  }

  async getJobStatus(jobId: string, options: JobStatusOptions = {}) {
    const result = await this.call('reelsfarm_get_video_job_status', { jobId, ...options });
    return unwrapStatusWithProvenance(result);
  }

  /** Generate a video in the Videos workbench from a prompt, start and end frames, or reference media. */
  async generateVideo(params: VideoGenerationParams): Promise<MaybePrepared<ReelsFarmJob<VideoGenerationStatus> | JsonObject>> {
    const result = await prepareAndConfirm<JsonObject>(this.context, 'reelsfarm_prepare_generate_video', params as unknown as JsonObject);
    if ('confirmationId' in result) return result;
    const jobId = typeof result.jobId === 'string' ? result.jobId : undefined;
    return jobId
      ? new ReelsFarmJob<VideoGenerationStatus>(jobId, 'VIDEO_GENERATION', (id, options) => this.getGenerationStatus(id, options))
      : result;
  }

  async getGenerationStatus(jobId: string, options: JobStatusOptions = {}): Promise<VideoGenerationStatus> {
    const result = await this.call('reelsfarm_get_video_generation_status', { jobId, ...options });
    return unwrapStatusWithProvenance(result) as VideoGenerationStatus;
  }

  delete(id: string) { return this.call('reelsfarm_delete_video', { id }); }
  duplicate(id: string) { return this.call('reelsfarm_duplicate_video', { id }); }
}
