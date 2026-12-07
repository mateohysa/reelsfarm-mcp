# Changelog

## 3.20.0 - 2026-12-07

- Match server 3.20.0 and contract `2026-12-07.1`, with 182 tools. This also
  covers server 3.19.0 (contract `2026-12-03.1`).
- Fix: a 3.18 client with `validateToolSurface: 'throw'` refused to connect to
  the live server since server 3.19, because of the two new tools below.
- `rf.assets.saveAttachedFiles({ files, purpose, productName, productDescription })`
  saves photos from HTTPS links or chat attachments
  (`reelsfarm_save_attached_files`, server 3.19). `purpose: 'product'` returns a
  `productContextId` per photo. No Review confirmation.
- `reelsfarm_make_from_example` (server 3.19) is in the tool manifest as
  read-only. Only the server's examples card calls it, so it has no method.
- `rf.account.get({ topic })` and `rf.account.status({ topic })` take what the
  user promotes (server 3.20). For an account without a plan, the result's
  `startCard` describes library slideshows for products like it.
- `SlideshowTemplate.promotes`: what a template slideshow promotes, or null
  (server 3.19).
- CLI: `account status --topic <text>` and
  `assets save-photos --urls <urls> [--purpose] [--product-name] [--product-description]`.
- Server 3.19 changes that need no SDK change: Recreate results give each slide
  a `previewUrl`; slideshow status results give `textCheck` notes; file links in
  results are full signed website links that open for 7 days.

## 3.18.0 - 2026-11-26

- Match server 3.18.0 and contract `2026-11-25.1`, with 180 tools.
- Free examples (server 3.18), read tools that work on every account without a
  plan or credits:
  - `rf.slideshows.findTemplates({ request, topic, promotes, niche, count, exclude })`
    finds proven TikTok photo slideshows from the template library
    (`reelsfarm_find_slideshow_templates`). Pass a template's `slideshowIdeaId`
    to `rf.slideshows.recreate(...)`.
  - `rf.imageGenerations.findExamples({ request, topic, kind, count, exclude })`
    returns product, people or infographic examples and one community photo
    collection (`reelsfarm_find_image_examples`). Storage links last 7 days.
  - `rf.videos.examples()` returns the clips of every Look, Shots choice and
    camera move, with each style's `generateVideo(...)` field and value
    (`reelsfarm_show_video_examples`).
- CLI: `slideshows templates`, `image-generations examples` and
  `videos examples`. `--exclude id1,id2` leaves out examples already shown.
- Without a plan, the "needs a plan" answer of a slideshow, image or video tool
  now asks to show the matching examples first.

## 3.17.0 - 2026-11-17

- Match server 3.17.0 and contract `2026-11-16.1`. The 177 tool names are
  unchanged.
- Products (server 3.15): `rf.productContexts.create(...)` and `update(...)`
  take `appStoreUrl`, the App Store link of an app. The server keeps the app
  icon and, when no photos are given, saves up to 6 of the app's screenshots as
  photos. On update, `appStoreUrl: null` removes the link and the icon.
  `list()` returns `appStoreUrl` and `iconUrl`, and `suggestFromUrl` returns
  `app` for an App Store link. CLI: `product-contexts create|update
  --app-store-url`, and `update --remove-app-store-url`.
- Images (server 3.16): `AvatarModel` adds `gpt-image-2.6`, the dashboard
  default; the retired `gpt-image-2` key runs on it. Image models have no
  quality choice: `quality` picks a size only for Nano Banana Pro and FLUX 3.
- Videos (server 3.16): `seedance-2.5` takes `resolution` `480p`, `720p` or
  `1080p` and, at 720p or 1080p, `quality` `eco` (cheaper, upscaled) or `high`
  (`SeedanceQuality`), on `rf.videos.generateVideo(...)` and
  `rf.hooks.generate(...)`. `VideoGenerationModel` adds
  `gemini-omni-1.2-flash`; `seedance-2`, `seedance-2-fast` and
  `gemini-omni-1.1-flash` still run on the current models. Video parts take
  `textItems`. CLI: `videos generate --quality`, `hooks generate --resolution
  --quality`.
- Social (server 3.17): Instagram and Facebook connect natively for every
  account, and account lists no longer carry `managed`.

## 3.14.0 - 2026-11-08

- Match server 3.14.0 and contract `2026-11-08.1`. The 177 tool names are
  unchanged.
- Videos (server 3.12 and 3.14): `rf.videos.generateVideo(...)` takes
  `improvePrompt` (default `true`: the prompt is rewritten into the form the
  model follows best), `camera`, `look` and `shots` (`VideoCameraMove`,
  `VideoLook`, `VideoShots`). `VideoAspectRatio` adds `3:4`, `4:3` and `21:9`
  for Seedance models. The status returns `improvedPrompt`. `naturalSpeech:
  false` now keeps only the delivery of spoken lines; set both to `false` to
  send a prompt exactly as written. CLI: `videos generate --camera --look
  --shots --no-improve-prompt`.
