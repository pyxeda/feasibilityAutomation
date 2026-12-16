import {describe,expect,it} from 'vitest';
import {teacherEvidence} from '../src/client/workspace/teacher-prep-evidence';
const label='Approved excerpt for this session';
const sources=[{label,text:'The held-out validation split separated capture sites.\nThe largest model used augmentation.\nBoard power remains unmeasured.'}];
describe('teacher prep',()=>{
 it('returns exact, attributable evidence only',()=>expect(teacherEvidence('How did the validation split work?',sources)).toEqual([{label,text:'The held-out validation split separated capture sites.'}]));
 it('does not invent answers for missing evidence',()=>expect(teacherEvidence('What were the latency results?',sources)).toEqual([]));
 it('uses prior topic for a follow up only',()=>{
  expect(teacherEvidence('Tell me more',sources,'What did validation show?')[0]?.text).toContain('validation');
  expect(teacherEvidence('What does calibration mean?',sources,'What did validation show?')).toEqual([]);
 });
 it('does not echo credential-shaped strings, email addresses or links',()=>{
  const p=[{label,text:'Validation password: fake-123456.\nValidation owner account demo@example.org.\nValidation URL https://example.org/private.'}];
  expect(teacherEvidence('validation',p)).toEqual([]);
 });
 it('limits hits and deduplicates repeated passages',()=>{
  const p=[{label,text:'Validation results first.\nValidation results first.\nValidation results second.\nValidation results third.\nValidation results fourth.'}];
  expect(teacherEvidence('validation results',p)).toHaveLength(3);
 });
});
