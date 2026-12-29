import { createHash, createHmac } from 'node:crypto';

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmac(key, value) {
  return createHmac('sha256', key).update(value, 'utf8').digest();
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(keyPath) {
  return keyPath.split('/').map(encodeRfc3986).join('/');
}

function formatAmzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

export function getS3Config() {
  const endpointRaw = process.env.STORAGE_S3_ENDPOINT?.trim()?.replace(/\/+$/, '');
  const bucket = process.env.STORAGE_S3_BUCKET?.trim();
  const accessKeyId = process.env.STORAGE_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.STORAGE_S3_SECRET_ACCESS_KEY?.trim();
  const rawRegion = process.env.STORAGE_S3_REGION?.trim();
  const quotaGb = Math.max(1, Number(process.env.STORAGE_QUOTA_GB || 10));

  if (!endpointRaw || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  let endpointUrl;
  try {
    endpointUrl = new URL(endpointRaw);
    if (endpointUrl.protocol !== 'https:') return null;
  } catch {
    return null;
  }

  const b2Match = endpointUrl.host.match(/^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i);
  const region = rawRegion || (b2Match ? b2Match[1].toLowerCase() : 'auto');

  return {
    endpoint: endpointUrl,
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    quotaBytes: Math.floor(quotaGb * 1024 * 1024 * 1024)
  };
}

function deriveSigningKey(secretAccessKey, dateStamp, region, service = 's3') {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

export function presignS3Url(cfg, { method, key, expiresSeconds = 900, queryParams = {} }) {
  const now = new Date();
  const amzDate = formatAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const host = cfg.endpoint.host;
  const canonicalUri = `/${encodeRfc3986(cfg.bucket)}/${encodePath(key)}`;
  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;

  const allParams = {
    ...queryParams,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${cfg.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host'
  };

  const canonicalQuery = Object.keys(allParams)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(String(allParams[k]))}`)
    .join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD'
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const signingKey = deriveSigningKey(cfg.secretAccessKey, dateStamp, cfg.region);
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return `${cfg.endpoint.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export async function deleteS3Object(cfg, key) {
  const url = presignS3Url(cfg, { method: 'DELETE', key, expiresSeconds: 120 });
  const res = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(8000) });
  if (!res.ok && res.status !== 404 && res.status !== 204) {
    throw new Error(`Bucket delete failed with status ${res.status}`);
  }
}

export function sanitizeFilename(name) {
  const cleaned = String(name || 'file')
    .replace(/[\r\n\0\/\\]+/g, '_')
    .replace(/[^a-zA-Z0-9._\- ()]+/g, '_')
    .trim()
    .slice(0, 140);
  return cleaned || 'file';
}