- Recreate (server 3.13): `rf.slideshows.recreate(...)` takes
  `slideshowIdeaId` (a Slideshow Ideas library slideshow) instead of
  `tiktokUrl`; give one of the two. A completed job returns each slide's
  `imageUrl`. CLI: `slideshows recreate --slideshow-idea-id`.
- Products (server 3.14): a product has a name, an optional `description` and
  up to 6 photos. `create` and `update` take `photoUrls` (in order; on update
  it replaces all photos), `list()` returns `photos` and `describing`, and
  `suggestFromUrl` also returns `photos`. `imageUrl` still works for one photo.
  CLI: `product-contexts create|update --photo-urls`, and `--description` is
  optional.
- The manifest check skips the Face Swap tools, which the server still lists
  but leaves out of its public reference while the feature is turned off. The
  SDK keeps them, so strict tool-surface checks keep passing.

## 3.11.0 - 2026-10-31

- Match server 3.11.0 and contract `2026-10-30.1`. The 177 tool names are
  unchanged; the server lists them in about a quarter of the old size.
- Add the FLUX 3 image model (`flux-3`) to `AvatarModel` and automation
  `generatedPhotos.model`, and its `ultra` (2K) and `max` (4K) sizes to
  `AvatarGenerationQuality`.
- Dry-run mode no longer calls confirmation tools. They take only
  `confirmationId` and always run the prepared action, and the server rejects
  `dryRun` on them. The SDK throws `ReelsFarmConfirmationError` with code
  `DRY_RUN_CONFIRMATION` instead, and `reelsfarm confirm --dry-run` tells agents
  to confirm without `--dry-run`.
- A write from an account without a plan or trial throws
  `ReelsFarmPlanLimitError` with code `SUBSCRIPTION_REQUIRED` and the plans link
  in `dashboardUrl`. Since server 3.10 such accounts can connect and read.
- Server changes since 3.9.2 that SDK calls get:
  - `rf.slideshows.list(...)` rows leave out `settings.revisionHistory`; `get`
    still returns it. `update` keeps the saved revision history when `settings`
    leaves it out; before, the history was deleted.
  - `rf.posts.list(...)` returns 20 posts per page by default (was 50), and rows
    no longer carry `createdAt` and `updatedAt`.
  - `rf.social.list()` and `listConnected()` no longer show TikTok and YouTube
    accounts as expired between posts: those renew their token when they
    publish, so they report `expired: false` and `expiresAt: null`.
  - Result text is compact JSON; `structuredContent` is unchanged.

## 3.9.2 - 2026-10-26

- Match server 3.9.2 and contract `2026-10-26.1`. The tool list and inputs are
  unchanged; client code needs no changes.
- Server fixes since 3.9.0 that SDK calls now get:
  - `rf.avatars.generate(...)`, product scenes and hook clip imports no longer fail
    with "returned an invalid structured result" in Creator and Autopilot after
    the job had started and was charged. Their results now include `createdAt`
    (avatars, product scenes) or `total` (hook imports).
  - `rf.imageGenerations.getJob(...)`, `listActive()` and conversations no longer
    fail on GPT Image and Seedream jobs; `input.quality` is returned.
  - `saveFormat` accepts `content.recreateUrl`, `finalize` keeps a sent slide
    `design`, and `generateText` with a `format` and no `slideCount` uses the
    format's slide count.

## 3.9.0 - 2026-10-23

- Match server 3.9.0 and contract `2026-10-23.1`; track all 177 public tools.
- Confirm each prepared action with its own confirmation tool, named in the
  prepared result's `confirmationTool`. Servers since 3.7 reject
  `reelsfarm_confirm_action` from clients, so 3.6 confirmations failed.
  `reelsfarm confirm` now takes `--tool`, and agent output names it.
- Add `getConfirmationToolName(...)` and a `confirmation` flag in the tool manifest.
- Slideshows: `design` (the Look) and `format` on `generateText`; designed slides
  (`SlideDesign`) on create, update, revise, and finalize; iMessage slides with no
  `imageUrl`; TikTok `textFont`, `textEffect`, `textColor`, and free `textX`/`textY`.
- Add `rf.slideshows.recreate(...)`, `searchPhotos`, `savePhotos`, saved formats
  (`listFormats`, `saveFormat`, `archiveFormat`), and batches (`createBatch`,
  `listBatches`, `getBatch`, `retryBatchItem`, `excludeBatchItem`), with matching
  CLI commands.
