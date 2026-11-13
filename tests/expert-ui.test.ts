import {it,expect} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {datasetView,toggleSelection,percentage} from '../src/client/workspace/selection';
import {Header,Controls,defaultControls} from '../src/client/workspace/common';
it('preserves shortlist selections across pages and removes only the current page',()=>{
 expect(toggleSelection(['old'],['new','old'],true)).toEqual(['old','new']);expect(toggleSelection(['old','new'],['new'],false)).toEqual(['old']);expect(toggleSelection(Array.from({length:30},(_,i)=>String(i)),['extra'],true)).toHaveLength(30);
});
it('keeps Good as home default and opens ready/area shortcuts without changing API defaults',()=>{
 expect(datasetView('')).toMatchObject({filter:'good',subject:''});expect(datasetView('filter=ready&subject=Plants')).toMatchObject({filter:'ready',subject:'Plants'});expect(datasetView('filter=bad')).toMatchObject({filter:'good'});expect(percentage(.8123)).toBe('81.2%');expect(percentage(null)).toBe('—');
});
it('omits generic page commentary and irrelevant fetch controls when retrying analysis',()=>{
 const header=renderToStaticMarkup(createElement(Header,{title:'Datasets',description:'Long generic explanation'}));expect(header).not.toContain('Long generic explanation');expect(header).not.toContain('FEASIBILITY WORKSPACE');
 const controls=renderToStaticMarkup(createElement(Controls,{value:defaultControls,onChange:()=>{},analysisOnly:true}));expect(controls).toContain('Epochs per fold');expect(controls).not.toContain('Download limit');expect(controls).not.toContain('Extracted source');
});
