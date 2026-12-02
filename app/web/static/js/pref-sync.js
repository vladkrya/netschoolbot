// Настройки синхронизации хранятся отдельно в каждом браузере.
export function prefSyncEnabled(name) {
  try {
    return localStorage.getItem(`ns-${name}-sync`) !== 'off';
  } catch {
    return true;
  }
}

export function onlySyncedPrefs(values) {
  return Object.fromEntries(Object.entries(values).filter(([name]) => prefSyncEnabled(name)));
}
