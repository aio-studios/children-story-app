// Waits for `work` for at most `ms`, then carries on with `fallback`. For steps worth doing but not
// worth blocking a page or a story on: with Supabase unreachable, auth-js retries an expired session's
// refresh for about 30 seconds. The work itself isn't cancelled, its answer is just ignored.
export async function withTimeout<T, F>(work: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<F>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
