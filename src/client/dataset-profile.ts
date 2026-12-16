import { Inflate } from "fflate";

export type DatasetProfile = "object-detection" | "image-segmentation" | "image-classification" | "tabular" | "unknown";
export type DatasetProfileFormat = "yolo-boxes" | "coco-boxes" | "yolo-polygons" | "coco-masks" | "class-folders" | "csv" | "unknown";
export interface DatasetProfileRecommendation {
  profile: DatasetProfile;
  format: DatasetProfileFormat;
  evidence: string[];
  warnings: string[];
}

type Entry = { path: string; size: number; read: (max: number) => Promise<Uint8Array> };
const IMAGE = /\.(?:jpg|jpeg|png|webp|bmp|tiff?)$/i;
const MAX_ENTRIES = 65_000;
const MAX_CENTRAL = 16 * 1024 * 1024;
const MAX_LABEL = 64 * 1024;
const MAX_MANIFEST = 8 * 1024 * 1024;
const LABEL_SAMPLE = 72;
const decoder = new TextDecoder("utf-8", { fatal: true });
const SPLITS = new Map<string, string>([
  ["train", "train"], ["training", "train"], ["val", "validation"], ["valid", "validation"],
  ["validation", "validation"], ["test", "test"], ["testing", "test"], ["holdout", "test"],
]);
const RESERVED = new Set(["images", "image", "labels", "label", "annotations", "annotation", "masks", "mask", "segmentation", "dataset", "data"]);

function profile(format: DatasetProfileFormat, evidence: string[], warnings: string[]): DatasetProfileRecommendation {
  const kind: Record<DatasetProfileFormat,DatasetProfile> = {
    "yolo-boxes":"object-detection", "coco-boxes":"object-detection", "yolo-polygons":"image-segmentation",
    "coco-masks":"image-segmentation", "class-folders":"image-classification", csv:"tabular", unknown:"unknown",
  };
  return { profile: kind[format], format, evidence, warnings };
}

function datasetPath(name: string): string | null {
  if (!name || name.startsWith("/") || name.includes("\\") || name.includes(":") || /[\u0000-\u001f]/.test(name)) return null;
  const parts = name.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part === "__MACOSX" || part.startsWith("."))) return null;
  return name;
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
async function bytes(blob: Blob, from: number, to: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to > blob.size || from > to)
    throw new Error("Archive entry exceeds the file bounds.");
  return new Uint8Array(await blob.slice(from, to).arrayBuffer());
}

