let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export async function apiFetch<T>(
  url: string,
  authToken: string | null,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    if (res.status === 401 && !url.includes('/api/auth/')) {
      unauthorizedHandler?.();
    }
    const errObj = (data && typeof data === 'object' ? data : {}) as {
      error?: string;
      detail?: string;
      message?: string;
    };
    throw new Error(
      errObj.error || errObj.detail || errObj.message || `HTTP ${res.status}`
    );
  }

  return (data ?? {}) as T;
}
