import { FastifyInstance } from 'fastify';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as stream from 'node:stream/promises';

const MEDIA_DIR = process.env['MEDIA_DIR'] ?? './data/media';

const ALLOWED_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
};

function ensureMediaDir(): void {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

// Inspect the first ~12 bytes of the file and confirm the magic number matches
// the MIME the client claimed. Without this, an attacker uploads evil.exe
// with Content-Type: image/png and the file is saved as .png; the GET serves
// it with image/png MIME, enabling drive-by / polyglot attacks. Also catches
// honest mistakes (mislabelled file, transcode that left wrong header).
function detectMimeFromMagic(head: Buffer): string | null {
  if (head.length < 4) return null;
  // JPEG  FF D8 FF
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  // PNG   89 50 4E 47 0D 0A 1A 0A
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  // GIF   47 49 46 38
  if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) return 'image/gif';
  // WebP  RIFF....WEBP
  if (head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46
      && head.length >= 12
      && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return 'image/webp';
  // MP4/MOV  any ?? ?? ?? ?? 66 74 79 70 (ftyp box)
  if (head.length >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {
    const brand = head.subarray(8, 12).toString('ascii');
    if (brand.startsWith('qt')) return 'video/quicktime';
    return 'video/mp4';
  }
  // WebM/MKV  1A 45 DF A3  (EBML header — covers both)
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return 'video/webm';
  }
  return null;
}

function mimeMatches(declared: string, detected: string): boolean {
  if (declared === detected) return true;
  // Allow WebM ⇄ MKV — they share the EBML header.
  if (detected === 'video/webm' && declared === 'video/x-matroska') return true;
  // Allow generic mp4 declarations.
  if (detected === 'video/mp4' && declared === 'video/quicktime') return true;
  return false;
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export async function mediaRoutes(server: FastifyInstance): Promise<void> {
  ensureMediaDir();

  // POST /api/media/upload — multipart upload, returns saved file metadata
  server.post('/upload', async (req, reply) => {
    const data = await req.file();
    if (!data) {
      return reply.code(400).send({ error: 'No file provided' });
    }

    const mime = data.mimetype;
    const ext = ALLOWED_MIME[mime];
    if (!ext) {
      // Drain the stream so the connection closes cleanly
      await data.toBuffer().catch(() => {});
      return reply.code(415).send({
        error: `Unsupported media type: ${mime}. Allowed: ${Object.keys(ALLOWED_MIME).join(', ')}`,
      });
    }

    // Build a unique, safe filename: timestamp-uuid.ext
    const uuid = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const safeName = data.filename
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/\.[^.]+$/, ''); // strip original ext, we'll add the safe one
    const filename = `${Date.now()}-${uuid}-${safeName}${ext}`;
    const filePath = path.join(MEDIA_DIR, filename);

    try {
      const writeStream = fs.createWriteStream(filePath);
      await stream.pipeline(data.file, writeStream);
    } catch (err) {
      fs.rmSync(filePath, { force: true });
      throw err;
    }

    // Magic-byte validation: confirm the file content matches the declared MIME.
    // Without this, an attacker uploads evil.exe with Content-Type: image/png
    // and the saved file is served back as image/png — drive-by / polyglot vector.
    try {
      const fd = fs.openSync(filePath, 'r');
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      fs.closeSync(fd);
      const detected = detectMimeFromMagic(head);
      if (!detected || !mimeMatches(mime, detected)) {
        fs.rmSync(filePath, { force: true });
        return reply.code(415).send({
          error: `File magic bytes do not match declared MIME type "${mime}" (detected: ${detected ?? 'unknown'}).`,
        });
      }
    } catch (err) {
      fs.rmSync(filePath, { force: true });
      throw err;
    }

    const stat = fs.statSync(filePath);
    const absPath = path.resolve(filePath);

    return reply.send({
      filename,
      original_name: data.filename,
      mime_type: mime,
      size_bytes: stat.size,
      size_human: humanSize(stat.size),
      path: absPath,
      server_path: filePath,
      url: `/api/media/file/${filename}`,
      uploaded_at: new Date().toISOString(),
    });
  });

  // GET /api/media — list all uploaded files
  server.get('/', async (_req, reply) => {
    ensureMediaDir();
    const files = fs.readdirSync(MEDIA_DIR)
      .filter((f) => !f.startsWith('.'))
      .map((filename) => {
        const filePath = path.join(MEDIA_DIR, filename);
        try {
          const stat = fs.statSync(filePath);
          if (!stat.isFile()) return null;
          const ext = path.extname(filename).toLowerCase();
          const mime = Object.entries(ALLOWED_MIME).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream';
          return {
            filename,
            mime_type: mime,
            size_bytes: stat.size,
            size_human: humanSize(stat.size),
            path: path.resolve(filePath),
            server_path: filePath,
            url: `/api/media/file/${filename}`,
            uploaded_at: stat.mtime.toISOString(),
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b!.uploaded_at).getTime() - new Date(a!.uploaded_at).getTime());

    return reply.send({ files, total: files.length });
  });

  // GET /api/media/file/:filename — serve the file for preview
  server.get('/file/:filename', async (req, reply) => {
    const { filename } = req.params as { filename: string };
    // Prevent path traversal
    const safe = path.basename(filename);
    const filePath = path.join(MEDIA_DIR, safe);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return reply.code(404).send({ error: 'File not found' });
    }
    const ext = path.extname(safe).toLowerCase();
    const mime = Object.entries(ALLOWED_MIME).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream';
    reply.header('Content-Type', mime);
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(fs.createReadStream(filePath));
  });

  // DELETE /api/media/:filename — delete a file
  server.delete('/:filename', async (req, reply) => {
    const { filename } = req.params as { filename: string };
    const safe = path.basename(filename);
    const filePath = path.join(MEDIA_DIR, safe);
    if (!fs.existsSync(filePath)) {
      return reply.code(404).send({ error: 'File not found' });
    }
    fs.rmSync(filePath, { force: true });
    return reply.send({ success: true, deleted: safe });
  });
}