type ZipRecord = { offset: number; name: Uint8Array; method: number; flags: number; packed: number; size: number };
async function zipEntry(file: File, record: ZipRecord, directoryStart: number, max: number): Promise<Uint8Array> {
  const { offset, name, method, flags, packed, size } = record;
  if ((flags & 0x2041) || (method !== 0 && method !== 8) || size > max || packed > max + 65536)
    throw new Error("Archive entry is encrypted, too large, or uses unsupported compression.");
  if (offset + 30 > directoryStart) throw new Error("Invalid ZIP local header.");
  const local = view(await bytes(file, offset, offset + 30));
  if (local.getUint32(0, true) !== 0x04034b50 || local.getUint16(6, true) !== flags || local.getUint16(8, true) !== method)
    throw new Error("ZIP directory and local header disagree.");
  const nameLen = local.getUint16(26, true), extraLen = local.getUint16(28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  if (name.length !== nameLen || dataStart + packed > directoryStart) throw new Error("Invalid ZIP entry range.");
  const actualName = await bytes(file, offset + 30, offset + 30 + nameLen);
  if (!actualName.every((byte, i) => byte === name[i])) throw new Error("ZIP filenames disagree.");
  const raw = await bytes(file, dataStart, dataStart + packed);
  if (method === 0) {
    if (raw.length !== size) throw new Error("ZIP entry size disagrees with directory.");
    return raw;
  }
  const decoded = new Uint8Array(size);
  let offsetOut = 0;
  const inflate = new Inflate((chunk) => {
    if (offsetOut + chunk.length > size) throw new Error("ZIP entry expands past its declared size.");
    decoded.set(chunk, offsetOut);
    offsetOut += chunk.length;
  });
  if (!raw.length) throw new Error("Empty deflate stream.");
  for (let start = 0; start < raw.length; start += 8192)
    inflate.push(raw.subarray(start, start + 8192), start + 8192 >= raw.length);
  if (offsetOut !== size) throw new Error("ZIP entry size disagrees with expanded data.");
  return decoded;
}

async function listZip(file: File): Promise<Entry[]> {
  const start = Math.max(0, file.size - 65_557);
  const tail = view(await bytes(file, start, file.size));
  let pos = tail.byteLength - 22;
  while (pos >= 0 && (tail.getUint32(pos, true) !== 0x06054b50 || pos + 22 + tail.getUint16(pos + 20, true) !== tail.byteLength)) pos--;
  if (pos < 0) throw new Error("ZIP directory not found. Select a complete ZIP or unpack it and select the folder.");
  const count = tail.getUint16(pos + 10, true), size = tail.getUint32(pos + 12, true), offset = tail.getUint32(pos + 16, true);
  if (!count || tail.getUint16(pos + 4, true) || tail.getUint16(pos + 6, true) ||
      tail.getUint16(pos + 8, true) !== count || count > MAX_ENTRIES || size > MAX_CENTRAL || offset + size !== start + pos)
    throw new Error("ZIP is empty, ZIP64, split across files, or beyond the preview limit. Unpack it and select a representative folder.");
  const directory = await bytes(file, offset, offset + size);
  const central = view(directory);
  const entries: Entry[] = [];
  const paths = new Set<string>();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > size || central.getUint32(at, true) !== 0x02014b50)
      throw new Error("ZIP directory is incomplete.");
    const nameLen = central.getUint16(at + 28, true), extraLen = central.getUint16(at + 30, true), commentLen = central.getUint16(at + 32, true);
    const next = at + 46 + nameLen + extraLen + commentLen;
    if (next > size || central.getUint16(at + 34, true)) throw new Error("ZIP directory entry is invalid.");
    const name = directory.subarray(at + 46, at + 46 + nameLen);
    const flags = central.getUint16(at + 8, true), method = central.getUint16(at + 10, true);
    const expanded = central.getUint32(at + 24, true), packed = central.getUint32(at + 20, true), localOffset = central.getUint32(at + 42, true);
    const external = central.getUint32(at + 38, true);
    const isLink = ((central.getUint16(at + 4, true) >> 8) === 3) && ((external >>> 16) & 0xf000) === 0xa000;
    at = next;
    let path: string | null;
    try { path = datasetPath(decoder.decode(name)); } catch { continue; }
    if (!path || isLink) continue;
    if (paths.has(path)) throw new Error("ZIP contains duplicate file paths. Fix the archive before relying on its labels.");
    paths.add(path);
    entries.push({
      path, size: expanded,
      read: max => zipEntry(file, { offset: localOffset, name, method, flags, packed, size: expanded }, offset, max),
    });
  }
  if (at !== size) throw new Error("ZIP directory count disagrees with its size.");
  return entries;
}

async function entriesFor(input: File | readonly File[]): Promise<Entry[]> {
  const files: readonly File[] = Array.isArray(input) ? input : [input as File];
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) return listZip(files[0]);
  if (files.length > MAX_ENTRIES) throw new Error("Too many files for a preview. Select a representative folder.");
  const entries: Entry[] = [];
  const paths = new Set<string>();
  for (const f of files) {
    const path = datasetPath(f.webkitRelativePath || f.name);
    if (!path) continue;
    if (paths.has(path)) throw new Error("There are duplicate file paths. Select the original dataset folder.");
    paths.add(path);
    entries.push({
      path, size: f.size,
      read: async max => {
        if (f.size > max) throw new Error("File exceeds the preview limit.");
        return bytes(f, 0, f.size);
      },
    });
  }
  return entries;
}

