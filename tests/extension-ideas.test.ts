import {expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createExtensionIdeas} from '../src/worker/services/extension-ideas';
import {ExtensionIdea} from '../src/client/workspace/ExtensionIdeas';
import {DatasetSize,datasetSize,datasetSource,sourceLabel} from '../src/client/workspace/DatasetMetadata';
it('provides app and conditional hardware plans with explicit unvalidated deployment scope',()=>{
 const ideas=createExtensionIdeas({name:'Rice leaf disease',subject_area:'Agriculture & food security'});
 expect(ideas.app.title).toContain('Rice leaf disease');expect(ideas.hardware.applicable).toBe(true);expect(ideas.hardware.method).toContain('Verify labels');
 const html=renderToStaticMarkup(createElement(ExtensionIdea,{kind:'hardware',ideas,good:true}));expect(html).toContain('Plan');expect(html).toContain('Deliverable');expect(html).toContain('unvalidated');expect(html).not.toContain('<details');
});
it('explains unsupported hardware and does not show stale ideas on non-Good results',()=>{
 const ideas=createExtensionIdeas({name:'MRI',subject_area:'Healthcare & medical imaging'});expect(ideas.hardware.applicable).toBe(false);
 expect(renderToStaticMarkup(createElement(ExtensionIdea,{kind:'hardware',ideas,good:true}))).toContain('Specialized acquisition');
 expect(renderToStaticMarkup(createElement(ExtensionIdea,{kind:'app',ideas,good:false}))).not.toContain('Interactive classifier');
});
it('formats real snapshot samples and decimal MB/GB without inventing missing counts',()=>{
 expect(datasetSize({sample_count:120,dataset_bytes:1500000})).toBe('120 samples · 1.50 MB');expect(datasetSize({sample_count:2000,dataset_bytes:2500000000})).toBe('2,000 samples · 2.50 GB');expect(datasetSize({})).toBe('Samples unknown · Size unknown');expect(renderToStaticMarkup(createElement(DatasetSize,{dataset:{}}))).toContain('—');
});
it('labels ZIP providers and links back to their actual record pages',()=>{
 const z={source_provider:'zip',source_repository:'https://zenodo.org/records/123/files/images.zip?download=1'};expect(sourceLabel(z)).toBe('Zenodo');expect(datasetSource(z)).toBe('https://zenodo.org/records/123');
 const u={source_provider:'zip',source_repository:'https://archive.ics.uci.edu/static/public/486/rice+leaf+diseases.zip'};expect(sourceLabel(u)).toBe('UCI');expect(datasetSource(u)).toBe('https://archive.ics.uci.edu/dataset/486/rice+leaf+diseases');
});
