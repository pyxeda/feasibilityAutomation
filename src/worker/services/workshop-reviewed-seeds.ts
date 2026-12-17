import type {ResearchPaper} from '../../shared/research';
import type {WorkshopIdea} from '../../shared/workshop-publication';

// Staff-reviewed study designs for exact supported releases. These are proposals,
// not validated experiments, new findings in the source paper, or a rights waiver.
const portugal=[
 {title:'Audit leakage at published sites, not image tiles',
  contribution:'Test whether the published protocol estimates unseen-site performance or mainly recognizes nearby tiles. The original paper provides the curated manifests; the internal random-split simulation is only a warning signal, not a finding about the published folds.',
  experiment:'First obtain the original fold manifests or reconstruct and verify them from the authors’ code. Compare overlap, effective sample size and uncertainty with a matched site-disjoint split. Report group overlap and the share of holdout tiles with a same-site training neighbor; register any nonzero overlap as a protocol flag. Data-only if imagery rights remain unconfirmed.'},
 {title:'Count dataset disagreements before retraining a detector',
  contribution:'Audit the archive, included file manifests and published counts to quantify how alternate inclusion rules change the sampling frame and which sites disappear. If inconsistencies persist after reproducing definitions, publish a versioned correction rather than another accuracy score.',
  experiment:'Anchor all records to the exact Zenodo release. Compare archive-folder counts against manifest-derived counts and author-reviewed exclusions; record unmatched files, changed sites and class/site representation. Treat any unresolved included-site mismatch as material. Only with imagery rights, compare site-level precision at a fixed review budget under the two corrected protocols.'}
];
const mars=[
 {title:'Calibrate Mars dust alerts across independent storm episodes',
  contribution:'Ask whether the proposed score remains useful on a storm episode held out as a whole, rather than on more tiles from familiar observations. Focus on ground-archive analyst review, not spacecraft downlink or autonomous decisions.',
  experiment:'Verify the archive split and independently referenced dust episodes before modeling. Group by parent observation and storm episode, compare image-level and observation-aggregated confidence with an identical review budget, and score false alarms and missed episodes. Pre-register a meaningful reduction in analyst reviews at matched recall, with uncertainty by episode.'},
 {title:'Audit dust-label stability across archive processing levels',
  contribution:'Determine whether labels and uncertainty follow the same public observations across EDR and RDR instead of treating tiles with different grids as matched examples. A documented correction or a qualified negative result may be more useful than a different classifier.',
  experiment:'Join at a verified observation identifier; check acquisition date and region before pairing, record unmatched observations and label conflicts, and compare against a naïve row-level join. Define material disagreement before inspection and validate ambiguous observations against a separate public reference. Do not report pixel-level correspondence without verified registration.'}
];
export function reviewedWorkshopIdeas(sourceUrl:string|null,papers:ResearchPaper[]):WorkshopIdea[]{
 const url=sourceUrl?.toLowerCase();
 const candidates=url==='https://zenodo.org/records/18123918/files/landfills-of-portugal-dataset.zip'?portugal:
  url==='https://huggingface.co/datasets/mirali33/mb-atmospheric_dust_cls_rdr'?mars:[];
 const expected=candidates===portugal?'10.1038/s41597-026-08586-1':candidates===mars?'10.52202/085713-4098':null;
 const original=expected&&papers.find(p=>p.basis==='source_citation'&&p.sourceUrl===sourceUrl&&p.url.toLowerCase().endsWith('/'+expected));
 return original?candidates.map(idea=>({...idea,closestPriorIds:[original.id]})):[];
}
