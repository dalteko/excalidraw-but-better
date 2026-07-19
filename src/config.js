// Central configuration. Every env var the system reads is defined here and
// documented in .env.example. Defaults are chosen so the whole system runs
// locally with zero cloud credentials.

const int = (v, d) => (v === undefined || v === '' ? d : parseInt(v, 10));

export function loadConfig(env = process.env) {
  const port = int(env.PORT, 3000);
  const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

  return {
    port,
    baseUrl,
    dataDir: env.DATA_DIR || './data',

    // Lifecycle timing. TTL is configurable so tests/demos can use seconds
    // instead of days.
    ttlSeconds: int(env.TTL_SECONDS, 7 * 24 * 3600),
    graceSeconds: int(env.GRACE_SECONDS, 3 * 24 * 3600),
    oneOffExtensionSeconds: int(env.ONE_OFF_EXTENSION_SECONDS, 30 * 24 * 3600),
    subscriptionPeriodSeconds: int(env.SUBSCRIPTION_PERIOD_SECONDS, 30 * 24 * 3600),
    expiryWarningSeconds: int(env.EXPIRY_WARNING_SECONDS, 2 * 24 * 3600),
    sweepIntervalMs: int(env.SWEEP_INTERVAL_MS, 60_000),

    // Site serving. When SITE_DOMAIN is set (production), site URLs are
    // https://<slug>.<SITE_DOMAIN> and routing is Host-header based.
    // When unset (local dev), sites are served path-based at /s/<slug>/.
    siteDomain: env.SITE_DOMAIN || null,

    // Size caps (trust & safety, day one).
    siteMaxBytes: int(env.SITE_MAX_BYTES, 10 * 1024 * 1024),
    kvMaxKeys: int(env.KV_MAX_KEYS, 1000),
    kvMaxValueBytes: int(env.KV_MAX_VALUE_BYTES, 64 * 1024),
    formMaxSubmissions: int(env.FORM_MAX_SUBMISSIONS, 500),
    formMaxBodyBytes: int(env.FORM_MAX_BODY_BYTES, 64 * 1024),

    // Rate limits.
    provisionPerHourPerIp: int(env.PROVISION_RATE_LIMIT_PER_HOUR, 30),
    requestsPerMinutePerKey: int(env.KEY_RATE_LIMIT_PER_MINUTE, 240),
    recoverPerHourPerIp: int(env.RECOVER_RATE_LIMIT_PER_HOUR, 10),
    formPostsPerMinutePerIp: int(env.FORM_RATE_LIMIT_PER_MINUTE, 60),

    // Tier 2: secrets proxy.
    proxyCallsPerMinute: int(env.PROXY_RATE_LIMIT_PER_MINUTE, 60),
    proxyMaxRequestBytes: int(env.PROXY_MAX_REQUEST_BYTES, 1024 * 1024),
    proxyMaxResponseBytes: int(env.PROXY_MAX_RESPONSE_BYTES, 5 * 1024 * 1024),
    proxyTimeoutMs: int(env.PROXY_TIMEOUT_MS, 20_000),
    // SSRF guard: whether proxy targets may resolve to private/loopback
    // addresses. Defaults open in dev mode (no Stripe key — local upstreams
    // are the point) and closed in live mode; the env var overrides either
    // way ('1' allows, '0' refuses).
    proxyAllowPrivateTargets: env.PROXY_ALLOW_PRIVATE_TARGETS !== undefined
      ? env.PROXY_ALLOW_PRIVATE_TARGETS === '1'
      : !env.STRIPE_SECRET_KEY,

    // Tier 2: end-user auth.
    loginPerHourPerIp: int(env.LOGIN_RATE_LIMIT_PER_HOUR, 30),
    usersMaxPerSite: int(env.USERS_MAX_PER_SITE, 1000),
    loginLinkTtlSeconds: int(env.LOGIN_LINK_TTL_SECONDS, 15 * 60),
    sessionTtlSeconds: int(env.SESSION_TTL_SECONDS, 30 * 24 * 3600),

    // Operator access. Admin endpoints are disabled unless a token is set.
    adminToken: env.ADMIN_TOKEN || null,

    // Stripe. Live mode activates when a secret key is present; otherwise the
    // dev adapter fabricates deterministic pay links and a local simulator.
    stripeSecretKey: env.STRIPE_SECRET_KEY || null,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || null,
    stripePriceExtension: env.STRIPE_PRICE_EXTENSION || null,
    stripePriceSubscription: env.STRIPE_PRICE_SUBSCRIPTION || null,

    // Email. Live mode activates when a Resend API key is present; otherwise
    // messages land in a local outbox on disk, readable at /dev/outbox.
    resendApiKey: env.RESEND_API_KEY || null,
    emailFrom: env.EMAIL_FROM || 'port3000 <hello@port3000.app>',
  };
}

// URL for a site resource, correct for the running environment.
export function siteUrl(config, slug) {
  if (config.siteDomain) return `https://${slug}.${config.siteDomain}/`;
  return `${config.baseUrl}/s/${slug}/`;
}
