import { describe, expect, it } from 'vitest';
import { buildWebConfig } from '../lib/web-config';

const outputs = { Region: 'eu-north-1', UserPoolId: 'eu-north-1_x', UserPoolClientId: 'client', HttpApiUrl: 'https://api.example', WsUrl: 'wss://ws.example/live' };

describe('web config written by the deploy script', () => {
  it('carries the stack outputs the page needs', () => {
    expect(buildWebConfig('prod', outputs)).toEqual({
      mode: 'aws',
      stage: 'prod',
      apiUrl: 'https://api.example',
      wsUrl: 'wss://ws.example/live',
      cognito: { region: 'eu-north-1', userPoolId: 'eu-north-1_x', clientId: 'client' },
    });
  });

  it('adds ready-to-click demo accounts with their blurbs, and nothing else about a user', () => {
    const cfg = buildWebConfig('prod', outputs, [{ userId: 'vol-ritu', name: 'Ritu', role: 'volunteer', password: 'pw1' }, { userId: 'desk-sunita', name: 'Sunita ji', role: 'desk', nsCode: '011', password: 'pw2' }], { 'vol-ritu': 'DU student' });
    expect(cfg.demoUsers).toEqual([
      { userId: 'vol-ritu', name: 'Ritu', role: 'volunteer', blurb: 'DU student', password: 'pw1' },
      { userId: 'desk-sunita', name: 'Sunita ji', role: 'desk', nsCode: '011', blurb: '', password: 'pw2' },
    ]);
  });

  it('drops users with an unknown role or no password, and omits the list when none are left', () => {
    expect(buildWebConfig('prod', outputs, [{ userId: 'x', name: 'X', role: 'admin', password: 'p' }, { userId: 'y', name: 'Y', role: 'desk', password: '' }]).demoUsers).toBeUndefined();
    expect(buildWebConfig('prod', outputs, []).demoUsers).toBeUndefined();
  });
});
