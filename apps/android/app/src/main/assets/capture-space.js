(function (origin, requestId, spaceId) {
    const isCapturePage = () => location.origin === origin && /^\/mobile\/capture\/?$/.test(location.pathname);
    if (!isCapturePage()) return false;

    // Keep the web editor's form, authentication and retry behavior. Scope only the capture calls.
    const fetchKey = Symbol.for('nono.android.captureOriginalFetch');
    const originalFetch = window[fetchKey] ??= window.fetch.bind(window);
    window.fetch = function (input, init) {
        if (!isCapturePage()) return originalFetch(input, init);
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.origin !== location.origin) return originalFetch(input, init);

        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
        if (url.pathname === '/api/admin/spaces' && method === 'GET') {
            return originalFetch(input, init).then(async response => {
                if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) return response;
                const envelope = await response.clone().json();
                if (!Array.isArray(envelope?.data?.items)) return response;
                const items = envelope.data.items.filter(space => space.id === spaceId && !space.archived);
                const headers = new Headers(response.headers);
                headers.delete('Content-Length');
                headers.delete('Content-Encoding');
                return new Response(JSON.stringify({ ...envelope, data: { ...envelope.data, items, defaultSpaceId: items[0]?.id ?? null } }),
                    { status: response.status, statusText: response.statusText, headers });
            });
        }
        const readFolders = url.pathname === '/api/admin/folders' && method === 'GET';
        const saveCapture = url.pathname === '/api/mobile/bookmarks' && method === 'POST';
        if (!readFolders && !saveCapture) return originalFetch(input, init);

        const request = new Request(input instanceof Request ? input : url.href, init);
        const send = () => {
            const headers = new Headers(request.headers);
            headers.set('X-Space-Id', String(spaceId));
            return originalFetch(new Request(request, { headers, redirect: 'error' }));
        };
        if (readFolders) return send();
        return request.clone().json().then(body => {
            if (body?.requestId !== requestId) throw new Error('The capture space does not match this request');
            return send();
        });
    };
    return true;
})
