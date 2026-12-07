#!/usr/bin/env node
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import {
  ReelsFarmAuthError,
  ReelsFarmAuthorizationError,
  ReelsFarmClient,
  ReelsFarmConfirmationError,
  ReelsFarmError,
  ReelsFarmIdempotencyError,
  ReelsFarmOperationInProgressError,
  ReelsFarmPlanLimitError,
  ReelsFarmPolicyError,
  ReelsFarmRateLimitError,
  ReelsFarmTimeoutError,
  ReelsFarmToolError,
  ReelsFarmValidationError,
  type JsonObject,
  type GalleryFeedKind,
  type CreateAutomationParams,
  canonicalPlatformTargetsSchema,
  type PlatformTarget,
  type PreparedAction,
  type PublishContentType,
  type PublishFormat,
  type ReelsFarmClientOptions,
  getConfirmationToolName,
  toolManifest,
} from '../src/index.js';
import { DEFAULT_MCP_SERVER_URL, DEFAULT_PROFILE, MCP_CONTRACT_VERSION, SDK_VERSION } from '../src/constants.js';
import { resolveOptions } from '../src/transport/connection.js';
import { extractStructuredContent } from '../src/utils/result.js';
import { clearProfile, createProfileTokenStore, loadProfile, saveProfile } from '../src/auth/config-store.js';
import { agentCommandRegistry, getAgentCommandGroups } from './agent-registry.js';
import { output, printJson, type OutputStream } from './format.js';

type GlobalOptions = {
  json?: boolean;
  serverUrl?: string;
  apiKey?: string;
  allowInsecureHttp?: boolean;
  profile?: string;
  wait?: boolean;
  timeout?: string;
  dryRun?: boolean;
  agent?: boolean;
  yes?: boolean;
  idempotencyKey?: string;
};

export interface BuildProgramOptions {
  clientFactory?: (options: ReelsFarmClientOptions) => ReelsFarmClient;
  stdout?: OutputStream;
  stderr?: OutputStream;
}

class AgentSafetyError extends Error {
  readonly nextStep: string;

  constructor(message: string, nextStep: string) {
    super(message);
    this.name = 'ReelsFarmAgentSafetyError';
    this.nextStep = nextStep;
  }
}

