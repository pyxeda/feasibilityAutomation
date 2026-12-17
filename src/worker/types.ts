import type {Identity} from '../shared/contracts';
type RuntimeBindings = { [K in keyof CloudflareBindings]: CloudflareBindings[K] extends string ? string : CloudflareBindings[K] };
export type StudyEmailSender={send(message:{from:string;to:string;subject:string;text:string}):Promise<{messageId:string}>};
export interface Env extends Omit<RuntimeBindings,'JOBS'|'TRAINER'|'CF_ACCESS_API_AUD'|'CF_ACCESS_SERVICE_IDS'> { JOBS:Queue<{runId:string}>; TRAINER:DurableObjectNamespace; CF_ACCESS_API_AUD?:string; CF_ACCESS_SERVICE_IDS?:string; DETECTION_HOST?:DurableObjectNamespace; DETECTION_HOSTED_ENABLED?:string; DETECTION_HOSTED_MODELS?:string; STUDY_EMAIL?:StudyEmailSender; STUDY_EMAIL_FROM?:string; COMPLETED_STUDY_UPLOAD_NOTIFY_TO?:string; WORKSHOP_EXECUTOR?:DurableObjectNamespace; WORKSHOP_EXPERIMENTS_ENABLED?:string; WORKSHOP_EXPERIMENT_CONCURRENCY?:string; WORKSHOP_CURATOR_EMAILS?:string; WORKSHOP_EXPERIMENT_UI?:string; WORKSHOP_SOURCING_UI?:string; ASSIGNMENT_EVIDENCE_REQUIRED?:string; WORKSHOP_REVIEW_ENABLED?:string; WORKSHOP_AUTO_ENQUEUE?:string; WORKSHOP_AUTO_ENQUEUE_FROM?:string; }

export type AppBindings={Bindings:Env;Variables:{identity:Identity;requestId:string}};
