import type {Identity} from '../shared/contracts';
type RuntimeBindings = { [K in keyof CloudflareBindings]: CloudflareBindings[K] extends string ? string : CloudflareBindings[K] };
export interface Env extends Omit<RuntimeBindings,'JOBS'|'TRAINER'|'CF_ACCESS_API_AUD'|'CF_ACCESS_SERVICE_IDS'> { JOBS:Queue<{runId:string}>; TRAINER:DurableObjectNamespace; CF_ACCESS_API_AUD?:string; CF_ACCESS_SERVICE_IDS?:string; }

export type AppBindings={Bindings:Env;Variables:{identity:Identity;requestId:string}};
