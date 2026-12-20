import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArnFormat, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps, TimeZone } from 'aws-cdk-lib';
import { CfnRoute, CfnStage, CorsHttpMethod, HttpApi, HttpMethod, WebSocketApi, WebSocketStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration, WebSocketLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as amplify from 'aws-cdk-lib/aws-amplify';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction, type NodejsFunctionProps, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Schedule, ScheduleExpression, ScheduleTargetInput } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke as ScheduleLambda } from 'aws-cdk-lib/aws-scheduler-targets';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import type { Construct } from 'constructs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..');
const lambdaSrc = join(repoRoot, 'packages', 'backend', 'src', 'lambda');

export interface KhataStackProps extends StackProps {
  stage: string;
  /** Optional Bedrock model or inference profile id. Unset: the lexicon parser alone (spec N2). */
  bedrockModelId?: string;
  /** Optional address for the drift alarm (an SNS email subscription, confirmed by email). */
  alarmEmail?: string;
}

/**
 * The report's Figure 6 as one stack:
 * DynamoDB single table + Streams → re-planner Lambda; HTTP API (JWT/Cognito) → command,
 * needs, query and proof Lambdas; Step Functions Standard lease per claim; API Gateway
 * WebSocket push; EventBridge Scheduler ingest; CloudWatch EMF metrics, alarm and dashboard;
 * Amplify Hosting for the static Next.js export.
 */
export class KambalKhataStack extends Stack {
  constructor(scope: Construct, id: string, props: KhataStackProps) {
    super(scope, id, props);
    const { stage } = props;

    /* ------------------------------------------------------------- DynamoDB */
    const keyAttrs = {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: 'ttl',
      globalSecondaryIndexes: [
        { indexName: 'GSI1', partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING } },
        { indexName: 'GSI2', partitionKey: { name: 'GSI2PK', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'GSI2SK', type: dynamodb.AttributeType.STRING } },
      ],
    } satisfies Partial<dynamodb.TablePropsV2>;

