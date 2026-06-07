import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createPost,
  listPostsByProfile,
  listAllPosts,
  getPost,
  getPerceptualHashConflict,
  reschedulePost,
} from '../db/queries/posts';
import { listProfiles, getProfile } from '../db/queries/profiles';
import { enforceStagger, schedulePost, enforceCircadian, cancelScheduledPost } from '../services/schedulerService';
import { computeMediaHash } from '../services/contentHasher';
import { generateCaptionVariants, assignVariantToProfile } from '../services/captionVariator';
import { checkActionAllowed } from '../services/trustScore';
import { validatePostAgainstContract } from '../services/personaGenerator';
import { checkPhaseCapability } from '../services/lifecycleManager';
import { isProfilePaused } from '../services/incidentPlaybook';
import { checkContentEthics } from '../services/ethicalGate';
import { recordAudit } from '../services/auditLog';
import fs from 'node:fs';

const CreatePostSchema = z.object({
  profile_id: z.string().uuid(),
  post_type: z.enum(['feed', 'reel', 'story', 'short', 'video']),
  scheduled_at: z.string().datetime(),
  media_paths: z.array(z.string()).min(1),
  caption: z.string().optional(),
  hashtags: z.array(z.string()).optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

export async function postRoutes(server: FastifyInstance): Promise<void> {
  // List posts (all or by profile)
  server.get('/', async (req) => {
    const query = req.query as { profile_id?: string };
    if (query.profile_id) {
      return listPostsByProfile(query.profile_id);
    }
    return listAllPosts();
  });

  // Create post
  server.post('/', async (req, reply) => {
    const body = CreatePostSchema.parse(req.body);

    const profile = await getProfile(body.profile_id);
    if (!profile) return reply.status(404).send({ error: 'Profile not found' });

    // Trust Framework §8 — Ethical content gate (hard refusals)
    const captionText = [body.caption, body.title, body.description, ...(body.hashtags ?? []), ...(body.tags ?? [])]
      .filter(Boolean).join(' ');
    if (captionText.trim().length > 0) {
      const ethics = checkContentEthics(captionText);
      if (!ethics.ok) {
        const blocking = ethics.violations.filter((v) => v.severity === 'block');
        await recordAudit({
          action: 'post_blocked_ethics',
          resource_type: 'post',
          resource_id: body.profile_id,
          reason: blocking.map((v) => v.type).join(', '),
          before_state: { caption_preview: captionText.slice(0, 200) },
          result: 'blocked',
        });
        return reply.status(403).send({
          error: 'Ethical refusal layer blocked this content',
          message: `Content matched forbidden patterns: ${blocking.map((v) => v.type).join(', ')}`,
          violations: ethics.violations,
        });
      }
    }

    // Trust Framework §7 gate — incident playbook may have paused this profile
    const pauseCheck = await isProfilePaused(body.profile_id);
    if (pauseCheck.paused) {
      await recordAudit({
        action: 'post_blocked_paused',
        resource_type: 'post',
        resource_id: body.profile_id,
        reason: pauseCheck.reason,
        result: 'blocked',
      });
      return reply.status(403).send({
        error: 'Profile is paused by incident playbook',
        message: pauseCheck.reason,
        expires_at: pauseCheck.expires_at,
      });
    }

    // Trust Framework §4 gate — Lifecycle phase must allow the post type
    const phaseCapMap = {
      feed: 'feed_post_allowed' as const,
      reel: 'reel_post_allowed' as const,
      story: 'story_post_allowed' as const,
      short: 'reel_post_allowed' as const,    // YT Shorts treated like Reels
      video: 'feed_post_allowed' as const,    // long-form video uses feed gate
    };
    const phaseCheck = await checkPhaseCapability(body.profile_id, phaseCapMap[body.post_type]);
    if (!phaseCheck.allowed) {
      await recordAudit({
        action: 'post_blocked_lifecycle',
        resource_type: 'post',
        resource_id: body.profile_id,
        reason: `phase=${phaseCheck.phase} does not allow ${body.post_type}`,
        result: 'blocked',
      });
      return reply.status(403).send({
        error: 'Lifecycle phase gate blocked this post',
        message: phaseCheck.reason,
        phase: phaseCheck.phase,
      });
    }

    // Trust Framework §3 gate — TrustScore must permit posting
    const trustCheck = await checkActionAllowed(body.profile_id, 'post');
    if (!trustCheck.allowed) {
      await recordAudit({
        action: 'post_blocked_trust',
        resource_type: 'post',
        resource_id: body.profile_id,
        reason: trustCheck.reason,
        after_state: { score: trustCheck.score, band: trustCheck.band },
        result: 'blocked',
      });
      // Audit captures the band + score (internal forensic data).
      // Response body is intentionally generic — a third party who can hit
      // this endpoint should not learn a profile's exact trust score or band.
      return reply.status(403).send({
        error: 'TrustScore gate blocked this post',
        message: trustCheck.reason,
      });
    }

    // Trust Framework §5 — Persona Contract enforcement
    if (profile.persona_contract && profile.persona_contract.archetype) {
      // Count posts in the rolling 7-day window for the weekly cap
      const { rows: weekRows } = await import('../db/client').then((m) =>
        m.pool.query<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM scheduled_posts
           WHERE profile_id = $1 AND created_at > NOW() - INTERVAL '7 days'
             AND status IN ('scheduled','queued','posting','posted')`,
          [body.profile_id]
        )
      );
      const weeklyCount = parseInt(weekRows[0]?.n ?? '0', 10);

      const contractCheck = validatePostAgainstContract(profile.persona_contract, {
        post_type: body.post_type,
        caption: body.caption,
        scheduled_at: body.scheduled_at,
        weekly_posts_already: weeklyCount,
      });
      if (!contractCheck.allowed) {
        await recordAudit({
          action: 'post_blocked_contract',
          resource_type: 'post',
          resource_id: body.profile_id,
          reason: contractCheck.reason,
          after_state: { archetype: profile.persona_contract.archetype },
          result: 'blocked',
        });
        return reply.status(403).send({
          error: 'Persona Contract violation',
          message: contractCheck.reason,
          archetype: profile.persona_contract.archetype,
          warnings: contractCheck.warnings,
        });
      }
      // Warnings are informational only — caller can still proceed
    }

    // Warmup gate — profiles in early phases cannot post to feed/reel/video/short
    const POSTING_ALLOWED_PHASES = ['day8_14', 'ready'];
    const LIGHT_POST_PHASES = ['day4_7']; // only stories allowed
    if (!POSTING_ALLOWED_PHASES.includes(profile.warmup_phase)) {
      if (body.post_type === 'story' && LIGHT_POST_PHASES.includes(profile.warmup_phase)) {
        // Stories allowed from day4_7 onward — continue
      } else {
        return reply.status(403).send({
          error: 'Profile not ready for posting',
          warmup_phase: profile.warmup_phase,
          message: `Profile is in warmup phase "${profile.warmup_phase}". Feed/Reel/Video posts are only allowed from day8_14 onward. Stories are allowed from day4_7.`,
        });
      }
    }

    // Perceptual hash check — applies to all post types (images and video)
    let perceptualHash: string | undefined;
    if (body.media_paths[0]) {
      const firstMedia = body.media_paths[0];
      if (fs.existsSync(firstMedia)) {
        try {
          perceptualHash = await computeMediaHash(firstMedia);
          // Check for duplicates across portfolio
          const profiles = await listProfiles();
          const otherIds = profiles
            .map((p) => p.id)
            .filter((id) => id !== body.profile_id);
          const conflict = await getPerceptualHashConflict(perceptualHash, otherIds);
          if (conflict) {
            return reply.status(409).send({
              error: 'Duplicate content detected',
              conflict_profile_id: conflict.profile_id,
              conflict_post_id: conflict.post_id,
              message: 'This media has already been posted by another profile in your portfolio.',
            });
          }
        } catch {
          server.log.warn(`Could not hash media: ${firstMedia}`);
        }
      }
    }

    // Enforce stagger then circadian rhythms
    const rawDate = new Date(body.scheduled_at);
    const staggeredDate = await enforceStagger(body.profile_id, rawDate);
    const circadianDate = enforceCircadian(staggeredDate, profile.personality, profile.fingerprint?.timezone);

    // Content atomization auto-application (PRD v2 §7):
    // If a caption is provided and Anthropic key is available, silently generate
    // per-profile variants so accounts never post identical text. Uses the
    // profile's position in the portfolio list as a stable variant selector.
    let finalCaption = body.caption;
    if (body.caption && body.caption.trim().length > 20) {
      try {
        const apiKey = process.env['ANTHROPIC_API_KEY'];
        if (apiKey) {
          const profiles = await listProfiles();
          const profileIndex = profiles.findIndex((p) => p.id === body.profile_id);
          if (profileIndex >= 0) {
            const variants = await generateCaptionVariants(body.caption, Math.min(profiles.length, 5), apiKey);
            finalCaption = assignVariantToProfile(variants, profileIndex);
          }
        }
      } catch (err) {
        // Non-fatal — fall back to original caption
        server.log.warn({ err }, '[atomize] caption variant generation failed, using original');
      }
    }

    const post = await createPost({
      id: crypto.randomUUID(),
      platform: profile.platform,
      ...body,
      caption: finalCaption,
      scheduled_at: circadianDate.toISOString(),
      perceptual_hash: perceptualHash,
    });

    // Schedule the BullMQ job
    await schedulePost(post);

    await recordAudit({
      action: 'post_created',
      resource_type: 'post',
      resource_id: post.id,
      after_state: {
        profile_id: post.profile_id,
        post_type: post.post_type,
        scheduled_at: post.scheduled_at,
      },
      result: 'success',
    });

    reply.status(201).send(post);
  });

  // Get post
  server.get('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const post = await getPost(id);
    if (!post) return reply.status(404).send({ error: 'Post not found' });
    return post;
  });

  // Reschedule post (drag-drop calendar)
  server.patch('/:id/reschedule', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { scheduled_at } = req.body as { scheduled_at: string };
    if (!scheduled_at || isNaN(Date.parse(scheduled_at))) {
      return reply.status(400).send({ error: 'valid scheduled_at is required' });
    }
    const newDate = new Date(scheduled_at);
    if (newDate.getTime() <= Date.now()) {
      return reply.status(400).send({ error: 'scheduled_at must be in the future' });
    }
    const post = await reschedulePost(id, newDate.toISOString());
    if (!post) return reply.status(404).send({ error: 'Post not found or already posted' });
    return post;
  });

  // Delete / cancel post — removes from BullMQ queue AND marks draft in DB.
  // We surface BullMQ removal failures (e.g. "Job is locked" = it's actively
  // running) as 409 rather than silently marking 'draft' while the upload
  // continues. The previous swallow let stale jobs fire later against a draft
  // row, silently posting content the user thought they cancelled.
  server.delete('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await cancelScheduledPost(id);
    } catch (err) {
      return reply.code(409).send({
        error: 'Cannot cancel: the post is currently being uploaded. Wait for it to finish or fail.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    reply.status(204).send();
  });

  // Atomize caption — generate N per-account variants via Claude
  server.post('/atomize-caption', async (req, reply) => {
    const body = req.body as { caption: string; count?: number; api_key?: string };
    if (!body?.caption || typeof body.caption !== 'string') {
      return reply.status(400).send({ error: 'caption is required' });
    }
    // Apply ethical gate to the source caption first
    const sourceEthics = checkContentEthics(body.caption);
    if (!sourceEthics.ok) {
      return reply.status(403).send({
        error: 'Source caption blocked by ethical gate',
        violations: sourceEthics.violations,
      });
    }
    const count = Math.min(Math.max(body.count ?? 5, 2), 10);
    try {
      const result = await generateCaptionVariants(body.caption, count, body.api_key);
      // Filter out any variants that the LLM produced that violate ethics
      const safeVariants = result.variants.filter((v) => checkContentEthics(v).ok);
      return reply.send({
        ...result,
        variants: safeVariants,
        filtered_count: result.variants.length - safeVariants.length,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.status(502).send({ error: msg });
    }
  });

  // Standalone ethical check endpoint (UI can preview before submitting)
  server.post('/check-ethics', async (req) => {
    const { text } = req.body as { text: string };
    return checkContentEthics(text ?? '');
  });
}
