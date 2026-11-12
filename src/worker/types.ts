import type {Identity} from '../shared/contracts';
export interface Env { DB:D1Database; ARTIFACTS:R2Bucket; JOBS:Queue<{runId:string}>; TRAINER:DurableObjectNamespace; ASSETS:Fetcher; APP_URL:string; ENVIRONMENT:string; ALLOW_DEV_AUTH:string; CF_ACCESS_TEAM_DOMAIN:string; CF_ACCESS_AUD:string; WORKSPACE_ID:string; APP_RELEASE_VERSION:string; TRAINING_ENABLED:string }
export type AppBindings={Bindings:Env;Variables:{identity:Identity;requestId:string}};
