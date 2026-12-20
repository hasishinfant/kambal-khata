/**
 * npm run deploy [-- --stage prod] [--skip-infra] [--skip-web] [--skip-seed]
 *                [--bedrock-model <id>] [--alarm-email <address>] [--public-demo]
 *
 * 1. cdk deploy (packages/infra) and read the outputs.
 * 2. Seed: real DUSIB shelters, tonight's forecast, the replay night and the demo Cognito users.
 *    Passwords are generated in the Lambda and written only to demo-users.local.json (gitignored).
 *    --public-demo also publishes those sign-ins inside config.json, so the deployed page offers
 *    one-tap demo accounts. Anyone with the link can then sign in as every role, coordinator
 *    included: use it for a demo stack only, never for one that holds real data.
 * 3. Write packages/web/public/config.json (gitignored), build the static export and publish it
 *    to Amplify Hosting as a manual deployment. config.json is deleted once the build has copied
 *    it into out/, so `npm run dev` stays in local mode afterwards.
 *
 * Needs AWS credentials (for example `aws login`) and a bootstrapped account/region
 * (`npx cdk bootstrap` once, from packages/infra).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { AmplifyClient, CreateDeploymentCommand, GetJobCommand, StartDeploymentCommand } from '@aws-sdk/client-amplify';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { DEMO_USERS } from '@kk/core';
import { zipSync } from 'fflate';
import { buildWebConfig } from '../packages/infra/lib/web-config';

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const stage = opt('stage') ?? 'prod';
const stackName = `KambalKhata-${stage}`;
const outputsFile = join(root, 'cdk-outputs.json');

function run(cmd: string, cmdArgs: string[], cwd: string) {
  console.log(`\n$ ${cmd} ${cmdArgs.join(' ')}`);
  const r = spawnSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs[0] ?? ''} failed (exit ${r.status})`);
}

type Outputs = Record<string, string>;

function readOutputs(): Outputs {
  if (!existsSync(outputsFile)) throw new Error('cdk-outputs.json not found: deploy the stack first (drop --skip-infra).');
  const all = JSON.parse(readFileSync(outputsFile, 'utf8')) as Record<string, Outputs>;
  const o = all[stackName];
  if (!o) throw new Error(`No outputs for ${stackName} in cdk-outputs.json`);
  return o;
}

async function deployInfra() {
  const ctx = ['-c', `stage=${stage}`];
  const model = opt('bedrock-model');
  const email = opt('alarm-email');
  if (model) ctx.push('-c', `bedrockModelId=${model}`);
  if (email) ctx.push('-c', `alarmEmail=${email}`);
  run('npx', ['cdk', 'deploy', stackName, '--require-approval', 'never', '--outputs-file', outputsFile, ...ctx], join(root, 'packages', 'infra'));
}

async function seed(o: Outputs) {
  let written: { userId: string; name: string; role: string; nsCode?: string; password: string }[] | undefined;
  console.log('\nSeeding shelters, forecast, the replay night and demo users…');
  const lambda = new LambdaClient({ region: o.Region });
  const res = await lambda.send(
    new InvokeCommand({ FunctionName: o.IngestFunctionName, Payload: new TextEncoder().encode(JSON.stringify({ action: 'seed', reset: true, users: true })) }),
  );
  const text = new TextDecoder().decode(res.Payload);
  if (res.FunctionError) throw new Error(`seed failed: ${text}`);
  const out = JSON.parse(text) as {
    dusib: { ok: boolean; shelters?: number; error?: string } | null;
    forecast: { ok: boolean; error?: string };
    drift: number;
    users?: { userId: string; name: string; role: string; nsCode?: string; password: string }[];
  };
  console.log(`  DUSIB: ${out.dusib ? (out.dusib.ok ? 'fetched live' : `live fetch failed, used the committed snapshot (${out.dusib.error})`) : 'already loaded'}`);
  console.log(`  Forecast: ${out.forecast.ok ? 'fetched live' : `not refreshed (${out.forecast.error})`}`);
  console.log(`  Ledger drift after seeding: ${out.drift}`);
  if (out.users?.length) {
    const file = join(root, 'demo-users.local.json');
    writeFileSync(file, `${JSON.stringify({ stage, webUrl: o.WebUrl, note: 'Demo sign-ins. Gitignored; never commit this file.', users: out.users }, null, 2)}\n`);
    console.log(`  ${out.users.length} demo users; sign-ins written to ${relative(root, file)} (gitignored).`);
    written = out.users;
  }
  return written;
}

function zipDir(dir: string) {
  const files: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[relative(dir, p).split(sep).join('/')] = readFileSync(p);
    }
  };
  walk(dir);
  return zipSync(files, { level: 9 });
}

/** Passwords from the seed we just ran, or from the file an earlier deploy wrote. */
function demoSignIns(fresh: { userId: string; name: string; role: string; nsCode?: string; password: string }[] | undefined) {
  if (fresh?.length) return fresh;
  const file = join(root, 'demo-users.local.json');
  if (!existsSync(file)) return [];
  return (JSON.parse(readFileSync(file, 'utf8')) as { users?: NonNullable<typeof fresh> }).users ?? [];
}