function sample<T>(entries: T[], max: number): T[] {
  if (entries.length <= max) return entries;
  return Array.from({ length: max }, (_, i) => entries[Math.floor(i * (entries.length - 1) / (max - 1))]);
}

type Signal = { boxes: number; polygons: number; invalid: number; files: number; quads: number };
function checkYolo(text: string, signal: Signal) {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\s+/);
    if (!/^\d{1,7}$/.test(fields[0]) || fields.slice(1).some(f => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(f))) {
      signal.invalid++;
      continue;
    }
    const xy = fields.slice(1).map(Number);
    if (!xy.every(num => Number.isFinite(num) && num >= 0 && num <= 1)) {
      signal.invalid++;
      continue;
    }
    if (xy.length === 4) {
      const [x, y, w, h] = xy;
      if (w > 0 && h > 0 && x - w / 2 >= -1e-5 && y - h / 2 >= -1e-5 &&
          x + w / 2 <= 1 + 1e-5 && y + h / 2 <= 1 + 1e-5) signal.boxes++;
      else signal.invalid++;
    } else if (xy.length >= 6 && xy.length % 2 === 0) {
      // Four coordinate pairs alone cannot distinguish polygons from rotated boxes.
      signal.polygons++;
      if (xy.length === 8) signal.quads++;
    } else signal.invalid++;
  }
}

function stem(path: string): string | undefined {
  const parts = path.split("/");
  const file = parts.pop()!;
  let index = parts.length - 1;
  while (index >= 0 && !/^(images|labels)$/i.test(parts[index])) index--;
  if (index < 0) return;
  return [...parts.slice(0, index), "@", ...parts.slice(index + 1), file.replace(/\.[^.]+$/, "")].join("/");
}

const filename = (name: string) => name.split("/").pop()!;
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type CocoSignal = { boxes: number; masks: number; linked: number; invalid: number; keypoints: number };
function checkCoco(content: string, imagePaths: Set<string>, imageNames: Map<string, number>): CocoSignal | undefined {
  const parsed: unknown = JSON.parse(content);
  if (!object(parsed) || !Array.isArray(parsed.images) || !Array.isArray(parsed.annotations) ||
      !Array.isArray(parsed.categories)) return;
  const images = new Map<number, { w: number; h: number }>();
  const categories = new Set<number>();
  for (const row of parsed.categories)
    if (object(row) && typeof row.id === "number" && Number.isSafeInteger(row.id)) categories.add(row.id);
  for (const row of parsed.images) {
    if (object(row) && typeof row.id === "number" && Number.isSafeInteger(row.id) &&
        typeof row.file_name === "string" && datasetPath(row.file_name) &&
        (imagePaths.has(row.file_name) || imageNames.get(filename(row.file_name)) === 1) &&
        typeof row.width === "number" && Number.isFinite(row.width) && row.width > 0 &&
        typeof row.height === "number" && Number.isFinite(row.height) && row.height > 0)
      images.set(row.id, { w: row.width, h: row.height });
  }
  const result: CocoSignal = { boxes: 0, masks: 0, linked: 0, invalid: 0, keypoints: 0 };
  for (const row of parsed.annotations) {
    if (!object(row) || typeof row.image_id !== "number" || typeof row.category_id !== "number") {
      result.invalid++;
      continue;
    }
    const dims = images.get(row.image_id);
    if (!dims || !categories.has(row.category_id)) { result.invalid++; continue; }
    result.linked++;
    if (Array.isArray(row.keypoints) && row.keypoints.length > 0) result.keypoints++;
    const b = row.bbox;
    if (Array.isArray(b) && b.length === 4 && b.every(x => typeof x === "number" && Number.isFinite(x)) &&
        b[0] >= 0 && b[1] >= 0 && b[2] > 0 && b[3] > 0 && b[0] + b[2] <= dims.w + 0.01 && b[1] + b[3] <= dims.h + 0.01)
      result.boxes++;
    const seg = row.segmentation;
    if ((Array.isArray(seg) && seg.some(p => Array.isArray(p) && p.length >= 6 && p.length % 2 === 0 &&
           p.every(x => typeof x === "number" && Number.isFinite(x)))) ||
        (object(seg) && Array.isArray(seg.size) && seg.size.length === 2 &&
           seg.size[0] === dims.h && seg.size[1] === dims.w &&
           (typeof seg.counts === "string" ? seg.counts.length > 0 : Array.isArray(seg.counts) &&
               seg.counts.length > 0 && seg.counts.every(x => Number.isSafeInteger(x) && x >= 0))))
      result.masks++;
  }
  return result;
}

