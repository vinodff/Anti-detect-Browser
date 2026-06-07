import { pool } from '../client';
import type { ScheduledPost, CreatePostInput, PostStatus, PostType } from '@ghoststack/shared';

export interface PostRow {
  id: string;
  profile_id: string;
  platform: string;
  post_type: PostType;
  status: PostStatus;
  scheduled_at: string;
  posted_at: string | null;
  media_paths: string[];
  caption: string | null;
  hashtags: string[] | null;
  title: string | null;
  description: string | null;
  tags: string[] | null;
  perceptual_hash: string | null;
  failure_reason: string | null;
  created_at: string;
}

function rowToPost(row: PostRow): ScheduledPost {
  return {
    id: row.id,
    profile_id: row.profile_id,
    platform: row.platform as 'instagram' | 'youtube',
    post_type: row.post_type,
    status: row.status,
    scheduled_at: row.scheduled_at,
    posted_at: row.posted_at ?? undefined,
    media_paths: row.media_paths,
    caption: row.caption ?? undefined,
    hashtags: row.hashtags ?? undefined,
    title: row.title ?? undefined,
    description: row.description ?? undefined,
    tags: row.tags ?? undefined,
    perceptual_hash: row.perceptual_hash ?? undefined,
    failure_reason: row.failure_reason ?? undefined,
    created_at: row.created_at,
  };
}

export interface CreatePostData extends CreatePostInput {
  id: string;
  platform: 'instagram' | 'youtube';
  perceptual_hash?: string;
}

export async function createPost(input: CreatePostData): Promise<ScheduledPost> {
  const result = await pool.query<PostRow>(
    `INSERT INTO scheduled_posts (
      id, profile_id, platform, post_type, status, scheduled_at,
      media_paths, caption, hashtags, title, description, tags, perceptual_hash
    ) VALUES ($1,$2,$3,$4,'scheduled',$5,$6,$7,$8,$9,$10,$11,$12)
    RETURNING *`,
    [
      input.id,
      input.profile_id,
      input.platform,
      input.post_type,
      input.scheduled_at,
      // TEXT[] columns: pass JS arrays directly — pg driver handles native
      // array conversion. JSON.stringify produces a string literal like
      // '["a","b"]' which Postgres stores as a single-element array
      // containing that JSON string, corrupting the data.
      input.media_paths,
      input.caption ?? null,
      input.hashtags ?? null,
      input.title ?? null,
      input.description ?? null,
      input.tags ?? null,
      input.perceptual_hash ?? null,
    ]
  );
  return rowToPost(result.rows[0]!);
}

export async function getPost(id: string): Promise<ScheduledPost | null> {
  const result = await pool.query<PostRow>(
    `SELECT * FROM scheduled_posts WHERE id = $1`,
    [id]
  );
  if (result.rows.length === 0) return null;
  return rowToPost(result.rows[0]!);
}

export async function listPostsByProfile(profileId: string): Promise<ScheduledPost[]> {
  const result = await pool.query<PostRow>(
    `SELECT * FROM scheduled_posts WHERE profile_id = $1 ORDER BY scheduled_at DESC`,
    [profileId]
  );
  return result.rows.map(rowToPost);
}

export async function listDuePosts(): Promise<ScheduledPost[]> {
  const result = await pool.query<PostRow>(
    `SELECT * FROM scheduled_posts
     WHERE scheduled_at <= NOW()
       AND status = 'scheduled'
     ORDER BY scheduled_at ASC`
  );
  return result.rows.map(rowToPost);
}

export async function updatePostStatus(
  id: string,
  status: PostStatus,
  failureReason?: string
): Promise<ScheduledPost | null> {
  const postedAt = status === 'posted' ? new Date().toISOString() : null;
  const result = await pool.query<PostRow>(
    `UPDATE scheduled_posts
     SET status = $1,
         failure_reason = $2,
         posted_at = COALESCE($3::timestamptz, posted_at)
     WHERE id = $4
     RETURNING *`,
    [status, failureReason ?? null, postedAt, id]
  );
  if (result.rows.length === 0) return null;
  return rowToPost(result.rows[0]!);
}

export interface HashConflict {
  post_id: string;
  profile_id: string;
}

