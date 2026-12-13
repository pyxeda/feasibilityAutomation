import type {Identity} from '../shared/contracts';
type RuntimeBindings = { [K in keyof CloudflareBindings]: CloudflareBindings[K] extends string ? string : CloudflareBindings[K] };
export interface Env extends Omit<RuntimeBindings,'JOBS'|'TRAINER'|'CF_ACCESS_API_AUD'|'CF_ACCESS_SERVICE_IDS'> { JOBS:Queue<{runId:string}>; TRAINER:DurableObjectNamespace; CF_ACCESS_API_AUD?:string; CF_ACCESS_SERVICE_IDS?:string; DETECTION_HOST?:DurableObjectNamespace; DETECTION_HOSTED_ENABLED?:string; DETECTION_HOSTED_MODELS?:string; }

export type AppBindings={Bindings:Env;Variables:{identity:Identity;requestId:string}};
