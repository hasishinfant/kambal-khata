import { defineConfig } from 'vitest/config';

// Integration tests against a real DynamoDB table (spec E1-E5, "not only DynamoDB Local").
// Requires AWS credentials and KK_IT_TABLE (the KambalKhata-it table created by the CDK stack).
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.it.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