export async function reschedulePost(id: string, scheduledAt: string): Promise<ScheduledPost | null> {
  const result = await pool.query<PostRow>(
    `UPDATE scheduled_posts
     SET scheduled_at = $1
     WHERE id = $2 AND status IN ('scheduled', 'draft')
     RETURNING *`,
    [scheduledAt, id]
  );
  if (result.rows.length === 0) return null;
  return rowToPost(result.rows[0]!);
}

export async function getPerceptualHashConflict(
  hash: string,
  portfolioProfileIds: string[]
): Promise<HashConflict | null> {
  if (portfolioProfileIds.length === 0) return null;

  // Only 'blocked' posts (manually withdrawn by anti-abuse) are excluded.
  // 'failed' posts are still conflicts: a post that failed to upload still
  // shipped the bytes to IG's API and IG's pHash index has them; reposting
  // the same image from another profile is the exact content-cluster signal
  // the platforms use to link accounts. Drafts also count — they reserve
  // intent and the operator already committed to that media.
  const placeholders = portfolioProfileIds.map((_, i) => `$${i + 2}`).join(', ');
  const result = await pool.query<{ id: string; profile_id: string }>(
    `SELECT id, profile_id FROM scheduled_posts
     WHERE perceptual_hash = $1
       AND profile_id IN (${placeholders})
       AND status <> 'blocked'
     LIMIT 1`,
    [hash, ...portfolioProfileIds]
  );

  if (result.rows.length === 0) return null;
  return { post_id: result.rows[0]!.id, profile_id: result.rows[0]!.profile_id };
}

export async function getLastScheduledAtForProfile(profileId: string): Promise<Date | null> {
  const result = await pool.query<{ scheduled_at: string }>(
    `SELECT scheduled_at FROM scheduled_posts
     WHERE profile_id = $1
       AND status IN ('scheduled', 'queued', 'posting')
     ORDER BY scheduled_at DESC
     LIMIT 1`,
    [profileId]
  );
  if (result.rows.length === 0) return null;
  return new Date(result.rows[0]!.scheduled_at);
}

// Returns posts scheduled within [windowStart, windowEnd] for a SPECIFIC profile.
// Used by enforceStagger to space the same profile's back-to-back posts.
// Earlier versions of this query (and its caller) used `profile_id != $3` so the
// per-profile stagger looped over OTHER profiles instead — back-to-back posts
// from the same profile were never blocked, while unrelated profiles were
// forcibly de-correlated. Both wrong.
export async function getRecentPostsInWindowForProfile(
  windowStart: Date,
  windowEnd: Date,
  profileId: string,
  excludePostId?: string
): Promise<{ profile_id: string; scheduled_at: string }[]> {
  const result = await pool.query<{ profile_id: string; scheduled_at: string }>(
    `SELECT profile_id, scheduled_at FROM scheduled_posts
     WHERE scheduled_at BETWEEN $1 AND $2
       AND profile_id = $3
       AND status IN ('scheduled', 'queued', 'posting')
       AND ($4::uuid IS NULL OR id <> $4::uuid)
     ORDER BY scheduled_at ASC`,
    [windowStart.toISOString(), windowEnd.toISOString(), profileId, excludePostId ?? null]
  );
  return result.rows;
}

// Legacy name retained for callers that genuinely want cross-profile data
// (e.g. portfolio-level analytics). Do NOT use for per-profile stagger.
export async function getRecentPostsInWindow(
  windowStart: Date,
  windowEnd: Date,
  excludeProfileId: string
): Promise<{ profile_id: string; scheduled_at: string }[]> {
  const result = await pool.query<{ profile_id: string; scheduled_at: string }>(
    `SELECT profile_id, scheduled_at FROM scheduled_posts
     WHERE scheduled_at BETWEEN $1 AND $2
       AND profile_id != $3
       AND status IN ('scheduled', 'queued', 'posting')
     ORDER BY scheduled_at ASC`,
    [windowStart.toISOString(), windowEnd.toISOString(), excludeProfileId]
  );
  return result.rows;
}

export async function listAllPosts(): Promise<ScheduledPost[]> {
  const result = await pool.query<PostRow>(
    `SELECT * FROM scheduled_posts
     WHERE status != 'draft'
     ORDER BY scheduled_at DESC
     LIMIT 200`
  );
  return result.rows.map(rowToPost);
}
