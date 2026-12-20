export interface AppConfig {
  mode: 'local' | 'aws';
  stage: string;
  apiUrl: string;
  wsUrl: string;
  cognito?: { region: string; userPoolId: string; clientId: string };
  /** Demo accounts the deploy script publishes so a visitor can sign in with one tap. */
  demoUsers?: { userId: string; name: string; role: 'volunteer' | 'desk' | 'coordinator'; nsCode?: string; blurb: string; password: string }[];
}

let pending: Promise<AppConfig> | null = null;

function localDefault(): AppConfig {
  const host = typeof window === 'undefined' ? 'localhost' : window.location.hostname;
  return { mode: 'local', stage: 'local', apiUrl: `http://${host}:4000/api`, wsUrl: `ws://${host}:4000/ws` };
}

/** /config.json is written by the deploy script. Without it, the app talks to the local server. */
export function loadConfig(): Promise<AppConfig> {
  pending ??= fetch('/config.json', { cache: 'no-store' })
    .then((r) => (r.ok ? (r.json() as Promise<AppConfig>) : null))
    .catch(() => null)
    .then((c) => (c?.apiUrl ? c : localDefault()));
  return pending;
}
