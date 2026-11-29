// Entry point for "npx cdk synth / diff / deploy" (see cdk.json). Region from AWS_REGION / your AWS profile.
import { App } from 'aws-cdk-lib';
import { TrustVaultStack } from './stack.js';

const app = new App();
new TrustVaultStack(app, 'TrustVault', { anchorRetainDays: Number(app.node.tryGetContext('anchorRetainDays') ?? 365) });