    // The ledger is the system of record: kept on stack deletion, with point-in-time recovery.
    const table = new dynamodb.TableV2(this, 'Table', {
      ...keyAttrs,
      dynamoStream: dynamodb.StreamViewType.NEW_AND_OLD_IMAGES,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // Separate table for the integration tests (npm run test:it), so they never touch the ledger.
    const itTable = new dynamodb.TableV2(this, 'ItTable', { ...keyAttrs, removalPolicy: RemovalPolicy.DESTROY });

    /* -------------------------------------------------------------- Cognito */
    const pool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: false,
      signInAliases: { username: true },
      signInCaseSensitive: false,
      standardAttributes: { fullname: { required: false, mutable: true } },
      customAttributes: { nsCode: new cognito.StringAttribute({ minLen: 1, maxLen: 8, mutable: true }) },
      passwordPolicy: { minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: true },
      accountRecovery: cognito.AccountRecovery.NONE,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const client = pool.addClient('Web', {
      authFlows: { userPassword: true },
      // Visitors can change only their language setting through Cognito's own API, never their name
      // or shelter code (the shelter code decides which shelter a desk may edit). An empty list
      // does not do this: Cognito then allows every attribute. Admin calls are not limited by it.
      writeAttributes: new cognito.ClientAttributes().withStandardAttributes({ locale: true }),
      generateSecret: false,
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.hours(1),
      accessTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
    });
    for (const [groupName, precedence] of [
      ['coordinator', 1],
      ['desk', 2],
      ['volunteer', 3],
    ] as const) {
      new cognito.UserPoolGroup(this, `Group-${groupName}`, { userPool: pool, groupName, precedence });
    }

    /* ------------------------------------------------------------ WebSocket */
    const wsFn = this.fn('Ws', 'ws.ts', {
      environment: { STAGE: stage, TABLE_NAME: table.tableName, USER_POOL_ID: pool.userPoolId, USER_POOL_CLIENT_ID: client.userPoolClientId },
      memorySize: 256,
    });
    table.grantReadWriteData(wsFn);
    const wsIntegration = new WebSocketLambdaIntegration('WsIntegration', wsFn);
    const wsApi = new WebSocketApi(this, 'Push', {
      connectRouteOptions: { integration: wsIntegration },
      disconnectRouteOptions: { integration: wsIntegration },
      defaultRouteOptions: { integration: wsIntegration },
    });
    const wsStage = new WebSocketStage(this, 'PushStage', { webSocketApi: wsApi, stageName: 'live', autoDeploy: true });

    /* --------------------------------------------------------------- Lambdas */
    const proofFunctionName = `kk-${stage}-proof`;
    const base: Record<string, string> = {
      STAGE: stage,
      TABLE_NAME: table.tableName,
      WS_CALLBACK_URL: wsStage.callbackUrl,
    };
    const lease = this.fn('Lease', 'lease.ts', { environment: base, memorySize: 512 });

    /* --------------------------------------------- Step Functions lease (§3) */
    const waitForPickup = new tasks.LambdaInvoke(this, 'WaitForPickup', {
      lambdaFunction: lease,
      integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      payload: sfn.TaskInput.fromObject({ action: 'register', runId: sfn.JsonPath.stringAt('$.runId'), token: sfn.JsonPath.taskToken }),
      taskTimeout: sfn.Timeout.at('$.leaseSeconds'),
      heartbeatTimeout: sfn.Timeout.at('$.heartbeatSeconds'),
      resultPath: sfn.JsonPath.DISCARD,
    });
    const releaseOnTimeout = new tasks.LambdaInvoke(this, 'ReleaseOnTimeout', {
      lambdaFunction: lease,
      payload: sfn.TaskInput.fromObject({
        action: 'expire',
        runId: sfn.JsonPath.stringAt('$.runId'),
        volunteerId: sfn.JsonPath.stringAt('$.volunteerId'),
        error: sfn.JsonPath.objectAt('$.error'),
      }),
      payloadResponseOnly: true,
      retryOnServiceExceptions: true,
    });
    waitForPickup.addCatch(releaseOnTimeout, { errors: ['States.Timeout', 'States.HeartbeatTimeout'], resultPath: '$.error' });
    const leaseMachine = new sfn.StateMachine(this, 'LeaseMachine', {
      stateMachineType: sfn.StateMachineType.STANDARD,
      comment: 'One execution per claim, named after the run id. Ends on pickup or release, or releases the claim on timeout.',
      definitionBody: sfn.DefinitionBody.fromChainable(waitForPickup.next(new sfn.Succeed(this, 'Done'))),
      timeout: Duration.hours(2),
    });

    const withLease = { ...base, LEASE_STATE_MACHINE_ARN: leaseMachine.stateMachineArn };
    const commands = this.fn('HttpCommands', 'http.ts', { environment: { ...withLease, HANDLER_GROUP: 'commands' }, memorySize: 1024 });
    const needs = this.fn('HttpNeeds', 'http.ts', {
      environment: { ...withLease, HANDLER_GROUP: 'needs', ...(props.bedrockModelId ? { BEDROCK_MODEL_ID: props.bedrockModelId } : {}) },
      memorySize: 512,
    });
    const queries = this.fn('HttpQueries', 'http.ts', { environment: { ...withLease, HANDLER_GROUP: 'queries' }, memorySize: 1024 });
    const proof = this.fn('HttpProof', 'http.ts', {
      functionName: proofFunctionName,
      environment: { ...withLease, HANDLER_GROUP: 'proof', PROOF_FUNCTION_NAME: proofFunctionName },
      memorySize: 1769, // one full vCPU for the 200-way race
      timeout: Duration.minutes(5),
    });
    const replanner = this.fn('Replanner', 'replanner.ts', { environment: withLease, memorySize: 1024, timeout: Duration.minutes(1) });
    const ingest = this.fn('Ingest', 'ingest.ts', {
      environment: { ...withLease, USER_POOL_ID: pool.userPoolId },
      memorySize: 1024,
      timeout: Duration.minutes(5),
    });

    // The board's reset button: the proof Lambda starts the ingest Lambda's `reset` action.
    proof.addEnvironment('INGEST_FUNCTION_NAME', ingest.functionName);
    ingest.grantInvoke(proof);

    const writers = [lease, commands, needs, proof, replanner, ingest];
    for (const f of writers) {
      table.grantReadWriteData(f);
      wsApi.grantManageConnections(f);
      // Task-token calls take no resource ARN; scoping them to the machine would also make the
      // lease Lambda depend on the machine that invokes it.
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['states:SendTaskSuccess', 'states:SendTaskHeartbeat', 'states:SendTaskFailure'], resources: ['*'] }));
      if (f !== lease) leaseMachine.grantStartExecution(f);
    }
    // Queries are read-mostly, but GET /invariant runs the lease sweeper.
    table.grantReadWriteData(queries);
    wsApi.grantManageConnections(queries);
    queries.addToRolePolicy(new iam.PolicyStatement({ actions: ['states:SendTaskSuccess'], resources: ['*'] }));

    // The proof Lambda queues a test, then invokes itself asynchronously to run it.
    proof.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['lambda:InvokeFunction'],
        resources: [this.formatArn({ service: 'lambda', resource: 'function', resourceName: proofFunctionName, arnFormat: ArnFormat.COLON_RESOURCE_NAME })],
      }),
    );
    if (props.bedrockModelId) {
      needs.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['bedrock:InvokeModel'],
          resources: [`arn:${this.partition}:bedrock:*::foundation-model/*`, `arn:${this.partition}:bedrock:*:${this.account}:inference-profile/*`],
        }),
      );
    }
    ingest.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminSetUserPassword', 'cognito-idp:AdminUpdateUserAttributes', 'cognito-idp:AdminAddUserToGroup'],
        resources: [pool.userPoolArn],
      }),
    );

    /* ---------------------------------------------- Streams → re-planner (§6) */
    const prefix = (pk: string, sk?: string) =>
      lambda.FilterCriteria.filter({ dynamodb: { Keys: { PK: { S: lambda.FilterRule.beginsWith(pk) }, ...(sk ? { SK: { S: lambda.FilterRule.beginsWith(sk) } } : {}) } } });
    replanner.addEventSource(
      new DynamoEventSource(table, {
        startingPosition: lambda.StartingPosition.LATEST,
        batchSize: 100,
        maxBatchingWindow: Duration.seconds(0),
        bisectBatchOnError: true,
        reportBatchItemFailures: true,
        retryAttempts: 10,
        parallelizationFactor: 1,
        filters: [prefix('SHELTER#', 'NEED#'), prefix('RUN#'), prefix('BUNDLE#'), prefix('POINT#'), prefix('LEDGER#')],
      }),
    );

    /* -------------------------------------------------------------- HTTP API */
    // Security headers on every response; hashed build files cached for a year; config.json never.
    // connect-src names the API Gateway and Cognito hosts of this region (the API URL is created
    // below, so the wildcard is by service and region).
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https://tile.openstreetmap.org",
      `connect-src 'self' https://*.execute-api.${this.region}.amazonaws.com wss://*.execute-api.${this.region}.amazonaws.com https://cognito-idp.${this.region}.amazonaws.com`,
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ');
    const header = (key: string, value: string) => `      - key: '${key}'\n        value: '${value.replace(/'/g, "''")}'`;
    const customHeaders = [
      'customHeaders:',
      "  - pattern: '**'",
      '    headers:',
      header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains'),
      header('X-Content-Type-Options', 'nosniff'),
      header('X-Frame-Options', 'DENY'),
      header('Referrer-Policy', 'strict-origin-when-cross-origin'),
      header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()'),
      header('Content-Security-Policy', csp),
      "  - pattern: '/_next/static/**'",
      '    headers:',
      header('Cache-Control', 'public, max-age=31536000, immutable'),
      "  - pattern: '/config.json'",
      '    headers:',
      header('Cache-Control', 'no-store'),
      '',
    ].join('\n');
    const amplifyApp = new amplify.CfnApp(this, 'Web', {
      name: `kambal-khata-${stage}`,
      platform: 'WEB',
      customHeaders,
      // Unknown paths get 404.html with a 404 status. ("404" alone is a 302 redirect to the page.)
      customRules: [{ source: '/<*>', target: '/404.html', status: '404-200' }],
    });
    const branch = new amplify.CfnBranch(this, 'WebMain', { appId: amplifyApp.attrAppId, branchName: 'main', stage: 'PRODUCTION' });
    const webOrigin = `https://${branch.branchName}.${amplifyApp.attrDefaultDomain}`;

    const http = new HttpApi(this, 'Api', {
      corsPreflight: {
        allowOrigins: [webOrigin, 'http://localhost:3000'],
        allowHeaders: ['authorization', 'content-type', 'idempotency-key'],
        allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.POST, CorsHttpMethod.PUT, CorsHttpMethod.OPTIONS],
        maxAge: Duration.hours(1),
      },
    });
    const authorizer = new HttpJwtAuthorizer('Cognito', `https://cognito-idp.${this.region}.amazonaws.com/${pool.userPoolId}`, {
      jwtAudience: [client.userPoolClientId],
    });
    const integrations = new Map<lambda.IFunction, HttpLambdaIntegration>();
    const via = (f: lambda.IFunction) => {
      let i = integrations.get(f);
      if (!i) integrations.set(f, (i = new HttpLambdaIntegration(`${f.node.id}Integration`, f)));
      return i;
    };
    http.addRoutes({ path: '/health', methods: [HttpMethod.GET], integration: via(queries) });
    // Aggregate counts for the landing page. Public on purpose; the handler returns no names.
    const [impactRoute] = http.addRoutes({ path: '/public/impact', methods: [HttpMethod.GET], integration: via(queries) });
    const secured: [string, HttpMethod, lambda.IFunction][] = [
      ['/{proxy+}', HttpMethod.GET, queries],
      ['/bundles/{id}/claim', HttpMethod.POST, commands],
      ['/runs/{proxy+}', HttpMethod.POST, commands],
      ['/points/{id}/donations', HttpMethod.POST, commands],
      ['/needs/parse', HttpMethod.POST, needs],
      ['/shelters/{ns}/needs', HttpMethod.PUT, needs],
      ['/proof/{test}', HttpMethod.POST, proof],
      ['/replay/policy', HttpMethod.POST, proof],
      ['/admin/reset', HttpMethod.POST, proof],
    ];
    for (const [path, method, f] of secured) http.addRoutes({ path, methods: [method], integration: via(f), authorizer });
    // Cap what an anonymous visitor can cost: a modest ceiling everywhere, a tighter one on the public route.
    const apiStage = http.defaultStage!.node.defaultChild as CfnStage;
    apiStage.defaultRouteSettings = { throttlingBurstLimit: 400, throttlingRateLimit: 200 };
    // The route must exist before the stage can carry settings for it (CloudFormation orders by references only).
    apiStage.addDependency(impactRoute!.node.defaultChild as CfnRoute);
    apiStage.routeSettings = { 'GET /public/impact': { ThrottlingBurstLimit: 40, ThrottlingRateLimit: 20 } };

    /* ------------------------------------------------- Scheduler ingest (§7.6) */
    const ist = TimeZone.ASIA_KOLKATA;
    const scheduled: [string, ScheduleExpression, Record<string, unknown>][] = [
      ['DusibDaily', ScheduleExpression.cron({ minute: '30', hour: '19', timeZone: ist }), { action: 'dusib' }],
      ['ForecastHourly', ScheduleExpression.cron({ minute: '5', timeZone: ist }), { action: 'forecast' }],
      ['InvariantEvery5Min', ScheduleExpression.rate(Duration.minutes(5)), { action: 'invariant' }],
      // Puts the public demo accounts back if a visitor changed or deleted the one they used.
      ['DemoUsersEvery5Min', ScheduleExpression.rate(Duration.minutes(5)), { action: 'demo-users' }],
    ];
    for (const [id, schedule, input] of scheduled) {
      new Schedule(this, id, {
        schedule,
        description: `Kambal Khata ${stage}: ${input.action}`,
        target: new ScheduleLambda(ingest, { input: ScheduleTargetInput.fromObject(input), retryAttempts: 2 }),
      });
    }

    /* -------------------------------------------- Metrics, alarm, dashboard */
    const metric = (metricName: string, statistic = 'Maximum', period = Duration.minutes(1)) =>
      new cloudwatch.Metric({ namespace: 'KambalKhata', metricName, dimensionsMap: { Stage: stage }, statistic, period });
    const driftAlarm = new cloudwatch.Alarm(this, 'StockDriftAlarm', {
      alarmName: `kambal-khata-${stage}-stock-drift`,
      alarmDescription: 'Ledger and materialised counters disagree (spec L3). Any non-zero value is a bug.',
      metric: metric('StockDriftUnits'),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    const doubleAlarm = new cloudwatch.Alarm(this, 'DoubleClaimAlarm', {
      alarmName: `kambal-khata-${stage}-double-claims`,
      alarmDescription: 'A bundle is held by more than one active run.',
      metric: metric('DoubleClaims'),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    if (props.alarmEmail) {
      const topic = new sns.Topic(this, 'AlarmTopic');
      topic.addSubscription(new subs.EmailSubscription(props.alarmEmail));
      driftAlarm.addAlarmAction(new cwActions.SnsAction(topic));
      doubleAlarm.addAlarmAction(new cwActions.SnsAction(topic));
    }
    const dashboard = new cloudwatch.Dashboard(this, 'Dashboard', { dashboardName: `kambal-khata-${stage}`, defaultInterval: Duration.hours(6) });
    dashboard.addWidgets(
      new cloudwatch.AlarmStatusWidget({ title: 'Ledger health', alarms: [driftAlarm, doubleAlarm], width: 6, height: 4 }),
      new cloudwatch.GraphWidget({ title: 'Stock drift units (must be 0)', left: [metric('StockDriftUnits')], width: 9, height: 6 }),
      new cloudwatch.GraphWidget({ title: 'Double claims (must be 0)', left: [metric('DoubleClaims')], width: 9, height: 6 }),
    );
    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Claims',
        left: [metric('ClaimSuccess', 'Sum'), metric('ClaimConflicts', 'Sum'), metric('LeaseReleased', 'Sum')],
        width: 12,
        height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: 'Re-route latency (ms)',
        left: [metric('RerouteLatencyMs', 'p50'), metric('RerouteLatencyMs', 'p95'), metric('RerouteLatencyMs', 'Maximum')],
        width: 12,
        height: 6,
      }),
    );

    /* ---------------------------------------------------------------- Outputs */
    const out = (id: string, value: string) => new CfnOutput(this, id, { value });
    out('Stage', stage);
    out('Region', this.region);
    out('TableName', table.tableName);
    out('ItTableName', itTable.tableName);
    out('UserPoolId', pool.userPoolId);
    out('UserPoolClientId', client.userPoolClientId);
    out('HttpApiUrl', http.apiEndpoint);
    out('WsUrl', wsStage.url);
    out('LeaseStateMachineArn', leaseMachine.stateMachineArn);
    out('IngestFunctionName', ingest.functionName);
    out('AmplifyAppId', amplifyApp.attrAppId);
    out('AmplifyBranch', branch.branchName);
    out('WebUrl', webOrigin);
    out('DashboardUrl', `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards:name=${dashboard.dashboardName}`);
  }

  private fn(id: string, entry: string, props: Partial<NodejsFunctionProps>) {
    const { environment, ...rest } = props;
    return new NodejsFunction(this, id, {
      entry: join(lambdaSrc, entry),
      handler: 'handler',
      projectRoot: repoRoot,
      depsLockFilePath: join(repoRoot, 'package-lock.json'),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: Duration.seconds(29),
      logGroup: new logs.LogGroup(this, `${id}Logs`, { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
      bundling: {
        format: OutputFormat.ESM,
        target: 'node24',
        minify: true,
        sourceMap: true,
        // Bundle the SDK too, so the deployed code runs the versions the tests ran.
        externalModules: [],
        mainFields: ['module', 'main'],
        banner: "import { createRequire as __kkCreateRequire } from 'node:module'; const require = __kkCreateRequire(import.meta.url);",
      },
      ...rest,
      environment: { NODE_OPTIONS: '--enable-source-maps', ...environment },
    });
  }
}
