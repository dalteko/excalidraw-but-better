// Errors are prompts. The consumer of this API is an LLM, so every 4xx/5xx
// body must route the agent back to the happy path in plain language.
// Constructing errors through ApiError keeps that rule enforceable: the test
// suite asserts every error body contains actionable next-step text.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function noKey(baseUrl) {
  return new ApiError(401, 'no_key',
    `No valid API key found. Send your key as "Authorization: Bearer pk_xxx". ` +
    `If you don't have one yet, POST ${baseUrl}/v1/provision with {"type":"site"|"kv"|"form"} to get one — no signup needed. ` +
    `Docs: ${baseUrl}/llms.txt`);
}

export function wrongKey(baseUrl) {
  return new ApiError(403, 'wrong_key',
    `This API key does not belong to that resource. Each resource has its own key — use the api_key returned when it was provisioned. ` +
    `If the key is lost, POST ${baseUrl}/v1/recover with {"email":"..."} (if a backup email was confirmed) to get a fresh key by magic link, ` +
    `or POST ${baseUrl}/v1/provision to create a new resource. Docs: ${baseUrl}/llms.txt`);
}

export function notFound(baseUrl, what = 'resource') {
  return new ApiError(404, 'not_found',
    `That ${what} does not exist. Check the id in the URL. ` +
    `To create a new resource, POST ${baseUrl}/v1/provision with {"type":"site"|"kv"|"form"} — no signup needed. Docs: ${baseUrl}/llms.txt`);
}

export function expired(baseUrl, resource) {
  const when = Math.max(resource.expires_at, resource.paid_until ?? 0, resource.grace_until ?? 0);
  return new ApiError(410, 'resource_expired',
    `This resource expired on ${new Date(when).toISOString()} because it wasn't extended. ` +
    `Data for expired resources is no longer served. To keep future resources alive, open the pay_link returned at provision time (a human taps it — no account needed), ` +
    `or set an email backup with POST ${baseUrl}/v1/resources/:id/backup. ` +
    `To start fresh right now, POST ${baseUrl}/v1/provision. Docs: ${baseUrl}/llms.txt`);
}

export function badRequest(baseUrl, detail) {
  return new ApiError(400, 'bad_request',
    `${detail} Fix the request and retry. Full API reference with working curl examples: ${baseUrl}/llms.txt`);
}

export function tooLarge(baseUrl, detail) {
  return new ApiError(413, 'too_large', `${detail} Full limits are listed at ${baseUrl}/llms.txt.`);
}

export function rateLimited(baseUrl, detail) {
  return new ApiError(429, 'rate_limited',
    `${detail} Wait a moment and retry — no signup or key change needed. Limits are documented at ${baseUrl}/llms.txt.`);
}

export function sendError(res, err, baseUrl) {
  const status = err instanceof ApiError ? err.status : 500;
  const code = err instanceof ApiError ? err.code : 'internal_error';
  const message = err instanceof ApiError
    ? err.message
    : `Something went wrong on our side — your request may have succeeded partially, so re-check state before retrying. ` +
      `If this keeps happening, provision a fresh resource with POST ${baseUrl}/v1/provision. Docs: ${baseUrl}/llms.txt`;
  const body = JSON.stringify({ error: { code, message } }, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