- Automations: `slidesCountMax`, `textLooks`, `recreateUrl`, `provenFormat`,
  `design`, `photoSources`, and `generatedPhotos`.
- Videos: `motionPreset` and `naturalSpeech`. Hooks: the new reaction presets
  (`shocked`, `grateful`, `looks_up`, `fed_up`, `confident`).
- Product contexts: an optional `imageUrl` and `rf.productContexts.update(...)`.
  Add `rf.prompts.save(...)`.
- `slideshows.update` accepts only `status: 'DRAFT'`; community collections no
  longer filter by `source`.
- Includes the 3.6.1 CLI fix for starting through npm's bin link.

## 3.6.1 - 2026-10-11

- Fix the `reelsfarm` CLI doing nothing when started through npm's bin link, as
  with `npx reelsfarm`, a global install, or `node_modules/.bin/reelsfarm`. The
  entry check compared an unresolved symlink path with the module path.
- `SDK_VERSION` stays `3.6.0`, the MCP server release this client matches.

## 3.6.0 - 2026-10-11

- Match server 3.6.0 and contract `2026-10-11.1`; the 110 public tool names are unchanged.
- `rf.posts.update(...)` accepts `platforms` to change the settings of a scheduled
  post's existing destinations, such as TikTok delivery, privacy and disclosures.
  Omitted fields keep their saved values. Export `UpdateScheduledPostParams`.
- `reelsfarm posts update` accepts `--timezone` and `--platforms-json`.

## 3.5.0 - 2026-10-08

- Match server 3.5.0 and contract `2026-10-07.1`; track 110 public tools.
- Add `rf.videos.generateVideo(...)`, `rf.videos.getGenerationStatus(...)`, and
  `reelsfarm videos generate|status|list` for the Videos workbench.
- Add `reelsfarm account pricing` for credit costs and per-model video limits.
- Add `rf.imageGenerations.listTemplates(...)` and
  `reelsfarm image-generations templates` for Product and Infographics templates.
- Add the `nano-banana-2-1` avatar model.
- Add slideshow text `effort` presets and per-reference `aspectRatio`; Max mode
  accepts up to 20 visual references with `effort`.
- Add gallery `imageCategory` and `groupCollections`, collection item paging,
  and the video library `category` filter. Type video lists with `totalCount`.
- Type the complete automation TikTok settings, including `tiktokTitle`.
- Classify `INVALID_AUTOMATION` as a validation error and `VIDEO_JOB_IN_PROGRESS`
  as a retryable conflict with its own CLI agent code.
- Use `instanceof ReelsFarmJob` in the README job examples.

## 3.4.0 - 2026-09-27

- Match server 3.4.0 and contract `2026-09-27.1`.
- Add `instagramShareToFeed` to native Instagram Reel target types and runtime validation.
- Document the Reels tab default and account-specific preflight requirement.

## 3.3.0 - 2026-09-25

- Match server 3.3.0 and contract `2026-09-24.1`; the 107 public tool names are unchanged.
- Expose optional `waitMs` on all 12 generation, import, and export status methods and job handles.
- Preserve `jobProgress` and result provenance when unwrapping status and image conversation results.
- Recognize normalized terminal job states and use server polling guidance.
- Add the four newer creative Trash restore types and mark action confirmation as destructive.
- Type publishing preflight `settingsSchema`, `rules`, and `limits`.

## 3.2.0 - 2026-09-16

- Match ReelsFarm MCP server `3.2.0` and contract `2026-09-16.1`.
- Add typed ReelsFarm provider, execution-state, asset-created, and result-message fields.
- Document the safe avatar-to-Seedance handoff through completed ReelsFarm asset URLs.
- Prohibit using product upload sessions for avatar handoff.

## 3.1.0 - 2026-09-12

- Match ReelsFarm MCP server `3.1.0` and contract `2026-09-12.1`.
- Add `gpt-image-2.5-sunburst` to the typed avatar model contract.
- Add typed avatar quality controls for GPT Image and Seedream models.
- Add avatar `--aspect-ratio`, `--quality`, and `--style-mode` CLI flags.
- Include avatar quality in image-generation conversation snapshots.

## 3.0.0 - 2026-08-22

- Match ReelsFarm MCP server `3.0.0` and contract `2026-08-22.1`.
- Track all 107 public tools.
- Add `rf.posts.preflight(...)` and `reelsfarm posts preflight`.
- Add the complete canonical platform target contract.
- Remove public publishing aliases from SDK types and CLI JSON validation.
- Add canonical slideshow and automation input and output types.
- Add release, contract, manifest, and workflow parity checks.
- Keep dashboard-only administrative tools out of the public catalog.
