import {describe,it,expect} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DashboardMatrix,dashboardShade} from '../src/client/workspace/Dashboard';
import type {DashboardCounts} from '../src/shared/dashboard';
const empty:DashboardCounts={unassigned_good:0,in_progress:0,unprocessed:0,failed:0,poor:0,assigned_good:0,archived:0,total:0};
describe('dashboard visibility',()=>{
 it('keeps zero cells and totals as plain text while retaining all nonzero drill-downs',()=>{
  const dashboard={rows:[{...empty,subject:'A',unassigned_good:1,failed:4,total:5},{...empty,subject:'B',failed:16,total:16}],totals:{...empty,unassigned_good:1,failed:20,total:21}};
  const html=renderToStaticMarkup(createElement(DashboardMatrix,{dashboard,onSelect:()=>{}}));
  expect(html.match(/class="dashboard-count"/g)).toHaveLength(8);expect(html.match(/class="dashboard-zero"/g)).toHaveLength(16);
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
