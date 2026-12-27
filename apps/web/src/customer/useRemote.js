import { useEffect, useState } from 'react';
import { apiRequest } from '../services/api.js';
import { accountError } from './account.js';

export function useRemote(path, token, revision = 0) {
    const key = JSON.stringify([path, token, revision]);
    const [result, setResult] = useState(null);

    useEffect(() => {
        if (!path || !token) return;
        const controller = new AbortController();
        apiRequest(path, { token, signal: controller.signal })
            .then(data => { if (!controller.signal.aborted) setResult({ key, data }); })
            .catch(error => {
                if (!controller.signal.aborted) setResult({ key, status: error.status, error: error.status === 403 ? error.message : accountError(error) });
            });
        return () => controller.abort();
    }, [path, token, key]);

    return result?.key === key ? result : { loading: Boolean(path && token) };
}
