// Tiny pub/sub: apiClient reports whether requests reach the server, OfflineBanner listens.
type Listener = (offline: boolean) => void;

const listeners = new Set<Listener>();
let isOffline = false;

export function reportNetworkStatus(offline: boolean) {
    if (offline === isOffline) return;
    isOffline = offline;
    listeners.forEach((l) => l(offline));
}

export function subscribeNetworkStatus(listener: Listener) {
    listeners.add(listener);
    listener(isOffline);
    return () => { listeners.delete(listener); };
}
