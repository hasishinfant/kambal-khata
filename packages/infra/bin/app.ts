import { App, Tags } from 'aws-cdk-lib';
import { KambalKhataStack } from '../lib/stack';

const app = new App();
const stage = String(app.node.tryGetContext('stage') ?? 'prod');
const bedrockModelId = app.node.tryGetContext('bedrockModelId') as string | undefined;
const alarmEmail = app.node.tryGetContext('alarmEmail') as string | undefined;

const stack = new KambalKhataStack(app, `KambalKhata-${stage}`, {
  stage,
  bedrockModelId: bedrockModelId || undefined,
  alarmEmail: alarmEmail || undefined,
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'ap-southeast-2' },
  description: 'Kambal Khata: append-only custody ledger for winter donations to Delhi night shelters',
});
Tags.of(stack).add('project', 'kambal-khata');
Tags.of(stack).add('stage', stage);
