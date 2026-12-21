import {describe,it,expect} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DashboardMatrix,DashboardDatasetTable,dashboardShade,followDashboardLink} from '../src/client/workspace/Dashboard';
import type {DashboardCounts} from '../src/shared/dashboard';
const empty:DashboardCounts={unassigned_good:0,suggested_good:0,needs_publication_review:0,in_progress:0,unprocessed:0,failed:0,weak:0,poor:0,assigned_good:0,archived:0,total:0};
describe('dashboard visibility',()=>{
 it('keeps zero cells and totals as plain text while retaining all nonzero drill-downs',()=>{
  const dashboard={rows:[{...empty,subject:'A',unassigned_good:1,failed:4,total:5},{...empty,subject:'B',failed:16,total:16}],totals:{...empty,unassigned_good:1,failed:20,total:21}};
  const html=renderToStaticMarkup(createElement(DashboardMatrix,{dashboard,onSelect:()=>{}}));
  expect(html.match(/class="dashboard-count"/g)).toHaveLength(8);expect(html.match(/class="dashboard-zero"/g)).toHaveLength(25);
  expect(html).not.toContain(': 0 datasets');expect(html).toContain('All categories · All states: 21 datasets');
  expect(html).toContain('A · All states: 5 datasets');expect(html).toContain('All categories · Failed: 20 datasets');
  expect(html).toContain('tabindex="0"');expect(html).toContain('Darker = more datasets');
  // Individual cell shading uses 16 as its maximum, excluding row/column/grand totals.
  expect(html).toContain('background-color:rgb(215, 215, 215)');
 });
 it('handles empty inventories and keeps shading monotonic and readable',()=>{
  expect(dashboardShade(0,0)).toBe('rgb(255, 255, 255)');expect(dashboardShade(0,16)).toBe('rgb(255, 255, 255)');
  expect(dashboardShade(4,16)).toBe('rgb(235, 235, 235)');expect(dashboardShade(16,16)).toBe('rgb(215, 215, 215)');
  const html=renderToStaticMarkup(createElement(DashboardMatrix,{dashboard:{rows:[],totals:empty},onSelect:()=>{}}));expect(html).not.toContain('<button');
 });
});

describe('dashboard drill-down actions',()=>{
 const p={id:'p',name:'Images',subject_area:'Space',stage:'completed',feasibility:'poor',accuracy:.78947,dataset_key:'snapshot',current_run_id:'r',current_run_kind:'analysis',current_run_status:'completed'};
 const render=(state:any,dataset:any)=>renderToStaticMarkup(createElement(DashboardDatasetTable,{datasets:[dataset],state,onClose:()=>{},onSaved:()=>{}}));
 it('links staff assessments to their own assignment workflow without fabricating metrics',()=>{
  const html=render('unassigned_good',{id:'manual',source:'staff',name:'Staff report',subject_area:'Plants',project_code:'PRJ-123456',stage:'completed',report_url:'https://docs.google.com/document/d/fixture/edit',feasibility:'successful'});
  expect(html).toContain('#completed?study=PRJ-123456');expect(html).toContain('Staff study');expect(html).toContain('Manage study');expect(html).toContain('aria-label="Open feasibility report for Staff report"');expect(html).toContain('class="dashboard-project-title" href="#completed?study=PRJ-123456">Staff report</a>');expect(html).not.toContain('Mark Good');expect(html).not.toContain('NaN');
 });
 it('opens the current verified PDF inline and keeps pending and withdrawn reports out of the primary path',()=>{
  const ready=render('poor',p);
  expect(ready).toContain('/api/feasibility/runs/r/deliverables/feasibility-report.pdf?view=inline');
  expect(ready).toContain('Manage dataset');
  for(const row of [{...p,accuracy:null},{...p,invalid_result:1},{...p,stage:'analyzing'},{...p,input_spec:'{"qualityThreshold":null}'}]){
   const html=render(undefined,row);expect(html).not.toContain('feasibility-report.pdf');expect(html).toContain('Manage dataset');
  }
 });
 it('shows original accuracy and reversible acceptance for Poor',()=>{const html=render('poor',p);expect(html).toContain('78.9%');expect(html).toContain('Mark Good');const accepted=render('unassigned_good',{...p,feasibility:'good',quality_override:JSON.stringify({runId:'r'})});expect(accepted).toContain('78.9%');expect(accepted).toContain('Undo override');});
 it('shows failure causes and supported recovery without Student or Status',()=>{const html=render('failed',{...p,stage:'failed',current_run_status:'failed',current_run_kind:'fetch',error:'Download byte budget exceeded'});expect(html).toContain('Download byte budget exceeded');expect(html).toContain('Adjust limits &amp; retry');expect(html).not.toContain('<th>Student');expect(html).not.toContain('<th>Status');expect(html).not.toContain('Mark Good');const invalid=render('failed',{...p,stage:'failed',current_run_kind:'fetch',error:'Missing labels'});expect(invalid).toContain('Inspect dataset');expect(invalid).not.toContain('Adjust limits');});
 it('shows remaining time and completed milestones without Student',()=>{const html=render('in_progress',{...p,stage:'analyzing',progress:{eta:{state:'estimated',remainingSeconds:120,basis:'epochs'},lastCompletedEvent:{event:'epoch',phase:'final training',epoch:2}}});expect(html).toContain('ETA remaining');expect(html).toContain('~2 min');expect(html).toContain('final training · epoch 2 complete');expect(html).not.toContain('<th>Student');expect(html).not.toContain('Mark Good');});
});

it('renders the curated dashboard report and both companion links without claiming technical success',()=>{
 const row={id:'curated',name:'A curated study',subject_area:'Space',stage:'completed',feasibility:'poor',source:'automator',catalog_decision:'good',catalog_report_url:'https://docs.google.com/document/d/example-report/edit',catalog_dataset_url:'https://drive.google.com/drive/folders/example-dataset',catalog_target_name:'Workshop',catalog_target_url:'https://example.org/venue'};
 const h=renderToStaticMarkup(createElement(DashboardDatasetTable,{datasets:[row],state:'unassigned_good',onClose:()=>{},onSaved:()=>{}}));
 expect(h).toContain('https://docs.google.com/document/d/example-report/edit');expect(h).toContain('https://drive.google.com/drive/folders/example-dataset');expect(h).toContain('https://example.org/venue');
 expect(h).not.toContain('feasibility-report.pdf');
 const failed=renderToStaticMarkup(createElement(DashboardDatasetTable,{datasets:[{...row,catalog_decision:'failed',catalog_reason:'No verified target',current_run_kind:'fetch',stage:'failed',current_run_status:'failed',error:'Download byte budget exceeded'}],state:'failed',onClose:()=>{},onSaved:()=>{}}));
 expect(failed).toContain('No verified target');expect(failed).not.toContain('Adjust limits');expect(failed).not.toContain('https://docs.google.com');
});

it('navigates before dismissing the modal, without intercepting a new-tab click',()=>{
 const actions:string[]=[];
 const click={defaultPrevented:false,button:0,metaKey:false,ctrlKey:false,shiftKey:false,altKey:false,preventDefault:()=>actions.push('prevent'),currentTarget:{hash:'#completed?study=PRJ-000142'} as HTMLAnchorElement};
 const close=()=>actions.push('close'),navigate=(hash:string)=>actions.push(hash);
 followDashboardLink({...click,metaKey:true},close,navigate);
 followDashboardLink({...click,ctrlKey:true},close,navigate);
 expect(actions).toEqual([]);
 followDashboardLink(click,close,navigate);
 expect(actions).toEqual(['prevent','#completed?study=PRJ-000142','close']);
});
