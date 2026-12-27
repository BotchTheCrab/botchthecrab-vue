const crypto = require('node:crypto');

const packageArtApiUrl = 'https://tfwiki.net/mediawiki/api.php?action=parse&page=Package_art&prop=text&format=json&formatversion=2';
const maxResponseBytes = 2 * 1024 * 1024;
const upstreamTimeoutMs = 15000;
const cacheTtlMs = 24 * 60 * 60 * 1000;

let cachedResponse = null;
let cacheExpiresAt = 0;
let pendingFetch = null;

module.exports = {
  createHistoryFeedHandler
};

function createHistoryFeedHandler(logger) {
  return async function historyFeedHandler(request, response) {
    const origin = request.headers.origin;

    if (origin && !isAllowedOrigin(origin)) {
      response.status(403).send('Forbidden origin');
      return;
    }

    if (origin) {
      response.set('Access-Control-Allow-Origin', origin);
      response.set('Vary', 'Origin');
    }
    response.set('Access-Control-Allow-Methods', 'GET, HEAD');

    if (request.method === 'OPTIONS') {
      response.set('Access-Control-Allow-Headers', 'If-None-Match');
      response.status(204).end();
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.set('Allow', 'GET, HEAD').status(405).send('Method Not Allowed');
      return;
    }

    if (Object.keys(request.query || {}).length > 0) {
      response.status(400).send('Unexpected query parameters');
      return;
    }

    try {
      const result = await getOrFetchPackageArt();
      response
        .set('Content-Type', 'application/json; charset=utf-8')
        .set('Cache-Control', 'public, max-age=300, s-maxage=600')
        .set('ETag', result.etag);

      if (matchesIfNoneMatch(request.headers['if-none-match'], result.etag)) {
        response.status(304).end();
        return;
      }

      response.status(200);
      if (request.method === 'HEAD') {
        response.end();
        return;
      }

      response.send(result.data);
    } catch (error) {
      logger.error('Failed to fetch TFWiki Package_art history', error);
      response.status(502).send('Unable to fetch TFWiki Package_art');
    }
  };
}

function isAllowedOrigin(origin) {
  if (origin === 'https://botchthecrab.com' ||
      origin === 'https://www.botchthecrab.com') {
    return true;
  }

  return /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin);
}

function getOrFetchPackageArt() {
  const now = Date.now();

  if (cachedResponse !== null && now < cacheExpiresAt) {
    return Promise.resolve(cachedResponse);
  }

  if (pendingFetch) {
    return pendingFetch;
  }

  pendingFetch = Promise.resolve()
    .then(fetchPackageArt)
    .then((data) => {
      const etag = `"${crypto.createHash('sha256')
        .update(JSON.stringify(data))
        .digest('hex')}"`;
      cachedResponse = {data, etag};
      cacheExpiresAt = Date.now() + cacheTtlMs;
      return cachedResponse;
    })
    .finally(() => {
      pendingFetch = null;
    });

  return pendingFetch;
}

async function fetchPackageArt() {
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), upstreamTimeoutMs);

  try {
    const upstreamResponse = await fetch(packageArtApiUrl, {
      headers: {
        'User-Agent': 'BotchTheCrab/1.0 (+https://botchthecrab.com)',
        'Accept': 'application/json'
      },
      signal: abortController.signal
    });

    if (!upstreamResponse.ok) {
      throw new Error(`TFWiki returned HTTP ${upstreamResponse.status}`);
    }

    const contentLength = upstreamResponse.headers.get('content-length');
    if (contentLength !== null && Number(contentLength) > maxResponseBytes) {
      throw new Error('TFWiki response exceeded maximum size');
    }

    const body = await upstreamResponse.arrayBuffer();
    if (body.byteLength > maxResponseBytes) {
      throw new Error('TFWiki response exceeded maximum size');
    }

    const data = JSON.parse(new TextDecoder().decode(body));
    if (!data ||
        typeof data !== 'object' ||
        !data.parse ||
        typeof data.parse.text !== 'object' ||
        typeof data.parse.text['*'] !== 'string') {
      throw new Error('TFWiki response did not contain parsed page text');
    }

    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function matchesIfNoneMatch(ifNoneMatch, etag) {
  if (typeof ifNoneMatch !== 'string') {
    return false;
  }

  const currentTag = etag.replace(/^W\//, '');
  const requestTags = ifNoneMatch.match(/(?:W\/)?"[^"]*"|\*/g) || [];

  return requestTags.some((requestTag) =>
    requestTag === '*' || requestTag.replace(/^W\//, '') === currentTag
  );
}