function wrappedImageClassFolders(images: Entry[]) {
  let paths=images.map(({path})=>path.split("/"));
  while(paths.length&&paths.every(p=>p.length>2&&p[0]===paths[0][0])) paths=paths.map(p=>p.slice(1));
  const groups=new Map<string,string[][]>();
  for(const path of paths){
    const root=path[0].toLowerCase().replace(/[-_ ]+/g," ").trim();
    if(!groups.has(root))groups.set(root,[]);
    groups.get(root)!.push(path);
  }
  const pairs:[string[][],string[][]][]=[];
  for(const [root,test] of groups){
    const match=/^(?:(.*?) )?(?:test|testing) (?:dataset|data|set)$/.exec(root);
    if(["test","testing","holdout"].includes(root))for(const candidate of ["train","training"]){
      const train=groups.get(candidate);
      if(train)pairs.push([train,test]);
    }
    if(!match)continue;
    const prefix=match[1]?match[1]+" ":"";
    for(const mode of ["","train ","training "])for(const suffix of ["dataset","data","set"]){
      const train=groups.get(prefix+mode+suffix);
      if(train)pairs.push([train,test]);
    }
  }
  if(!pairs.length){
    const wrapper=/^(?:.* )?(?:train|training|test|testing|val|validation) (?:dataset|data|set)$/;
    return groups.size>1&&[...groups].some(([name,paths])=>wrapper.test(name)&&paths.some(p=>p.length>2))
      ?{classes:0,images:0,excluded:0}:null;
  }
  const [train,test]=pairs[0];
  const a=new Set(train.map(p=>p.length>=3?p[1]:"")),b=new Set(test.map(p=>p.length>=3?p[1]:""));
  return pairs.length!==1||groups.size!==2||a.size<2||a.size!==b.size||[...a].some(x=>!x||!b.has(x)||RESERVED.has(x.toLowerCase())||SPLITS.has(x.toLowerCase()))
    ?{classes:0,images:0,excluded:0}:{classes:a.size,images:train.length,excluded:test.length};
}
function imageClassFolders(images: Entry[]): { classes: number; images: number } | undefined {
  const layouts = new Map<string, Map<string, number>>();
  for (const { path } of images) {
    const parts = path.split("/");
    if (parts.length < 2) continue;
    const label = parts.at(-2)!;
    const labelLower = label.toLowerCase();
    if (RESERVED.has(labelLower) || SPLITS.has(labelLower)) continue;
    const parent = parts.slice(0, -2).filter(x => !SPLITS.has(x.toLowerCase())).join("/");
    const siblings = layouts.get(parent) ?? new Map<string, number>();
    siblings.set(label, (siblings.get(label) ?? 0) + 1);
    layouts.set(parent, siblings);
  }
  let best: { classes: number; images: number } | undefined;
  for (const dirs of layouts.values()) {
    const n = [...dirs.values()].reduce((a, b) => a + b, 0);
    if (dirs.size >= 2 && n >= Math.ceil(images.length * 0.8) && (!best || n > best.images))
      best = { classes: dirs.size, images: n };
  }
  return best;
}

