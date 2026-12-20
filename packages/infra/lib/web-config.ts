/** What the deployed web app reads from /config.json. Built here so a test can pin its shape. */

export interface DemoSignIn {
  userId: string;
  name: string;
  role: 'volunteer' | 'desk' | 'coordinator';
  nsCode?: string;
  blurb: string;
  password: string;
}

export interface WebConfig {
  mode: 'aws';
  stage: string;
  apiUrl: string;
  wsUrl: string;
  cognito: { region: string; userPoolId: string; clientId: string };
  /** Ready-to-click demo accounts. Public on purpose: this is a demo pool with demo data. */
  demoUsers?: DemoSignIn[];
}

export interface StackOutputs {
  Region: string;
  UserPoolId: string;
  UserPoolClientId: string;
  HttpApiUrl: string;
  WsUrl: string;
}

export function buildWebConfig(
  stage: string,
  o: StackOutputs,
  users: { userId: string; name: string; role: string; nsCode?: string; password: string }[] = [],
  blurbs: Record<string, string> = {},
): WebConfig {
  const known = new Set(['volunteer', 'desk', 'coordinator']);
  const demoUsers = users
    .filter((u) => known.has(u.role) && u.password)
    .map((u) => ({
      userId: u.userId,
      name: u.name,
      role: u.role as DemoSignIn['role'],
      ...(u.nsCode ? { nsCode: u.nsCode } : {}),
      blurb: blurbs[u.userId] ?? '',
      password: u.password,
    }));
  return {
    mode: 'aws',
    stage,
    apiUrl: o.HttpApiUrl,
    wsUrl: o.WsUrl,
    cognito: { region: o.Region, userPoolId: o.UserPoolId, clientId: o.UserPoolClientId },
    ...(demoUsers.length ? { demoUsers } : {}),
  };
}
