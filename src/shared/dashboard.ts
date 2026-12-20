import {z} from 'zod';

export const dashboardStates=['unassigned_good','needs_publication_review','in_progress','unprocessed','failed','weak','poor','assigned_good','archived'] as const;
export type DashboardState=typeof dashboardStates[number];
export const dashboardLabels:Record<DashboardState,string>={unassigned_good:'Good · unassigned',needs_publication_review:'Needs publication review',in_progress:'In progress',unprocessed:'Unprocessed',failed:'Failed',weak:'Weak',poor:'Poor',assigned_good:'Good · assigned',archived:'Archived'};
export const dashboardQuery=z.object({
 subject:z.string().min(1).max(150).optional(),
 q:z.string().trim().max(150).optional(),
 state:z.enum(dashboardStates).optional(),
 tieMonths:z.coerce.number().int().min(1).max(120).optional(),
 tieStatus:z.enum(['needs_review','active','expired']).optional(),
 expiryFrom:z.iso.date().optional(),
 expiryTo:z.iso.date().optional(),
 expiringSoon:z.enum(['true']).optional(),
 page:z.coerce.number().int().min(1).max(1000000).default(1),
 pageSize:z.coerce.number().int().min(1).max(100).default(25),
}).strict();
export type DashboardCounts=Record<DashboardState,number>&{total:number};
export type DashboardData={rows:(DashboardCounts&{subject:string})[];totals:DashboardCounts;goodBySource?:{staff:number;automator:number;dotReviewed?:number;unverified?:number}};