function splitWarning(images: Entry[], warnings: string[]) {
  const splits = new Set<string>();
  const versions = new Map<string, Set<string>>();
  for (const image of images) {
    const parts = image.path.split("/");
    const short = parts.pop()!;
    const split = parts.map(part => SPLITS.get(part.toLowerCase())).find(Boolean);
    if (!split) continue;
    splits.add(split);
    // Roboflow export names preserve a source name before the variant hash.
    // Matching names are clues, not confirmation that captures are identical.
    const group = /^(.+)_(?:jpg|jpeg|png|webp)\.rf\.[a-f0-9]{8,64}\.(?:jpg|jpeg|png|webp)$/i.exec(short)?.[1];
    if (!group) continue;
    const found = versions.get(group) ?? new Set<string>();
    found.add(split);
    versions.set(group, found);
  }
  const crosses = [...versions.values()].filter(value => value.size > 1).length;
  if (crosses) warnings.push(count(crosses) + " Roboflow-style source filename " + (crosses === 1 ? "group appears" : "groups appear") + " in multiple splits. Review these as possible overlap before training.");
  if (splits.size >= 2)
    warnings.push("Split folders are present, but this preview does not establish scene separation. Group source images and their variants before evaluation.");
  else
    warnings.push("This preview does not verify an untouched test split. Group related images and reserve a separate test set before evaluation.");
}

