export type PostType = 'feed' | 'reel' | 'story' | 'short' | 'video';
export type PostStatus = 'draft' | 'scheduled' | 'queued' | 'posting' | 'posted' | 'failed' | 'blocked';

export interface ScheduledPost {
  id: string;
  profile_id: string;
  platform: 'instagram' | 'youtube';
  post_type: PostType;
  status: PostStatus;
  scheduled_at: string;
  posted_at?: string;
  media_paths: string[];
  caption?: string;
  hashtags?: string[];
  title?: string;
  description?: string;
  tags?: string[];
  perceptual_hash?: string;
  failure_reason?: string;
  created_at: string;
}

export interface CreatePostInput {
  profile_id: string;
  post_type: PostType;
  scheduled_at: string;
  media_paths: string[];
  caption?: string;
  hashtags?: string[];
  title?: string;
  description?: string;
  tags?: string[];
}
