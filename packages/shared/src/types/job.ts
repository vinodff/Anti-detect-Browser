export type JobType = 'post' | 'warmup' | 'proxy_health' | 'shadowban_probe' | 'behavior_session';

export interface JobPayload {
  type: JobType;
  profile_id: string;
  post_id?: string;
  proxy_id?: string;
}

export interface WorkerMessage {
  job_id: string;
  status: 'started' | 'progress' | 'completed' | 'failed' | 'challenge_required';
  message?: string;
  data?: Record<string, unknown>;
}