function isTruthy(value: string | undefined): boolean {
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

function isAgentMode(opts: GlobalOptions): boolean {
  return Boolean(opts.agent) || isTruthy(process.env.REELSFARM_AGENT_MODE);
}

function isMachineReadable(opts: GlobalOptions): boolean {
  return isAgentMode(opts) || Boolean(opts.json);
}

function makeClient(command: Command, buildOptions: BuildProgramOptions): ReelsFarmClient {
  const opts = command.optsWithGlobals<GlobalOptions>();
  const clientOptions: ReelsFarmClientOptions = {
    apiKey: opts.apiKey,
    serverUrl: opts.serverUrl,
    allowInsecureHttp: Boolean(opts.allowInsecureHttp),
    profile: opts.profile,
    dryRun: Boolean(opts.dryRun),
    autoConfirm: Boolean(opts.yes),
    idempotencyKeyFactory: opts.idempotencyKey ? () => opts.idempotencyKey! : undefined,
    timeoutMs: opts.timeout ? Number(opts.timeout) : undefined,
  };
  return buildOptions.clientFactory ? buildOptions.clientFactory(clientOptions) : new ReelsFarmClient(clientOptions);
}

function commandPath(command: Command): string {
  const parts: string[] = [];
  for (let current: Command | undefined = command; current?.parent; current = current.parent) {
    parts.unshift(current.name());
  }
  return parts.join('.');
}

function isPreparedAction(value: unknown): value is PreparedAction {
  return Boolean(value && typeof value === 'object' && typeof (value as PreparedAction).confirmationId === 'string');
}

function agentSuccess(command: string, data: unknown): JsonObject {
  if (isPreparedAction(data)) {
    const id = data.confirmationId;
    const tool = data.confirmationTool || (typeof data.sourceTool === 'string' ? getConfirmationToolName(data.sourceTool) : undefined);
    return {
      ok: true,
      command,
      requiresConfirmation: true,
      confirmation: {
        id,
        tool: tool ?? null,
        expiresAt: data.expiresAt,
        summary: data.summary,
        creditEstimate: data.creditEstimate ?? null,
      },
      nextStep: tool
        ? `reelsfarm confirm ${id} --tool ${tool} --agent`
        : 'Confirm this action in the ReelsFarm dashboard; the server named no confirmation tool.',
    };
  }

  return {
    ok: true,
    command,
    data: data ?? null,
  };
}

function errorEnvelope(error: unknown): JsonObject {
  const message = error instanceof Error ? error.message : String(error);
  const type = error instanceof Error ? error.name : 'Error';
  const lower = message.toLowerCase();
  let code = 'UNKNOWN_ERROR';
  const retryable = error instanceof ReelsFarmError ? error.retryable : false;
  let nextStep: string | undefined;

  if (error instanceof AgentSafetyError) {
    code = 'CONFIRMATION_REQUIRED';
    nextStep = error.nextStep;
  } else if (error instanceof ReelsFarmAuthError || lower.includes('missing token') || lower.includes('unauthorized')) {
    code = error instanceof ReelsFarmError && error.code ? error.code : 'AUTHENTICATION_REQUIRED';
    nextStep = 'Run reelsfarm login --api-key <key>';
  } else if (error instanceof ReelsFarmPolicyError) {
    code = error.code || 'AUTONOMY_MODE_DENIED';
    nextStep = error.dashboardUrl
      ? `Complete this action in the ReelsFarm dashboard: ${error.dashboardUrl}`
      : 'Review the connection mode and allowed capabilities in ReelsFarm settings.';
  } else if (error instanceof ReelsFarmAuthorizationError) {
    code = error.code || 'INSUFFICIENT_SCOPE';
    nextStep = 'Use a connection whose mode and scopes allow this action.';
  } else if (error instanceof ReelsFarmRateLimitError) {
    code = error.code || 'RATE_LIMITED';
    nextStep = 'Retry after the rate limit resets.';
  } else if (error instanceof ReelsFarmIdempotencyError) {
    code = error.code || 'IDEMPOTENCY_KEY_REUSED';
    nextStep = code === 'IDEMPOTENCY_KEY_REUSED'
      ? 'Use the same key only for the same arguments, or choose a new key for a different logical action.'
      : 'Provide one stable --idempotency-key and reuse it for retries of this logical action.';
  } else if (error instanceof ReelsFarmOperationInProgressError) {
    code = error.code || 'OPERATION_IN_PROGRESS';
    nextStep = error.operationId
      ? `Run reelsfarm operations get --id ${error.operationId} --agent.`
      : 'Poll the original operation instead of preparing another action.';
  } else if (error instanceof ReelsFarmPlanLimitError) {
    code = error.code || 'PLAN_LIMIT_REACHED';
    nextStep = code === 'SUBSCRIPTION_REQUIRED'
      ? `Ask the user to choose a ReelsFarm plan${error.dashboardUrl ? ` at ${error.dashboardUrl}` : ''}, then rerun this command.`
      : 'Review credits and plan limits in ReelsFarm.';
  } else if (error instanceof ReelsFarmValidationError || error instanceof SyntaxError || lower.includes('invalid')) {
    code = 'VALIDATION_ERROR';
    nextStep = 'Run reelsfarm agent commands to inspect required flags and examples.';
  } else if (error instanceof ReelsFarmConfirmationError) {
    code = error.code || 'CONFIRMATION_FAILED';
    nextStep = code === 'DRY_RUN_CONFIRMATION'
      ? 'Run reelsfarm confirm without --dry-run once the user approves the action.'
      : error.operationId
        ? `Inspect the original operation with reelsfarm operations get --id ${error.operationId} --agent.`
        : 'Retry the same confirmation ID. Do not prepare a replacement action automatically.';
  } else if (error instanceof ReelsFarmTimeoutError) {
    code = 'TIMEOUT';
    nextStep = 'Retry with --timeout <ms> or check the job status command.';
  } else if (error instanceof ReelsFarmToolError && error.code === 'VIDEO_JOB_IN_PROGRESS') {
    code = error.code;
    nextStep = 'Wait for the active video job named in the message to finish, then rerun this command. Use a new --idempotency-key if you set one.';
  } else if (error instanceof ReelsFarmToolError) {
    code = 'TOOL_ERROR';
  }

  const body: JsonObject = {
    code,
    type,
    message,
    retryable,
  };
  if (nextStep) body.nextStep = nextStep;
  if (error instanceof ReelsFarmError && error.operationId) body.operationId = error.operationId;
  if (error instanceof ReelsFarmError && error.dashboardUrl) body.dashboardUrl = error.dashboardUrl;
  return { ok: false, error: body };
}

function writeFailure(error: unknown, opts: GlobalOptions, buildOptions: BuildProgramOptions): void {
  if (isMachineReadable(opts)) {
    printJson(errorEnvelope(error), buildOptions.stdout);
  } else {
    const message = error instanceof Error ? error.message : String(error);
    (buildOptions.stderr || process.stderr).write(message + '\n');
  }
  process.exitCode = 1;
}

function writeResult(command: Command, result: unknown, opts: GlobalOptions, buildOptions: BuildProgramOptions, forceJson = false): void {
  if (isAgentMode(opts)) {
    printJson(agentSuccess(commandPath(command), result), buildOptions.stdout);
    return;
  }
  output(result, Boolean(opts.json || forceJson), buildOptions.stdout);
}

async function run(
  command: Command,
  action: (client: ReelsFarmClient, opts: GlobalOptions) => Promise<unknown>,
  buildOptions: BuildProgramOptions,
): Promise<void> {
  const opts = command.optsWithGlobals<GlobalOptions>();
  let client: ReelsFarmClient | undefined;
  try {
    client = makeClient(command, buildOptions);
    const result = await action(client, opts);
    await client.close();
    writeResult(command, result, opts, buildOptions);
  } catch (error) {
    await client?.close().catch(() => undefined);
    writeFailure(error, opts, buildOptions);
  }
}

async function runLocal(
  command: Command,
  action: (opts: GlobalOptions) => Promise<unknown> | unknown,
  buildOptions: BuildProgramOptions,
  options: { forceJson?: boolean } = {},
): Promise<void> {
  const opts = command.optsWithGlobals<GlobalOptions>();
  try {
    const result = await action(opts);
    writeResult(command, result, opts, buildOptions, Boolean(options.forceJson));
  } catch (error) {
    writeFailure(error, opts, buildOptions);
  }
}

function guardDirectAgentAction(opts: GlobalOptions, commandName: string, kind: 'write' | 'destructive'): JsonObject | undefined {
  if (!isAgentMode(opts)) return undefined;
  const cliCommand = commandName.replace(/\./g, ' ');
  const nextStep = 'Run reelsfarm ' + cliCommand + ' --agent --yes after verifying the target resource.';
  if (opts.dryRun) {
    return {
      dryRun: true,
      skipped: true,
      reason: 'Agent mode dry-run does not execute direct ' + kind + ' commands.',
      nextStep,
    };
  }
  if (!opts.yes) {
    throw new AgentSafetyError('Agent mode requires --yes for direct ' + kind + ' command: ' + commandName, nextStep);
  }
  return undefined;
}

function guardDirectDestructive(opts: GlobalOptions, commandName: string): JsonObject | undefined {
  return guardDirectAgentAction(opts, commandName, 'destructive');
}

/** A comma-separated flag value as a list, or undefined when the flag is missing. */
function parseIdList(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return String(value).split(',').map((item) => item.trim()).filter(Boolean);
}

function parsePlatforms(value: string): PlatformTarget[] {
  const targets = value.split(',').filter(Boolean).map((item) => {
    const [platformRaw, connectionId] = item.split(':');
    if (!platformRaw || !connectionId) throw new Error('Platforms must be platform:connectionId pairs');
    return { platform: platformRaw.toUpperCase(), connectionId };
  });
  return canonicalPlatformTargetsSchema.parse(targets) as PlatformTarget[];
}

function parsePlatformTargets(platforms?: string, platformsJson?: string): PlatformTarget[] {
  if (platforms && platformsJson) {
    throw new Error('Use either --platforms or --platforms-json, not both');
  }
  if (platformsJson) {
    return canonicalPlatformTargetsSchema.parse(JSON.parse(platformsJson)) as PlatformTarget[];
  }
  if (platforms) return parsePlatforms(platforms);
  throw new Error('Provide --platforms or --platforms-json');
}

function parseContentType(value: string): PublishContentType {
  const normalized = value.toUpperCase().replace(/-/g, '_');
  if (normalized !== 'AVATAR' && normalized !== 'UGC_VIDEO' && normalized !== 'SLIDESHOW') {
    throw new Error('Content type must be AVATAR, UGC_VIDEO, or SLIDESHOW');
  }
  return normalized;
}

function parsePublishFormat(value: string): PublishFormat {
  const normalized = value.toUpperCase();
  if (normalized !== 'VIDEO' && normalized !== 'PHOTO' && normalized !== 'CAROUSEL') {
    throw new Error('Publish format must be VIDEO, PHOTO, or CAROUSEL');
  }
  return normalized;
}

async function maybeWait(value: unknown, opts: GlobalOptions): Promise<unknown> {
  if (opts.wait && value && typeof value === 'object' && 'wait' in value && typeof (value as { wait?: unknown }).wait === 'function') {
    return await (value as { wait: (options?: { timeoutMs?: number }) => Promise<unknown> }).wait({ timeoutMs: opts.timeout ? Number(opts.timeout) : undefined });
  }
  return value;
}

async function waitForOAuthCallback(port: number): Promise<string> {
  return await new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1:' + port);
      if (url.pathname === '/callback' && (url.searchParams.has('code') || url.searchParams.has('error'))) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>ReelsFarm callback received</h1><p>You can close this tab.</p>');
        server.close();
        resolve(url.toString());
      }
    });
    server.listen(port, '127.0.0.1');
  });
}

