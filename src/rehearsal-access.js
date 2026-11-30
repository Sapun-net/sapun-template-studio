import fs from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';

const PROJECT_READ = /^\/api\/projects\/[a-zA-Z0-9_-]+(?:\/(?:tasks|releases|permissions|agent|agent\/runs\/[a-zA-Z0-9_-]+|tasks\/[a-zA-Z0-9_-]+\/attachments\/[a-zA-Z0-9_-]+))?$/;
const SCREENSHOT = /^\/media\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp)$/i;
const STUDIO_READ = new Set(['/', '/index.html', '/app.js', '/styles.css', '/favicon.svg', '/api/health', '/api/projects']);
const digest = (value) => createHash('sha256').update(value).digest();

export function rehearsalAccess(env, host) {
  if (!env.STUDIO_REHEARSAL_ORIGIN) {
    if (env.STUDIO_REHEARSAL_PASSWORD_FILE) throw new Error('Set STUDIO_REHEARSAL_ORIGIN to enable closed rehearsal mode');
    return null;
  }
  const origin = new URL(env.STUDIO_REHEARSAL_ORIGIN);
  if (origin.origin !== env.STUDIO_REHEARSAL_ORIGIN ||
      (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1')) ||
      host !== '127.0.0.1' || !env.STUDIO_DATA_DIR) {
    throw new Error('Rehearsal requires an exact HTTPS origin or local loopback, a loopback bind and explicit copied data');
  }
  const credential = env.STUDIO_REHEARSAL_PASSWORD_FILE;
  if (!credential) throw new Error('A rehearsal owner credential file is required');
  const file = fs.lstatSync(credential);
  if (!file.isFile() || (file.mode & 0o077) !== 0 || file.size > 1024) {
    throw new Error('Rehearsal credential must be a private regular file');
  }
  const password = fs.readFileSync(credential, 'utf8').trim();
  if (!/^[A-Za-z0-9_=-]{32,128}$/.test(password)) throw new Error('Use a randomly generated rehearsal password');
  const expected = digest(`Basic ${Buffer.from(`owner:${password}`).toString('base64')}`);
  return (request, response, pathname) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    if (request.headers.host !== origin.host) return 421;
    if (!timingSafeEqual(digest(request.headers.authorization || ''), expected)) {
      response.setHeader('WWW-Authenticate', 'Basic realm="SAPUN Studio rehearsal", charset="UTF-8"');
      return 401;
    }
    if ((request.headers.origin && request.headers.origin !== origin.origin) ||
        request.headers['sec-fetch-site'] === 'cross-site') return 403;
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.setHeader('Allow', 'GET, HEAD');
      return 405;
    }
    if (!STUDIO_READ.has(pathname) && !PROJECT_READ.test(pathname) && !SCREENSHOT.test(pathname)) return 403;
    return 0;
  };
}
