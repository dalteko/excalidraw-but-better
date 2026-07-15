// In-memory sliding-window rate limiter. Launch-scale traffic fits on one
// process; if that stops being true, this is the seam to swap.

export class RateLimiter {
  constructor() {
    this.hits = new Map();
    this.lastPrune = Date.now();
  }

  // Returns true if the action is allowed; records the hit when allowed.
  allow(bucket, limit, windowMs, now = Date.now()) {
    this.pruneOccasionally(now);
    const cutoff = now - windowMs;
    let arr = this.hits.get(bucket);
    if (!arr) {
      arr = [];
      this.hits.set(bucket, arr);
    }
    while (arr.length && arr[0] <= cutoff) arr.shift();
    if (arr.length >= limit) return false;
    arr.push(now);
    return true;
  }

  pruneOccasionally(now) {
    if (now - this.lastPrune < 5 * 60_000) return;
    this.lastPrune = now;
    for (const [bucket, arr] of this.hits) {
      if (!arr.length || arr[arr.length - 1] < now - 60 * 60_000) this.hits.delete(bucket);
    }
  }
}