function openUrl(url: string): void {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.unref();
}

export function buildProgram(buildOptions: BuildProgramOptions = {}): Command {
  const program = new Command();
  program
    .name('reelsfarm')
    .description('CLI for the ReelsFarm MCP SDK')
    .option('--json', 'print JSON output')
    .option('--agent', 'print strict agent-ready JSON envelopes')
    .option('--server-url <url>', 'MCP server URL')
    .option('--allow-insecure-http', 'allow a trusted non-loopback HTTP MCP endpoint')
    .option('--api-key <key>', 'ReelsFarm MCP API key')
    .option('--profile <name>', 'credential profile', DEFAULT_PROFILE)
    .option('--wait', 'wait for async job completion')
    .option('--timeout <ms>', 'timeout in milliseconds')
    .option('--dry-run', 'prepare actions without confirming them')
    .option('--yes', 'automatically confirm Review-mode prepared actions')
    .option('--idempotency-key <key>', 'stable key to reuse when retrying one logical mutation');

  program.command('login')
    .option('--api-key <key>', 'store an MCP API key')
    .option('--server-url <url>', 'server URL', DEFAULT_MCP_SERVER_URL)
    .option('--oauth', 'use OAuth browser login')
    .action(async (opts, command) => {
      const globals = command.optsWithGlobals() as GlobalOptions;
      const profile = globals.profile || DEFAULT_PROFILE;
      const apiKey = opts.apiKey || globals.apiKey;
      const serverUrl = opts.serverUrl || globals.serverUrl || DEFAULT_MCP_SERVER_URL;
      if (apiKey) {
        saveProfile(profile, { ...loadProfile(profile), apiKey, serverUrl });
        if (isMachineReadable(globals)) {
          writeResult(command, { stored: true, profile, serverUrl }, globals, buildOptions);
        } else {
          (buildOptions.stdout || process.stdout).write('Stored ReelsFarm credentials for profile ' + profile + '\n');
        }
        return;
      }
      if (isMachineReadable(globals)) {
        writeFailure(new ReelsFarmValidationError('Interactive OAuth login is not supported in machine-readable mode. Use --api-key.'), globals, buildOptions);
        return;
      }
      const port = 3456;
      const redirectUri = 'http://127.0.0.1:' + port + '/callback';
      let authUrl = '';
      const clientOptions: ReelsFarmClientOptions = {
        serverUrl,
        allowInsecureHttp: Boolean(globals.allowInsecureHttp),
        profile,
        oauth: {
          redirectUri,
          tokenStore: createProfileTokenStore(profile),
          onAuthorizationUrl: (url) => {
            authUrl = url;
            (buildOptions.stdout || process.stdout).write('Open this URL to authorize ReelsFarm:\n' + url + '\n');
            try { openUrl(url); } catch { /* best effort */ }
          },
        },
      };
      const client = buildOptions.clientFactory ? buildOptions.clientFactory(clientOptions) : new ReelsFarmClient(clientOptions);
      const callback = waitForOAuthCallback(port);
      await client.raw.listTools().catch(() => undefined);
      if (!authUrl) throw new Error('OAuth authorization URL was not produced');
      const callbackUrl = await callback;
      await client.completeOAuthCallback(callbackUrl);
      await client.close();
      saveProfile(profile, { ...loadProfile(profile), serverUrl });
      (buildOptions.stdout || process.stdout).write('OAuth login complete for profile ' + profile + '\n');
    });

  program.command('logout').action((_, command) => {
    return runLocal(command, (globals) => {
      const guarded = guardDirectDestructive(globals, 'logout');
      if (guarded) return guarded;
      const profile = globals.profile || DEFAULT_PROFILE;
      clearProfile(profile);
      return isMachineReadable(globals) ? { loggedOut: true, profile } : 'Logged out';
    }, buildOptions);
  });

  program.command('whoami').action((_, command) => run(command, (client) => client.account.get(), buildOptions));

  const account = program.command('account');
  account.command('status').option('--topic <text>').action((opts, command) => run(command, (client) => client.account.status({ topic: opts.topic }), buildOptions));
  account.command('pricing').action((_, command) => run(command, (client) => client.account.getGenerationPricing(), buildOptions));

  const avatars = program.command('avatars');
  avatars.command('list').option('--limit <n>').action((opts, command) => run(command, (client) => client.avatars.list({ limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  avatars.command('templates').option('--limit <n>').option('--cursor <cursor>').action((opts, command) => run(command, (client) => client.avatars.listTemplates({ limit: opts.limit ? Number(opts.limit) : undefined, cursor: opts.cursor }), buildOptions));
  avatars.command('generate')
    .requiredOption('--prompt <prompt>')
    .option('--model <model>')
    .option('--reference-url <url>')
    .option('--aspect-ratio <ratio>')
    .option('--quality <quality>')
    .option('--style-mode <mode>')
    .option('--conversation-id <id>')
    .option('--parent-generation-id <id>')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.avatars.generate({
      prompt: opts.prompt,
      model: opts.model,
      sourceImageUrl: opts.referenceUrl,
      aspectRatio: opts.aspectRatio,
      quality: opts.quality,
      styleMode: opts.styleMode,
      conversationId: opts.conversationId,
      parentGenerationId: opts.parentGenerationId,
    }), globals), buildOptions));

  const productScenes = program.command('product-scenes');
  productScenes.command('list').option('--limit <n>').action((opts, command) => run(command, (client) => client.productScenes.list({ limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  productScenes.command('generate')
    .requiredOption('--source-image-url <url>')
    .requiredOption('--product-image-url <url>')
    .requiredOption('--prompt <prompt>')
    .option('--conversation-id <id>')
    .option('--parent-generation-id <id>')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.productScenes.generate({
      sourceImageUrl: opts.sourceImageUrl,
      productImageUrl: opts.productImageUrl,
      prompt: opts.prompt,
      conversationId: opts.conversationId,
      parentGenerationId: opts.parentGenerationId,
    }), globals), buildOptions));
  productScenes.command('delete').requiredOption('--id <id>').action((opts, command) => run(command, (client) => client.productScenes.delete(opts.id), buildOptions));

  const hooks = program.command('hooks');
  hooks.command('list').option('--limit <n>').action((opts, command) => run(command, (client) => client.hooks.list({ limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  hooks.command('templates').option('--limit <n>').action((opts, command) => run(command, (client) => client.hooks.listTemplates({ limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  hooks.command('generate')
    .requiredOption('--avatar-url <url>')
    .option('--preset <preset>')
    .option('--model <model>')
    .option('--duration <seconds>')
    .option('--custom-prompt <prompt>')
    .option('--include-audio')
    .option('--script-text <text>')
    .option('--resolution <resolution>', 'seedance-2.5: 480p, 720p or 1080p')
    .option('--quality <quality>', 'seedance-2.5 at 720p or 1080p: eco or high')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.hooks.generate({
      avatarUrl: opts.avatarUrl,
      preset: opts.preset,
      model: opts.model,
      resolution: opts.resolution,
      quality: opts.quality,
      durationSeconds: opts.duration ? Number(opts.duration) : undefined,
      customPrompt: opts.customPrompt,
      includeAudio: Boolean(opts.includeAudio),
      scriptText: opts.scriptText,
    }), globals), buildOptions));
  hooks.command('import-capabilities').action((_, command) => run(command, (client) => client.hooks.getImportCapabilities(), buildOptions));
  hooks.command('import-access')
    .requiredOption('--platform <platform>')
    .option('--profile-id <id>')
    .action((opts, command) => run(command, (client) => client.hooks.checkImportAccess(opts.platform, opts.profileId), buildOptions));
  hooks.command('import-clips')
    .requiredOption('--items-json <json>')
    .option('--fallback-profiles-json <json>')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.hooks.importClips({
      items: JSON.parse(opts.itemsJson),
      fallbackProfiles: opts.fallbackProfilesJson ? JSON.parse(opts.fallbackProfilesJson) : undefined,
    }), globals), buildOptions));
  hooks.command('import-status').requiredOption('--job-id <id>').action((opts, command) => run(command, (client) => client.hooks.getImportStatus(opts.jobId), buildOptions));
  hooks.command('import-cancel').requiredOption('--job-id <id>').action((opts, command) => run(command, (client) => client.hooks.cancelImport(opts.jobId), buildOptions));

  const videos = program.command('videos');
  videos.command('examples').option('--request <text>').action((opts, command) => run(command, (client) => client.videos.examples({ request: opts.request }), buildOptions));
  videos.command('list')
    .option('--limit <n>')
    .option('--cursor <cursor>')
    .option('--source-type <type>')
    .option('--category <category>')
    .action((opts, command) => run(command, (client) => client.videos.list({
      limit: opts.limit ? Number(opts.limit) : undefined,
      cursor: opts.cursor,
      sourceType: opts.sourceType,
      category: opts.category,
    }), buildOptions));
  videos.command('generate')
    .requiredOption('--prompt <prompt>')
    .option('--model <model>')
    .option('--duration <seconds>')
    .option('--aspect-ratio <ratio>')
    .option('--resolution <resolution>')
    .option('--quality <quality>', 'seedance-2.5 at 720p or 1080p: eco or high')
    .option('--include-audio')
    .option('--category <category>')
    .option('--collection-id <id>')
    .option('--first-frame-url <url>')
    .option('--last-frame-url <url>')
    .option('--reference-image-urls <urls>')
    .option('--reference-video-url <url>')
    .option('--reference-audio-url <url>')
    .option('--conversation-id <id>')
    .option('--motion-preset <preset>')
    .option('--no-natural-speech', 'Send spoken lines exactly as written')
    .option('--no-improve-prompt', 'Send the prompt without the rewrite')
    .option('--camera <move>', 'static, handheld, push_in, pull_back, pan, orbit, follow or drone_rise')
    .option('--look <look>', 'phone_ugc, studio_product, golden_hour, cinematic, flash_night or vintage_film')
    .option('--shots <shots>', 'one, or cuts (Seedance, 8 seconds or more)')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.videos.generateVideo({
      prompt: opts.prompt,
      model: opts.model,
      durationSeconds: opts.duration ? Number(opts.duration) : undefined,
      aspectRatio: opts.aspectRatio,
      resolution: opts.resolution,
      quality: opts.quality,
      includeAudio: Boolean(opts.includeAudio),
      category: opts.category,
      collectionId: opts.collectionId,
      firstFrameUrl: opts.firstFrameUrl,
      lastFrameUrl: opts.lastFrameUrl,
      referenceImageUrls: opts.referenceImageUrls ? String(opts.referenceImageUrls).split(',').map((url) => url.trim()).filter(Boolean) : undefined,
      referenceVideoUrls: opts.referenceVideoUrl ? [opts.referenceVideoUrl] : undefined,
      referenceAudioUrls: opts.referenceAudioUrl ? [opts.referenceAudioUrl] : undefined,
      conversationId: opts.conversationId,
      motionPreset: opts.motionPreset,
      camera: opts.camera,
      look: opts.look,
      shots: opts.shots,
      // Natural speech and the prompt rewrite are on by default; only turning them off is sent.
      ...(opts.naturalSpeech === false ? { naturalSpeech: false } : {}),
      ...(opts.improvePrompt === false ? { improvePrompt: false } : {}),
    }), globals), buildOptions));
  videos.command('status').requiredOption('--job-id <id>').action((opts, command) => run(command, (client) => client.videos.getGenerationStatus(opts.jobId), buildOptions));

  const slideshows = program.command('slideshows');
  slideshows.command('list').option('--limit <n>').action((opts, command) => run(command, (client) => client.slideshows.list({ limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  slideshows.command('get').requiredOption('--id <id>').action((opts, command) => run(command, (client) => client.slideshows.get(opts.id), buildOptions));
  slideshows.command('create')
    .requiredOption('--slides-json <json>')
    .option('--title <title>')
    .option('--prompt <prompt>')
    .option('--type <type>')
    .option('--settings-json <json>')
    .action((opts, command) => run(command, async (client) => {
    return client.slideshows.create({
      title: opts.title,
      prompt: opts.prompt,
      slideshowType: opts.type,
      settings: opts.settingsJson ? JSON.parse(opts.settingsJson) : undefined,
      slides: JSON.parse(opts.slidesJson),
    });
  }, buildOptions));
  slideshows.command('generate-text')
    .requiredOption('--prompt <prompt>')
    .option('--type <type>')
    .option('--slide-count <n>')
    .option('--max')
    .option('--effort <effort>')
    .option('--visual-context-json <json>')
    .option('--format <format>')
    .option('--design <look>')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.slideshows.generateText({
      prompt: opts.prompt,
      slideshowType: opts.type,
      slideCount: opts.slideCount ? Number(opts.slideCount) : undefined,
      maxMode: Boolean(opts.max),
      effort: opts.effort,
      visualContext: opts.visualContextJson ? JSON.parse(opts.visualContextJson) : undefined,
      format: opts.format,
      design: opts.design,
    }), globals), buildOptions));
  slideshows.command('revise-text')
    .requiredOption('--instruction <text>')
    .requiredOption('--slides-json <json>')
    .option('--type <type>')
    .option('--max')
    .option('--effort <effort>')
    .option('--visual-context-json <json>')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.slideshows.reviseText({
      instruction: opts.instruction,
      slideshowType: opts.type,
      slides: JSON.parse(opts.slidesJson),
      maxMode: Boolean(opts.max),
      effort: opts.effort,
      visualContext: opts.visualContextJson ? JSON.parse(opts.visualContextJson) : undefined,
    }), globals), buildOptions));
  slideshows.command('finalize').requiredOption('--slideshow-id <id>').option('--slides-json <json>').action((opts, command) => run(command, async (client, globals) => maybeWait(await client.slideshows.finalize({ slideshowId: opts.slideshowId, slides: opts.slidesJson ? JSON.parse(opts.slidesJson) : undefined }), globals), buildOptions));
  slideshows.command('export-video').requiredOption('--slideshow-id <id>').action((opts, command) => run(command, async (client, globals) => maybeWait(await client.slideshows.exportVideo(opts.slideshowId), globals), buildOptions));
  slideshows.command('recreate')
    .option('--tiktok-url <url>', 'A public TikTok photo slideshow')
    .option('--slideshow-idea-id <id>', 'A Slideshow Ideas library slideshow, instead of --tiktok-url')
    .option('--product-context-id <id>')
    .option('--instructions <text>')
    .option('--effort <effort>')
    .action((opts, command) => run(command, async (client, globals) => {
      if (Boolean(opts.tiktokUrl) === Boolean(opts.slideshowIdeaId)) {
        throw new Error('Give --tiktok-url or --slideshow-idea-id, one of them.');
      }
      const options = { productContextId: opts.productContextId, instructions: opts.instructions, effort: opts.effort };
      return maybeWait(await client.slideshows.recreate(opts.tiktokUrl
        ? { ...options, tiktokUrl: opts.tiktokUrl }
        : { ...options, slideshowIdeaId: opts.slideshowIdeaId }), globals);
    }, buildOptions));
  slideshows.command('search-photos').argument('<query>').option('--source <source>').option('--cursor <cursor>').action((query, opts, command) => run(command, (client) => client.slideshows.searchPhotos(query, { source: opts.source, cursor: opts.cursor }), buildOptions));
  slideshows.command('save-photos').requiredOption('--photos-json <json>').action((opts, command) => run(command, (client) => client.slideshows.savePhotos(JSON.parse(opts.photosJson)), buildOptions));
  slideshows.command('templates')
    .requiredOption('--request <text>')
    .option('--topic <topic>')
    .option('--promotes <promotes>')
    .option('--niche <niche>')
    .option('--count <n>')
    .option('--exclude <ids>')
    .action((opts, command) => run(command, (client) => client.slideshows.findTemplates({
      request: opts.request,
      topic: opts.topic,
      promotes: opts.promotes,
      niche: opts.niche,
      count: opts.count ? Number(opts.count) : undefined,
      exclude: parseIdList(opts.exclude),
    }), buildOptions));
  slideshows.command('formats').option('--cursor <cursor>').action((opts, command) => run(command, (client) => client.slideshows.listFormats({ cursor: opts.cursor }), buildOptions));
  slideshows.command('save-format').requiredOption('--json-definition <json>').action((opts, command) => run(command, (client) => client.slideshows.saveFormat(JSON.parse(opts.jsonDefinition)), buildOptions));
  slideshows.command('archive-format').requiredOption('--format-id <id>').action((opts, command) => run(command, (client) => client.slideshows.archiveFormat(opts.formatId), buildOptions));
  slideshows.command('batch-create').requiredOption('--format-id <id>').requiredOption('--count <n>').action((opts, command) => run(command, (client) => client.slideshows.createBatch(opts.formatId, Number(opts.count)), buildOptions));
  slideshows.command('batches').option('--cursor <cursor>').action((opts, command) => run(command, (client) => client.slideshows.listBatches({ cursor: opts.cursor }), buildOptions));
  slideshows.command('batch').requiredOption('--batch-id <id>').action((opts, command) => run(command, (client) => client.slideshows.getBatch(opts.batchId), buildOptions));
  slideshows.command('batch-retry').requiredOption('--batch-id <id>').requiredOption('--item-id <id>').action((opts, command) => run(command, (client) => client.slideshows.retryBatchItem(opts.batchId, opts.itemId), buildOptions));
  slideshows.command('batch-exclude').requiredOption('--batch-id <id>').requiredOption('--item-id <id>').action((opts, command) => run(command, (client) => client.slideshows.excludeBatchItem(opts.batchId, opts.itemId), buildOptions));

  const imageGenerations = program.command('image-generations');
  imageGenerations.command('active').action((_, command) => run(command, (client) => client.imageGenerations.listActive(), buildOptions));
  imageGenerations.command('examples')
    .requiredOption('--request <text>')
    .option('--topic <topic>')
    .option('--kind <kind>')
    .option('--count <n>')
    .option('--exclude <ids>')
    .action((opts, command) => run(command, (client) => client.imageGenerations.findExamples({
      request: opts.request,
      topic: opts.topic,
      kind: opts.kind,
      count: opts.count ? Number(opts.count) : undefined,
      exclude: parseIdList(opts.exclude),
    }), buildOptions));
  imageGenerations.command('templates').option('--category <category>').action((opts, command) => run(command, (client) => client.imageGenerations.listTemplates({ category: opts.category }), buildOptions));
  imageGenerations.command('job').requiredOption('--job-id <id>').action((opts, command) => run(command, (client) => client.imageGenerations.getJob(opts.jobId), buildOptions));
  imageGenerations.command('conversation').requiredOption('--conversation-id <id>').option('--limit <n>').option('--cursor <cursor>').action((opts, command) => run(command, (client) => client.imageGenerations.getConversation(opts.conversationId, {
    limit: opts.limit ? Number(opts.limit) : undefined,
    cursor: opts.cursor,
  }), buildOptions));

  const aiClones = program.command('ai-clones');
  aiClones.command('list').option('--limit <n>').option('--cursor <cursor>').action((opts, command) => run(command, (client) => client.aiClones.list({
    limit: opts.limit ? Number(opts.limit) : undefined,
    cursor: opts.cursor,
  }), buildOptions));
  aiClones.command('voices')
    .option('--search <text>')
    .option('--category <category>')
    .option('--language <language>')
    .option('--page <n>')
    .option('--page-size <n>')
    .action((opts, command) => run(command, (client) => client.aiClones.listVoices({
      search: opts.search,
      category: opts.category,
      language: opts.language,
      page: opts.page ? Number(opts.page) : undefined,
      pageSize: opts.pageSize ? Number(opts.pageSize) : undefined,
    }), buildOptions));
  aiClones.command('generate')
    .requiredOption('--avatar-url <url>')
    .requiredOption('--motion-video-url <url>')
    .option('--prompt <text>')
    .option('--mode <mode>')
    .option('--character-orientation <orientation>')
    .option('--enable-voice-conversion')
    .option('--voice-audio-url <url>')
    .option('--voice-id <id>')
    .option('--voice-model-id <id>')
    .option('--remove-background-noise')
    .action((opts, command) => run(command, async (client, globals) => maybeWait(await client.aiClones.generate({
      avatarUrl: opts.avatarUrl,
      motionVideoUrl: opts.motionVideoUrl,
      prompt: opts.prompt,
      mode: opts.mode,
      characterOrientation: opts.characterOrientation,
      enableVoiceConversion: Boolean(opts.enableVoiceConversion),
      voiceAudioUrl: opts.voiceAudioUrl,
      voiceId: opts.voiceId,
      voiceModelId: opts.voiceModelId,
      removeBackgroundNoise: Boolean(opts.removeBackgroundNoise),
    }), globals), buildOptions));
  aiClones.command('status').requiredOption('--job-id <id>').action((opts, command) => run(command, (client) => client.aiClones.getJobStatus(opts.jobId), buildOptions));

  const mediaCollections = program.command('media-collections');
  mediaCollections.command('list').option('--mode <mode>').action((opts, command) => run(command, (client) => client.mediaCollections.list(opts.mode), buildOptions));
  mediaCollections.command('gallery').option('--mode <mode>').option('--limit <n>').option('--cursor <cursor>').option('--kinds <items>').option('--image-category <category>').option('--group-collections').action((opts, command) => run(command, (client) => client.mediaCollections.listGallery({
    mode: opts.mode,
    limit: opts.limit ? Number(opts.limit) : undefined,
    cursor: opts.cursor,
    kinds: opts.kinds ? String(opts.kinds).split(',') as GalleryFeedKind[] : undefined,
    imageCategory: opts.imageCategory,
    groupCollections: Boolean(opts.groupCollections),
  }), buildOptions));
  mediaCollections.command('items').requiredOption('--collection-id <id>').option('--mode <mode>').option('--limit <n>').option('--cursor <cursor>').action((opts, command) => run(command, (client) => client.mediaCollections.getItems(opts.collectionId, opts.mode, {
    limit: opts.limit ? Number(opts.limit) : undefined,
    cursor: opts.cursor,
  }), buildOptions));
  mediaCollections.command('create').requiredOption('--name <name>').option('--items-json <json>').action((opts, command) => run(command, (client) => client.mediaCollections.create({
    name: opts.name,
    initialItems: opts.itemsJson ? JSON.parse(opts.itemsJson) : undefined,
  }), buildOptions));
  mediaCollections.command('rename').requiredOption('--collection-id <id>').requiredOption('--name <name>').action((opts, command) => run(command, (client) => client.mediaCollections.rename(opts.collectionId, opts.name), buildOptions));
  mediaCollections.command('memberships').requiredOption('--items-json <json>').option('--add <ids>').option('--remove <ids>').action((opts, command) => run(command, (client) => client.mediaCollections.updateMemberships({
    items: JSON.parse(opts.itemsJson),
    addCollectionIds: opts.add ? String(opts.add).split(',') : undefined,
    removeCollectionIds: opts.remove ? String(opts.remove).split(',') : undefined,
  }), buildOptions));
  mediaCollections.command('delete-impact').requiredOption('--collection-id <id>').action((opts, command) => run(command, (client) => client.mediaCollections.getDeleteImpact(opts.collectionId), buildOptions));
  mediaCollections.command('delete').requiredOption('--collection-id <id>').action((opts, command) => run(command, (client) => client.mediaCollections.delete(opts.collectionId), buildOptions));

  const community = program.command('community');
  community.command('collections').option('--limit <n>').option('--offset <n>').action((opts, command) => run(command, (client) => client.community.listCollections({
    limit: opts.limit ? Number(opts.limit) : undefined,
    offset: opts.offset ? Number(opts.offset) : undefined,
  }), buildOptions));
  community.command('images').requiredOption('--collection-id <id>').option('--limit <n>').option('--random').action((opts, command) => run(command, (client) => client.community.listImages(opts.collectionId, {
    limit: opts.limit ? Number(opts.limit) : undefined,
    random: Boolean(opts.random),
  }), buildOptions));

  const productContexts = program.command('product-contexts');
  productContexts.command('list').action((_, command) => run(command, (client) => client.productContexts.list(), buildOptions));
  productContexts.command('suggest').requiredOption('--url <url>').action((opts, command) => run(command, (client) => client.productContexts.suggestFromUrl(opts.url), buildOptions));
  const photoList = (value?: string) => value === undefined ? undefined : String(value).split(',').map((url) => url.trim()).filter(Boolean);
  productContexts.command('create').requiredOption('--name <name>').option('--description <text>')
    .option('--photo-urls <urls>', 'Up to 6 image URLs, comma-separated, in order').option('--image-url <url>', 'One photo (older option)')
    .option('--app-store-url <url>', 'App Store link of an app; saves its icon, and its screenshots when no photos are given')
    .action((opts, command) => run(command, (client) => client.productContexts.create({
      name: opts.name,
      description: opts.description,
      photoUrls: photoList(opts.photoUrls),
      imageUrl: opts.imageUrl,
      appStoreUrl: opts.appStoreUrl,
    }), buildOptions));
  productContexts.command('update').requiredOption('--id <id>').option('--name <name>').option('--description <text>')
    .option('--photo-urls <urls>', 'All photos, comma-separated, in order; replaces the current ones')
    .option('--image-url <url>').option('--remove-image', 'Remove all photos')
    .option('--app-store-url <url>', 'App Store link of the app').option('--remove-app-store-url', 'Remove the App Store link and icon')
    .action((opts, command) => run(command, (client) => client.productContexts.update(opts.id, {
      name: opts.name,
      description: opts.description,
      ...(opts.removeAppStoreUrl ? { appStoreUrl: null } : opts.appStoreUrl ? { appStoreUrl: opts.appStoreUrl } : {}),
      ...(opts.photoUrls !== undefined ? { photoUrls: photoList(opts.photoUrls) } : {}),
      ...(opts.removeImage ? { imageUrl: null } : opts.imageUrl ? { imageUrl: opts.imageUrl } : {}),
    }), buildOptions));

  const prompts = program.command('prompts');
  prompts.command('save').requiredOption('--kind <kind>').requiredOption('--prompt <text>').action((opts, command) => run(command, (client) => client.prompts.save(opts.kind, opts.prompt), buildOptions));

  const trash = program.command('trash');
  trash.command('list').option('--limit <n>').option('--cursor <cursor>').action((opts, command) => run(command, (client) => client.trash.list({ limit: opts.limit ? Number(opts.limit) : undefined, cursor: opts.cursor }), buildOptions));
  trash.command('restore').requiredOption('--id <id>').requiredOption('--type <type>').action((opts, command) => run(command, (client) => client.trash.restore(opts.id, opts.type), buildOptions));
  trash.command('restore-all').action((_, command) => run(command, (client) => client.trash.restoreAll(), buildOptions));

  const social = program.command('social');
  social.command('accounts').action((_, command) => run(command, (client) => client.social.list(), buildOptions));
  social.command('connected').action((_, command) => run(command, (client) => client.social.listConnected(), buildOptions));

  const posts = program.command('posts');
  posts.command('list').option('--status <status>').option('--limit <n>').action((opts, command) => run(command, (client) => client.posts.list({ status: opts.status, limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  posts.command('status').requiredOption('--id <id>').action((opts, command) => run(command, (client) => client.posts.getStatus(opts.id), buildOptions));
  posts.command('optimal-times').option('--platform <platform>').option('--limit <n>').action((opts, command) => run(command, (client) => client.posts.getOptimalTimes({ platform: opts.platform, limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  posts.command('preflight')
    .requiredOption('--content-type <type>')
    .requiredOption('--content-id <id>')
    .requiredOption('--publish-format <format>')
    .requiredOption('--connection-ids <ids>')
    .action((opts, command) => run(command, (client) => client.posts.preflight({
      contentType: parseContentType(opts.contentType),
      contentId: opts.contentId,
      publishFormat: parsePublishFormat(opts.publishFormat),
      connectionIds: String(opts.connectionIds).split(',').map((id) => id.trim()).filter(Boolean),
    }), buildOptions));
  posts.command('schedule')
    .requiredOption('--content-type <type>')
    .requiredOption('--content-id <id>')
    .requiredOption('--when <date>')
    .option('--platforms <items>')
    .option('--platforms-json <json>')
    .option('--publish-format <format>')
    .option('--caption <caption>')
    .action((opts, command) => run(command, (client) => client.posts.schedule({
      contentType: parseContentType(opts.contentType),
      contentId: opts.contentId,
      scheduledFor: opts.when,
      platforms: parsePlatformTargets(opts.platforms, opts.platformsJson),
      publishFormat: opts.publishFormat ? parsePublishFormat(opts.publishFormat) : undefined,
      caption: opts.caption,
    }), buildOptions));
  posts.command('publish-now')
    .requiredOption('--content-type <type>')
    .requiredOption('--content-id <id>')
    .option('--platforms <items>')
    .option('--platforms-json <json>')
    .option('--publish-format <format>')
    .option('--caption <caption>')
    .action((opts, command) => run(command, (client) => client.posts.publishNow({
      contentType: parseContentType(opts.contentType),
      contentId: opts.contentId,
      platforms: parsePlatformTargets(opts.platforms, opts.platformsJson),
      publishFormat: opts.publishFormat ? parsePublishFormat(opts.publishFormat) : undefined,
      caption: opts.caption,
    }), buildOptions));
  posts.command('batch-publish')
    .requiredOption('--content-type <type>')
    .requiredOption('--content-id <id>')
    .option('--platforms <items>')
    .option('--platforms-json <json>')
    .option('--publish-format <format>')
    .option('--caption <caption>')
    .action((opts, command) => run(command, (client) => client.posts.batchPublish({
      contentType: parseContentType(opts.contentType),
      contentId: opts.contentId,
      platforms: parsePlatformTargets(opts.platforms, opts.platformsJson),
      publishFormat: opts.publishFormat ? parsePublishFormat(opts.publishFormat) : undefined,
      caption: opts.caption,
    }), buildOptions));
  posts.command('update')
    .requiredOption('--id <id>')
    .option('--when <date>')
    .option('--timezone <timezone>')
    .option('--caption <caption>')
    .option('--platforms-json <json>')
    .action((opts, command) => run(command, (client) => client.posts.update(opts.id, {
      scheduledFor: opts.when,
      timezone: opts.timezone,
      caption: opts.caption,
      platforms: opts.platformsJson ? parsePlatformTargets(undefined, opts.platformsJson) : undefined,
    }), buildOptions));
  posts.command('cancel').requiredOption('--id <id>').action((opts, command) => run(command, (client) => {
    return client.posts.cancel(opts.id);
  }, buildOptions));

  const assets = program.command('assets');
  assets.command('list').requiredOption('--category <category>').option('--limit <n>').action((opts, command) => run(command, (client) => client.assets.list(opts.category, { limit: opts.limit ? Number(opts.limit) : undefined }), buildOptions));
  assets.command('search').argument('<query>').option('--category <category>').action((query, opts, command) => run(command, (client) => client.assets.search(query, { category: opts.category }), buildOptions));
  assets.command('import').requiredOption('--category <category>').requiredOption('--url <url>').option('--name <name>').action((opts, command) => run(command, async (client) => {
    return client.assets.import({ category: opts.category, url: opts.url, name: opts.name });
  }, buildOptions));
  assets.command('import-bulk').requiredOption('--category <category>').requiredOption('--items-json <json>').action((opts, command) => run(command, async (client) => {
    return client.assets.importBulk({ category: opts.category, items: JSON.parse(opts.itemsJson) });
  }, buildOptions));
  assets.command('save-photos')
    .requiredOption('--urls <urls>')
    .option('--purpose <purpose>')
    .option('--product-name <name>')
    .option('--product-description <text>')
    .action((opts, command) => run(command, (client) => client.assets.saveAttachedFiles({
      files: (parseIdList(opts.urls) || []).map((url, index) => ({ download_url: url, file_id: `cli-${index + 1}` })),
      purpose: opts.purpose,
      productName: opts.productName,
      productDescription: opts.productDescription,
    }), buildOptions));

  const automations = program.command('automations');
  automations.command('list').action((_, command) => run(command, (client) => client.automations.list(), buildOptions));
  automations.command('create').requiredOption('--json-definition <json>').action((opts, command) => run(command, (client) => client.automations.create(JSON.parse(opts.jsonDefinition) as CreateAutomationParams), buildOptions));
  automations.command('update').requiredOption('--id <id>').requiredOption('--json-definition <json>').action((opts, command) => run(command, (client) => client.automations.update(opts.id, JSON.parse(opts.jsonDefinition) as JsonObject), buildOptions));

  const events = program.command('events');
  events.command('recent').option('--limit <n>').option('--type <type>').action((opts, command) => run(command, (client) => client.events.recent({ limit: opts.limit ? Number(opts.limit) : undefined, type: opts.type }), buildOptions));

  const validate = program.command('validate');
  validate.command('caption').argument('<text>').requiredOption('--platforms <items>').action((text, opts, command) => run(command, (client) => client.validate.caption(text, String(opts.platforms).split(',').map((item) => item.toUpperCase() as PlatformTarget['platform'])), buildOptions));

  // Each prepared action names its own confirmation tool (confirmationTool in the prepared result).
  program.command('confirm').argument('<confirmationId>').requiredOption('--tool <confirmationTool>').action((confirmationId, opts, command) => run(command, async (client) => {
    const tool = String(opts.tool);
    if (!toolManifest.some((entry) => entry.name === tool && entry.confirmation)) {
      throw new ReelsFarmValidationError(`--tool must be the confirmationTool from the prepared result, such as reelsfarm_confirm_generate_slideshow_text. Got: ${tool}`);
    }
    const result = await client.raw.callTool(tool, { confirmationId });
    return extractStructuredContent(result);
  }, buildOptions));

  const operations = program.command('operations');
  operations.command('get').requiredOption('--id <id>').action((opts, command) => run(command, (client) => client.operations.get(opts.id), buildOptions));
  operations.command('wait').requiredOption('--id <id>').action((opts, command) => run(command, (client, globals) => client.operations.wait(opts.id, {
    timeoutMs: globals.timeout ? Number(globals.timeout) : undefined,
  }), buildOptions));

  const agent = program.command('agent');
  agent.command('commands').action((_, command) => runLocal(command, () => ({
    version: SDK_VERSION,
    commands: agentCommandRegistry,
  }), buildOptions, { forceJson: true }));
  agent.command('status').action((_, command) => runLocal(command, async (globals) => {
    const resolved = resolveOptions({
      apiKey: globals.apiKey,
      serverUrl: globals.serverUrl,
      profile: globals.profile,
      timeoutMs: globals.timeout ? Number(globals.timeout) : undefined,
    });
    const hasCredential = Boolean(resolved.apiKey || resolved.accessToken);
    let accountStatus: JsonObject = { state: hasCredential ? 'unknown' : 'missing_credentials' };

    if (hasCredential) {
      const client = makeClient(command, buildOptions);
      try {
        const [account, serverInfo] = await Promise.all([
          client.account.get(),
          client.account.getServerInfo(),
        ]);
        const serverContractVersion = typeof serverInfo.toolContractVersion === 'string'
          ? serverInfo.toolContractVersion
          : null;
        accountStatus = {
          state: 'authenticated',
          account,
          serverInfo,
          contract: {
            expected: MCP_CONTRACT_VERSION,
            actual: serverContractVersion,
            matches: serverContractVersion === MCP_CONTRACT_VERSION,
          },
        };
      } catch (error) {
        accountStatus = { state: 'error', error: errorEnvelope(error).error };
      } finally {
        await client.close().catch(() => undefined);
      }
    }

    return {
      version: SDK_VERSION,
      contractVersion: MCP_CONTRACT_VERSION,
      endpoint: resolved.serverUrl,
      profile: resolved.profile,
      agentMode: isAgentMode(globals),
      hasCredential,
      accountStatus,
      commandGroups: getAgentCommandGroups(),
    };
  }, buildOptions, { forceJson: true }));

  program.command('completion').argument('[shell]').action((shell = 'bash') => {
    const commands = 'login logout whoami account avatars product-scenes hooks videos ai-clones slideshows image-generations media-collections community product-contexts trash social posts assets automations events validate operations confirm agent completion';
    const script = shell === 'zsh'
      ? '#compdef reelsfarm\n_reelsfarm() { compadd ' + commands + ' }\n_reelsfarm "$@"'
      : 'complete -W "' + commands + '" reelsfarm';
    (buildOptions.stdout || process.stdout).write(script + '\n');
  });

  return program;
}

/**
 * True when this module is the script Node was started with. npm runs the CLI through a
 * symlink (node_modules/.bin/reelsfarm, npx, global installs), so both paths are resolved first.
 */
export function isCliEntryPoint(argvPath: string | undefined, moduleUrl: string): boolean {
  if (!argvPath) return false;
  try {
    return realpathSync(argvPath) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isCliEntryPoint(process.argv[1], import.meta.url)) {
  void buildProgram().parseAsync(process.argv);
}