async function publishWeb(o: Outputs, seeded?: { userId: string; name: string; role: string; nsCode?: string; password: string }[]) {
  // With --public-demo the sign-ins ride along in config.json, so the page can offer one-click demo accounts.
  const blurbs = Object.fromEntries(DEMO_USERS.map((u) => [u.userId, u.blurb]));
  const config = buildWebConfig(stage, o as never, flag('public-demo') ? demoSignIns(seeded) : [], blurbs);
  const publicDir = join(root, 'packages', 'web', 'public');
  const configFile = join(publicDir, 'config.json');
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  try {
    run('npm', ['run', 'build', '-w', '@kk/web'], root);
  } finally {
    // The build has copied it into out/. Left in public/, it would switch `npm run dev` to AWS.
    rmSync(configFile, { force: true });
    // Remove the folder only if this script left it empty; real static assets would stay.
    if (existsSync(publicDir) && readdirSync(publicDir).length === 0) rmSync(publicDir, { recursive: true });
  }

  const zip = zipDir(join(root, 'packages', 'web', 'out'));
  console.log(`\nPublishing ${(zip.length / 1024).toFixed(0)} KB to Amplify Hosting…`);
  const amplify = new AmplifyClient({ region: o.Region });
  const created = await amplify.send(new CreateDeploymentCommand({ appId: o.AmplifyAppId, branchName: o.AmplifyBranch }));
  const put = await fetch(created.zipUploadUrl!, { method: 'PUT', body: zip, headers: { 'content-type': 'application/zip' } });
  if (!put.ok) throw new Error(`upload failed: HTTP ${put.status}`);
  await amplify.send(new StartDeploymentCommand({ appId: o.AmplifyAppId, branchName: o.AmplifyBranch, jobId: created.jobId }));
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const job = await amplify.send(new GetJobCommand({ appId: o.AmplifyAppId, branchName: o.AmplifyBranch, jobId: created.jobId! }));
    const status = job.job?.summary?.status;
    if (status === 'SUCCEED') return;
    if (status === 'FAILED' || status === 'CANCELLED') throw new Error(`Amplify deployment ${status}`);
  }
  throw new Error('Amplify deployment did not finish in 6 minutes');
}

async function main() {
  if (!flag('skip-infra')) await deployInfra();
  const o = readOutputs();
  const seeded = flag('skip-seed') ? undefined : await seed(o);
  if (!flag('skip-web')) await publishWeb(o, seeded);
  console.log(`\nDone.
  Web app:    ${o.WebUrl}
  API:        ${o.HttpApiUrl}
  Dashboard:  ${o.DashboardUrl}
  Sign-ins:   demo-users.local.json
  Proof:      sign in as the coordinator and open the Board; run E1-E7 there.
  Integration tests: KK_IT_TABLE=${o.ItTableName} AWS_REGION=${o.Region} npm run test:it`);
}

main().catch((e) => {
  console.error(`\nDeploy stopped: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
