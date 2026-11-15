export const signInMarker = 'api_signin';

export function signInUrl(hash: string): string {
  return '/api/auth/complete?view=' + encodeURIComponent(hash||'#dashboard');
}

/** Access redirects cannot complete inside fetch; establish its API cookie by navigation. */
export async function loadIdentity(
  url: URL,
  request: typeof fetch = fetch,
  navigate: (url: string) => void = value => location.replace(value),
): Promise<any> {
  let needsSignIn = false;
  try {
    const response = await request('/api/me', { credentials: 'same-origin', redirect: 'manual' });
    needsSignIn = response.type === 'opaqueredirect' || response.status === 401 ||
      (response.ok && !response.headers.get('content-type')?.includes('application/json'));
    if (needsSignIn) throw new Error('Please sign in to continue.');
    if (!response.ok) throw new Error(`Could not load your account (${response.status}).`);
    return await response.json();
  } catch (error) {
    if ((needsSignIn || error instanceof TypeError) && !url.searchParams.has(signInMarker)) {
      navigate(signInUrl(url.hash));
      return undefined;
    }
    throw error;
  }
}
