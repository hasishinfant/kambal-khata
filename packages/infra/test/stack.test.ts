import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { KambalKhataStack } from '../lib/stack';

/** The report's Figure 6, pinned. Bundling is skipped: this checks the template, not the code. */
let t: Template;
beforeAll(() => {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new KambalKhataStack(app, 'Test', { stage: 'test', env: { account: '111111111111', region: 'ap-southeast-2' } });
  t = Template.fromStack(stack);
}, 120_000);

describe('infrastructure (CDK)', () => {
  it('single table with streams, two GSIs and TTL; a separate integration-test table', () => {
    t.resourceCountIs('AWS::DynamoDB::GlobalTable', 2);
    t.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      StreamSpecification: { StreamViewType: 'NEW_AND_OLD_IMAGES' },
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'GSI1' }), Match.objectLike({ IndexName: 'GSI2' })]),
    });
  });

  it('A1: Cognito with the three groups and a JWT authoriser', () => {
    for (const g of ['volunteer', 'desk', 'coordinator']) t.hasResourceProperties('AWS::Cognito::UserPoolGroup', { GroupName: g });
    t.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', { AuthorizerType: 'JWT' });
  });

  it('S1/S3: Standard state machine waits for a task token with path-based lease and heartbeat, and releases on timeout', () => {
    const sm = t.findResources('AWS::StepFunctions::StateMachine');
    const [res] = Object.values(sm);
    expect(res!.Properties.StateMachineType).toBe('STANDARD');
    const def = JSON.stringify(res!.Properties.DefinitionString);
    expect(def).toContain('lambda:invoke.waitForTaskToken');
    expect(def).toContain('TimeoutSecondsPath\\":\\"$.leaseSeconds');
    expect(def).toContain('HeartbeatSecondsPath\\":\\"$.heartbeatSeconds');
    expect(def).toContain('States.Timeout');
    expect(def).toContain('States.HeartbeatTimeout');
    expect(def).toContain('ReleaseOnTimeout');
  });

  it('R1: the stream feeds the re-planner through five key-prefix filters, with partial-batch retry', () => {
    t.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      StartingPosition: 'LATEST',
      BisectBatchOnFunctionError: true,
      FunctionResponseTypes: ['ReportBatchItemFailures'],
      FilterCriteria: { Filters: Match.arrayWith([Match.objectLike({ Pattern: Match.stringLikeRegexp('NEED#') })]) },
    });
    const [esm] = Object.values(t.findResources('AWS::Lambda::EventSourceMapping'));
    expect(esm!.Properties.FilterCriteria.Filters).toHaveLength(5);
  });

  it('R2: a WebSocket API for push', () => {
    t.hasResourceProperties('AWS::ApiGatewayV2::Api', { ProtocolType: 'WEBSOCKET' });
    t.hasResourceProperties('AWS::ApiGatewayV2::Api', { ProtocolType: 'HTTP' });
  });

  it('I1/I2: Scheduler runs DUSIB daily at 19:30 IST, the forecast hourly and the invariant every 5 minutes', () => {
    t.resourceCountIs('AWS::Scheduler::Schedule', 3);
    t.hasResourceProperties('AWS::Scheduler::Schedule', { ScheduleExpression: 'cron(30 19 * * ? *)', ScheduleExpressionTimezone: 'Asia/Kolkata' });
    t.hasResourceProperties('AWS::Scheduler::Schedule', { ScheduleExpression: 'rate(5 minutes)' });
  });

  it('M1: an alarm on any non-zero stock drift', () => {
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'StockDriftUnits',
      Namespace: 'KambalKhata',
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
      TreatMissingData: 'notBreaching',
    });
  });

  it('runs every function on Node 24 / arm64 and hosts the web app on Amplify', () => {
    const fns = Object.values(t.findResources('AWS::Lambda::Function'));
    expect(fns).toHaveLength(8);
    for (const f of fns) {
      expect(f.Properties.Runtime).toBe('nodejs24.x');
      expect(f.Properties.Architectures).toEqual(['arm64']);
    }
    t.resourceCountIs('AWS::Amplify::App', 1);
    t.hasResourceProperties('AWS::Amplify::Branch', { BranchName: 'main' });
  });
});
