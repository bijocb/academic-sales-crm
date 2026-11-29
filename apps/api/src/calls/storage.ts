import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/** Where call audio lives (A-055): a private bucket; playback through short-lived signed links. */
export abstract class RecordingStorage {
  abstract readonly name: string;
  abstract put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** A link valid for `seconds`, or null when the API streams the audio itself (sandbox). */
  abstract signedUrl(key: string, seconds: number): Promise<string | null>;
  abstract get(key: string): Promise<Buffer | null>;
  abstract delete(key: string): Promise<void>;
}

export class S3RecordingStorage extends RecordingStorage {
  readonly name = 's3';
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
  ) {
    super();
  }
  async put(key: string, body: Buffer, contentType: string) {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ServerSideEncryption: 'AES256',
      }),
    );
  }
  signedUrl(key: string, seconds: number) {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: seconds,
    });
  }
  async get(key: string) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
  }
  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/** SANDBOX — development and tests only, never in production. Keeps audio in memory. */
export class SandboxRecordingStorage extends RecordingStorage {
  readonly name = 'sandbox';
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  async put(key: string, body: Buffer, contentType: string) {
    this.objects.set(key, { body, contentType });
  }
  async signedUrl() {
    return null;
  }
  async get(key: string) {
    return this.objects.get(key)?.body ?? null;
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}

export function buildRecordingStorage(c: {
  NODE_ENV: string;
  RECORDINGS_S3_BUCKET?: string;
  RECORDINGS_S3_REGION?: string;
  RECORDINGS_S3_ENDPOINT?: string;
  RECORDINGS_S3_ACCESS_KEY_ID?: string;
  RECORDINGS_S3_SECRET_ACCESS_KEY?: string;
}): RecordingStorage | null {
  if (c.RECORDINGS_S3_BUCKET && c.RECORDINGS_S3_ACCESS_KEY_ID && c.RECORDINGS_S3_SECRET_ACCESS_KEY)
    return new S3RecordingStorage(
      new S3Client({
        region: c.RECORDINGS_S3_REGION ?? 'auto',
        ...(c.RECORDINGS_S3_ENDPOINT ? { endpoint: c.RECORDINGS_S3_ENDPOINT } : {}),
        credentials: {
          accessKeyId: c.RECORDINGS_S3_ACCESS_KEY_ID,
          secretAccessKey: c.RECORDINGS_S3_SECRET_ACCESS_KEY,
        },
      }),
      c.RECORDINGS_S3_BUCKET,
    );
  return c.NODE_ENV === 'production' ? null : new SandboxRecordingStorage();
}