const count = (n: number) => n.toLocaleString("en-US");
/** Inspect filenames and bounded label samples locally. This never uploads data or starts training. */
export async function inspectDatasetProfile(input: File | readonly File[]): Promise<DatasetProfileRecommendation> {
  const evidence: string[] = [], warnings: string[] = [];
  try {
    const entries = await entriesFor(input);
    if (!entries.length) return profile("unknown", evidence, ["No usable files were found in this selection."]);
    const images = entries.filter(e => e.size > 0 && IMAGE.test(e.path));
    if (images.length) evidence.push(count(images.length) + " image files found (filenames only).");
    const imagePaths = new Set(images.map(e => e.path));
    const imageNames = new Map<string, number>();
    for (const e of images) {
      const n = filename(e.path);
      imageNames.set(n, (imageNames.get(n) ?? 0) + 1);
    }
    const imageStems = new Set(images.map(e => stem(e.path)).filter(x => x !== undefined));
    const labels = entries.filter(e => e.size > 0 && /\.txt$/i.test(e.path) &&
      /(?:^|\/)labels\//i.test(e.path) && imageStems.has(stem(e.path) ?? ""));
    const signal: Signal = { boxes: 0, polygons: 0, invalid: 0, files: 0, quads: 0 };
    const boundedLabels = sample(labels, LABEL_SAMPLE);
    let unread = 0;
    for (const e of boundedLabels) {
      try {
        checkYolo(decoder.decode(await e.read(MAX_LABEL)), signal);
        signal.files++;
      } catch { unread++; }
    }
    if (unread) warnings.push(count(unread) + " sampled YOLO label files could not be read within the preview limits.");
    if (labels.length > boundedLabels.length) warnings.push("Read a sample of " + count(boundedLabels.length) + " of " + count(labels.length) + " nonempty YOLO label files. Validate every label before training.");
    if (signal.invalid) warnings.push(count(signal.invalid) + " sampled YOLO label rows are invalid or use a different annotation format.");
    if (labels.length) evidence.push(count(labels.length) + " nonempty label files pair with image paths; read " + count(signal.files) + ".");
    if (signal.boxes) evidence.push(count(signal.boxes) + " valid normalized bounding-box rows in the preview.");
    if (signal.polygons) evidence.push(count(signal.polygons) + " multi-vertex annotation rows in the preview.");
    const coco: CocoSignal = { boxes: 0, masks: 0, linked: 0, invalid: 0, keypoints: 0 };
    const manifests = entries
      .filter(e => images.length && e.size > 0 && /\.json$/i.test(e.path))
      .sort((a, b) => Number(/(?:coco|annot|instances|labels)/i.test(b.path)) - Number(/(?:coco|annot|instances|labels)/i.test(a.path)));
    for (const e of manifests.slice(0, 5)) {
      try {
        const found = checkCoco(decoder.decode(await e.read(MAX_MANIFEST)), imagePaths, imageNames);
        if (found) for (const key of Object.keys(coco) as (keyof CocoSignal)[]) coco[key] += found[key];
      } catch { if (/(?:coco|annot|instances|labels)/i.test(e.path)) warnings.push("A possible COCO manifest could not be parsed within the preview limits."); }
    }
    if (coco.boxes) evidence.push(count(coco.boxes) + " valid COCO boxes linked to packaged images and categories.");
    if (coco.masks) evidence.push(count(coco.masks) + " COCO masks or polygons linked to packaged images.");
    if (coco.invalid) warnings.push(count(coco.invalid) + " COCO records could not be matched to an image or category.");
    if (coco.keypoints) return profile("unknown", evidence, [...warnings, "COCO keypoints were found. Confirm whether this dataset is intended for pose estimation or detection."]);
    if ((signal.boxes && signal.polygons) || (signal.polygons && coco.boxes && !coco.masks) || (coco.masks && signal.boxes))
      return profile("unknown", evidence, [...warnings, "Different label types were found. Choose one annotation format and subset first."]);
    if (coco.masks || signal.polygons) {
      if (!coco.masks && signal.polygons === signal.quads)
        return profile("unknown", evidence, [...warnings, "Four-point labels may be segmentation polygons or rotated boxes; confirm which format the dataset uses."]);
      splitWarning(images, warnings);
      return profile(coco.masks ? "coco-masks" : "yolo-polygons", evidence, warnings);
    }
    if (signal.boxes || coco.boxes) {
      splitWarning(images, warnings);
      return profile(signal.boxes ? "yolo-boxes" : "coco-boxes", evidence, warnings);
    }
    if (labels.length || coco.linked || entries.some(e => /(?:^|\/)(?:labels|masks|annotations)\//i.test(e.path)))
      return profile("unknown", evidence, [...warnings, "Annotation paths were detected, but usable box or mask labels could not be verified."]);
    const wrapped=wrappedImageClassFolders(images);
    if(wrapped?.classes===0)return profile("unknown",evidence,[...warnings,"Source dataset folders are ambiguous or disagree on classes. Choose one labeled subset and review the labels before training."]);
    if(wrapped)return profile("class-folders",[...evidence,count(wrapped.classes)+" matching class folders under separate source train and test wrappers."],[...warnings,"The "+count(wrapped.excluded)+" source test images are excluded; scores use an internal holdout only."]);
    const folders = imageClassFolders(images);
    if (folders) {
      evidence.push(count(folders.images) + " images are in " + count(folders.classes) + " probable class folders, with no verified box or mask annotations.");
      warnings.push("Folder names are only a suggestion. Confirm each folder really names an image-level class.");
      return profile("class-folders", evidence, warnings);
    }
    const csv = entries.filter(e => /\.csv$/i.test(e.path) && e.size > 0);
    if (!images.length && csv.length) {
      evidence.push(count(csv.length) + " CSV files found and no supported images.");
      return profile("csv", evidence, [...warnings, "Confirm that the CSV describes observations and has a suitable target column."]);
    }
    return profile("unknown", evidence, [...warnings, "Could not match the dataset to a supported profile. Supply the corresponding annotations or choose a profile manually."]);
  } catch (error) {
    return profile("unknown", evidence, [error instanceof Error && error.message ? error.message : "Could not inspect the selected dataset."]);
  }
}
