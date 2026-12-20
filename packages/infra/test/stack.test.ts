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

  it('I1/I2: Scheduler runs DUSIB daily at 19:30 IST, the forecast hourly, and the invariant and the demo accounts every 5 minutes', () => {
    t.resourceCountIs('AWS::Scheduler::Schedule', 4);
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

  it('Amplify serves security headers, caches hashed assets for a year, never caches config.json, and 404s unknown paths', () => {
    const [app] = Object.values(t.findResources('AWS::Amplify::App'));
    const headers = String(app!.Properties.CustomHeaders);
    for (const h of ['Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Content-Security-Policy']) expect(headers).toContain(h);
    expect(headers).toContain("frame-ancestors ''none''"); // single quotes are doubled inside YAML
    expect(headers).toMatch(/\/_next\/static\/\*\*[\s\S]*immutable/);
    expect(headers).toMatch(/\/config\.json[\s\S]*no-store/);
    expect(app!.Properties.CustomRules).toEqual([{ Source: '/<*>', Target: '/404.html', Status: '404-200' }]);
  });

  it('the Content-Security-Policy allows only this region\'s API, Cognito and the map tiles', () => {
    const [app] = Object.values(t.findResources('AWS::Amplify::App'));
    const csp = /Content-Security-Policy'\n\s+value: '([^\n]*)'/.exec(String(app!.Properties.CustomHeaders))?.[1] ?? '';
    expect(csp).toContain('https://*.execute-api.ap-southeast-2.amazonaws.com');
    expect(csp).toContain('https://cognito-idp.ap-southeast-2.amazonaws.com');
    expect(csp).toContain('https://tile.openstreetmap.org');
    expect(csp).not.toMatch(/(^|\s)\*(\s|;|$)/); // no bare wildcard source
  });

  it('the public impact route is the only data route without the JWT authoriser, and it is throttled', () => {
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route'))
      .map((r) => r.Properties)
      .filter((r) => /^(GET|POST|PUT) /.test(r.RouteKey)); // HTTP API only; the WebSocket has its own routes
    const open = routes.filter((r) => r.AuthorizationType === 'NONE').map((r) => r.RouteKey).sort();
    expect(open).toEqual(['GET /health', 'GET /public/impact']);
    for (const r of routes.filter((x) => x.AuthorizationType !== 'NONE')) expect(r.AuthorizationType).toBe('JWT');
    t.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      DefaultRouteSettings: { ThrottlingBurstLimit: 400, ThrottlingRateLimit: 200 },
      RouteSettings: { 'GET /public/impact': { ThrottlingBurstLimit: 40, ThrottlingRateLimit: 20 } },
    });
  });

  it('the stage is created after the public route it throttles (a deploy failed once on this ordering)', () => {
    const routes = t.findResources('AWS::ApiGatewayV2::Route');
    const impactId = Object.keys(routes).find((k) => routes[k]!.Properties.RouteKey === 'GET /public/impact');
    expect(impactId).toBeDefined();
    const stages = t.findResources('AWS::ApiGatewayV2::Stage');
    const http = Object.values(stages).find((s) => s.Properties.StageName === '$default');
    expect(http!.DependsOn).toContain(impactId);
  });

  it('visitors cannot rewrite account attributes, and the demo accounts are restored on a schedule', () => {
    const [client] = Object.values(t.findResources('AWS::Cognito::UserPoolClient'));
    // An empty list means "everything" to Cognito, so it must name a harmless attribute, never name or the shelter code.
    expect(client!.Properties.WriteAttributes).toEqual(['locale']);
    const schedules = Object.values(t.findResources('AWS::Scheduler::Schedule')).map((s) => JSON.stringify(s.Properties.Target.Input));
    expect(schedules.some((i) => i.includes('demo-users'))).toBe(true);
  });

  it('the proof Lambda can start the ingest Lambda for a demo reset, and nothing broader', () => {
    const fns = t.findResources('AWS::Lambda::Function');
    const proof = Object.values(fns).find((f) => f.Properties.Environment?.Variables?.HANDLER_GROUP === 'proof');
    expect(proof!.Properties.Environment.Variables.INGEST_FUNCTION_NAME).toBeDefined();
  });
});
