export const getAccessToken = async () => {
    const hassConnection = window.hassConnection || window.parent?.hassConnection;
    if (hassConnection) {
        try {
            const conn = await hassConnection;
            const auth = conn?.auth;
            if (auth) {
                if (auth.expired) {
                    if (!auth._refreshPromise) {
                        auth._refreshPromise = Promise.resolve(auth.refreshAccessToken()).finally(() => {
                            auth._refreshPromise = null;
                        });
                    }
                    await auth._refreshPromise;
                }
                const token = auth.accessToken || auth.data?.access_token;
                if (token) return token;
            }
        } catch (err) {
            console.warn(`Unable to get access token from Home Assistant: ${err}`);
        }
    }
    try {
        const raw = localStorage?.getItem?.('hassTokens');
        if (raw) {
            return JSON.parse(raw)?.access_token || '';
        }
    } catch (_) { /* ignore */ }
    return '';
};
