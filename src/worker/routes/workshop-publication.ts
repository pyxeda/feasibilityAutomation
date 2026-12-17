import {Hono} from 'hono';
import type {AppBindings} from '../types';
import {WorkshopPublicationRepository} from '../repositories/workshop-publication';
import {AssignmentReadinessRepository} from '../repositories/assignment-readiness';
import {assignmentReport,assignmentStatus,evidenceFor,verifyMetrics} from '../services/assignment-readiness';
export const workshopPublication=new Hono<AppBindings>();
workshopPublication.get('/',async c=>c.json({enabled:c.env.WORKSHOP_REVIEW_ENABLED==='true',counts:await new WorkshopPublicationRepository(c.env).counts()}));
workshopPublication.get('/assignment-ready',async c=>{
 const rows=await new AssignmentReadinessRepository(c.env).unassigned(),counts:Record<string,number>={},items:Array<{id:string;name:string;subject:string;title:string;venue?:string;deadline?:string}>=[];
 for(const row of rows){
  const decision=assignmentStatus(row);
  if(decision.state==='ready'){
   const evidence=evidenceFor(row);
   if(evidence&&await verifyMetrics(c.env,evidence)){if(items.length<25)items.push({id:row.id,name:row.name,subject:row.subject_area,title:evidence.title,venue:evidence.venue?.name,deadline:evidence.venue?.deadline});}
   else {counts.needs_evidence=(counts.needs_evidence??0)+1;continue;}
  }
  counts[decision.state]=(counts[decision.state]??0)+1;
 }
 return c.json({counts,items});
});
workshopPublication.get('/:id/assignment-report',async c=>{
 const row=await new AssignmentReadinessRepository(c.env).current(c.req.param('id'));
 const evidence=row&&evidenceFor(row);
 if(!row||!evidence||!await verifyMetrics(c.env,evidence))return c.json({error:'Verified experiment evidence is not available.'},404);
 return c.body(assignmentReport(evidence,assignmentStatus(row)),200,{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename="publication-feasibility.md"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
});
workshopPublication.get('/:id',async c=>{
 const data=await new WorkshopPublicationRepository(c.env).get(c.req.param('id'));
 const row=data&&await new AssignmentReadinessRepository(c.env).current(c.req.param('id'));
 const decision=row&&assignmentStatus(row), evidence=row&&evidenceFor(row), verified=!!evidence&&await verifyMetrics(c.env,evidence);
 const safeDecision=decision&&decision.state==='ready'&&!verified?{state:'needs_evidence',reason:'Measured evidence is not accessible.',expiry:null}:decision;
 return data?c.json({...data,assignment:safeDecision,assignmentReport:verified,enabled:c.env.WORKSHOP_REVIEW_ENABLED==='true'}):c.json({error:'Project not found.'},404);
});
