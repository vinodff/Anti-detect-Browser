import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as imghash from 'imghash';
import { getAllProfileIds } from '../db/queries/profiles';
import { getPerceptualHashConflict } from '../db/queries/posts';

const execFileAsync = promisify(execFile);

export async function computeImageHash(filePath: string): Promise<string> {
  const absPath = path.resolve(filePath);

  if (!fs.existsSync(absPath)) {
    throw new Error(`Image file not found: ${absPath}`);
  }

  // imghash.hash returns the perceptual hash as a hex string
  const hash = await (imghash as { hash: (p: string, bits?: number) => Promise<string> }).hash(
    absPath,
    16
  );
  return hash;
}

export async function computeVideoHash(filePath: string): Promise<string> {
  const absPath = path.resolve(filePath);

  if (!fs.existsSync(absPath)) {
    throw new Error(`Video file not found: ${absPath}`);
  }

  // Use ffprobe to extract frame data from the first 10 frames
  // ffprobe extracts metadata; we hash the codec/stream info as a fingerprint
  let ffprobeOutput = '';
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_streams',
      '-show_format',
      '-read_intervals', '%+#10',
      absPath,
    ]);
    ffprobeOutput = stdout;
  } catch {
    // ffprobe not available or failed — fall back to file content hash
    const buffer = fs.readFileSync(absPath);
    // Hash first 1MB for speed
    const sample = buffer.subarray(0, Math.min(1024 * 1024, buffer.length));
    return crypto.createHash('sha256').update(sample).digest('hex');
  }

  // Parse ffprobe output and extract frame-level fingerprint
  try {
    const info = JSON.parse(ffprobeOutput) as {
      streams?: Array<{
        codec_name?: string;
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        nb_frames?: string;
        r_frame_rate?: string;
        sample_rate?: string;
        channels?: number;
      }>;
      format?: {
        duration?: string;
        size?: string;
        bit_rate?: string;
      };
    };

    // Build a stable fingerprint from video metadata
    const videoStream = info.streams?.find((s) => s.codec_name && s.width);
    const fingerprint = JSON.stringify({
      codec: videoStream?.codec_name ?? 'unknown',
      width: videoStream?.width ?? 0,
      height: videoStream?.height ?? 0,
      frame_rate: videoStream?.avg_frame_rate ?? videoStream?.r_frame_rate ?? '0/1',
      duration: info.format?.duration ?? '0',
      size: info.format?.size ?? '0',
    });

    return crypto.createHash('sha256').update(fingerprint).digest('hex');
  } catch {
    // JSON parse failed — hash the raw ffprobe output
    return crypto.createHash('sha256').update(ffprobeOutput).digest('hex');
  }
}

export async function checkDuplicateInPortfolio(
  hash: string,
  profileId: string
): Promise<{ isDuplicate: boolean; conflictProfileId?: string }> {
  // Get all profile IDs in the portfolio, excluding the source profile
  const allIds = await getAllProfileIds();
  const otherIds = allIds.filter((id) => id !== profileId);

  if (otherIds.length === 0) {
    return { isDuplicate: false };
  }

  const conflict = await getPerceptualHashConflict(hash, otherIds);

  if (!conflict) {
    return { isDuplicate: false };
  }

  return {
    isDuplicate: true,
    conflictProfileId: conflict.profile_id,
  };
}

export function detectMediaType(filePath: string): 'image' | 'video' | 'unknown' {
  const ext = path.extname(filePath).toLowerCase();
  const imageExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tiff'];
  const videoExts = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.flv', '.m4v', '.3gp'];

  if (imageExts.includes(ext)) return 'image';
  if (videoExts.includes(ext)) return 'video';
  return 'unknown';
}

export async function computeMediaHash(filePath: string): Promise<string> {
  const mediaType = detectMediaType(filePath);
  if (mediaType === 'image') {
    return computeImageHash(filePath);
  } else if (mediaType === 'video') {
    return computeVideoHash(filePath);
  } else {
    // Unknown type — SHA256 of first 512KB
    const buffer = fs.readFileSync(filePath);
    const sample = buffer.subarray(0, Math.min(512 * 1024, buffer.length));
    return crypto.createHash('sha256').update(sample).digest('hex');
  }
}
