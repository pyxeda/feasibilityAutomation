import { afterEach, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { inspectDatasetProfile } from "../src/client/dataset-profile";

const archive = (entries: Record<string, string>, level: 0 | 6 = 6) => new File(
  [zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])), { level })], "dataset.zip",
);
const folderFile = (path: string, body: string) => {
  const f = new File([body], path.split("/").at(-1)!);
  Object.defineProperty(f, "webkitRelativePath", { value: path });
  return f;
};
const box = "0 0.5 0.5 0.2 0.3";
const triangle = "0 0.2 0.2 0.3 0.3 0.5 0.1";
const quad = "0 0.2 0.2 0.2 0.3 0.5 0.3 0.5 0.2";
afterEach(() => vi.unstubAllGlobals());

it.each([0, 6] as const)("recommends object detection for actual YOLO labels in ZIP compression level %s", async level => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Browsing local data should not use the network"); }));
  const f = archive({
    "id4/train/images/a.jpg":"file contents need not be loaded",
    "id4/train/labels/a.txt":box,
    "id4/valid/images/b.jpg":"other image",
    "id4/valid/labels/b.txt":"1 0.25 0.5 0.3 0.15\r\n",
    "id4/test/images/c.jpg":"another image",
    "id4/test/labels/c.txt":"",
    "id4/data.yaml":"download: dangerous-example-is-not-used",
  }, level);
  const r = await inspectDatasetProfile(f);
  expect(r).toMatchObject({ profile:"object-detection", format:"yolo-boxes" });
  expect(r.evidence.join(" ")).toContain("2 valid normalized bounding-box rows");
  expect(r.warnings.join(" ")).toContain("does not establish scene separation");
  expect(fetch).not.toHaveBeenCalled();
});

it("reads folder selections with nested image and label trees without reading image contents", async () => {
  const img = folderFile("id4/images/train/sub/a.JPG", "not read");
  const spy = vi.spyOn(img, "slice");
  const r = await inspectDatasetProfile([img, folderFile("id4/labels/train/sub/a.txt", box)]);
  expect(r.profile).toBe("object-detection");
  expect(spy).not.toHaveBeenCalled();
});

it("distinguishes polygons, ambiguous rotated boxes and mixed labels", async () => {
  const imgs = { "images/a.jpg":"present", "images/b.jpg":"present" };
  expect(await inspectDatasetProfile(archive({ ...imgs, "labels/a.txt": triangle })))
    .toMatchObject({ profile:"image-segmentation", format:"yolo-polygons" });
  expect(await inspectDatasetProfile(archive({ ...imgs, "labels/a.txt": quad })))
    .toMatchObject({ profile:"unknown", warnings:expect.arrayContaining([expect.stringContaining("rotated boxes")]) });
  expect(await inspectDatasetProfile(archive({ ...imgs, "labels/a.txt": box, "labels/b.txt": triangle })))
    .toMatchObject({ profile:"unknown", warnings:expect.arrayContaining([expect.stringContaining("Different label types")]) });
});

it("does not infer detection from a YAML file, out-of-range coordinates, or an unpaired box", async () => {
  expect((await inspectDatasetProfile(archive({
    "data.yaml":"names: [bottle]", "images/a.jpg":"present",
    "labels/a.txt":"0 .95 .5 .5 .2\n0 NaN .5 .2 .2\n0 .5 .5 0 .2\n0 .5 .5 .2 1e999",
    "labels/b.txt":box,
  }))).profile).toBe("unknown");
});

function coco(annotation: Record<string,unknown>) {
  return JSON.stringify({
    images:[{ id:1, file_name:"a.jpg", width:100, height:80 }],
    categories:[{ id:7, name:"bottle" }],
    annotations:[{ image_id:1, category_id:7, ...annotation }],
  });
}

it("binds COCO boxes to actual images, distinguishes masks and avoids claiming pose labels are boxes", async () => {
  const f = (content: string) => archive({ "train/a.jpg":"present", "train/_annotations.coco.json":content });
  const bbox = [20, 10, 40, 30];
  expect(await inspectDatasetProfile(f(coco({ bbox }))))
    .toMatchObject({ profile:"object-detection", format:"coco-boxes" });
  expect(await inspectDatasetProfile(f(coco({ bbox, segmentation:[[10, 10, 60, 10, 60, 50]] }))))
    .toMatchObject({ profile:"image-segmentation", format:"coco-masks" });
  expect((await inspectDatasetProfile(f(coco({ bbox, keypoints:[1,2,2] })))).profile).toBe("unknown");
  expect((await inspectDatasetProfile(f(coco({ bbox, category_id:8 })))).profile).toBe("unknown");
  expect((await inspectDatasetProfile(f(coco({ bbox:[90,0,20,20] })))).profile).toBe("unknown");
  expect((await inspectDatasetProfile(archive({ "train/b.jpg":"present","train/_annotations.coco.json":coco({ bbox }) }))).profile).toBe("unknown");
});

it("suggests classification and tabular without inferring labels from split names", async () => {
  expect(await inspectDatasetProfile(archive({ "demo/train/cat/a.jpg":"present", "demo/val/dog/b.jpg":"present" })))
    .toMatchObject({ profile:"image-classification", format:"class-folders" });
  expect((await inspectDatasetProfile(archive({ "train/a.jpg":"present", "test/b.jpg":"present" }))).profile)
    .toBe("unknown");
  expect(await inspectDatasetProfile(new File(["x,target\n1,yes"], "table.csv")))
    .toMatchObject({ profile:"tabular", format:"csv" });
});

it("fails closed for malformed or out-of-bound archive metadata", async () => {
  expect(await inspectDatasetProfile(new File(["not an archive"], "dataset.zip")))
    .toMatchObject({ profile:"unknown", warnings:expect.arrayContaining([expect.stringContaining("directory not found")]) });
  const raw = new Uint8Array(await archive({ "images/a.jpg":"present", "labels/a.txt":"x".repeat(128_000) }).arrayBuffer());
  const d = new DataView(raw.buffer);
  const eod = raw.length - 22;
  let at = d.getUint32(eod + 16, true);
  at += 46 + d.getUint16(at + 28, true) + d.getUint16(at + 30, true) + d.getUint16(at + 32, true);
  d.setUint32(at + 24, 10, true); // Lying about an oversize decompressed entry.
  expect(await inspectDatasetProfile(new File([raw], "dataset.zip")))
    .toMatchObject({ profile:"unknown", warnings:expect.arrayContaining([expect.stringContaining("could not be read")]) });
});

it("reports a bounded label sample", async () => {
  const f = archive(Object.fromEntries(Array.from({length:90}, (_, i) => [
    ["images/train/" + i + ".jpg", "present"],
    ["labels/train/" + i + ".txt", box],
  ]).flat()));
  const r = await inspectDatasetProfile(f);
  expect(r.profile).toBe("object-detection");
  expect(r.warnings.join(" ")).toContain("72 of 90");
});

it("flags evidence of Roboflow source filename overlap without claiming a complete leak audit", async () => {
  const train = "bottle_jpg.rf.12345678";
  const test = "bottle_jpg.rf.12345679";
  const r = await inspectDatasetProfile(archive({
    ["train/images/" + train + ".jpg"]:"present", ["train/labels/" + train + ".txt"]:box,
    ["test/images/" + test + ".jpg"]:"present", ["test/labels/" + test + ".txt"]:box,
  }));
  expect(r.profile).toBe("object-detection");
  expect(r.warnings.join(" ")).toContain("1 Roboflow-style source filename group appears in multiple splits");
  expect(r.warnings.join(" ")).toContain("does not establish scene separation");
});

it("uses matched classes rather than named dataset wrappers and excludes the provider test",async()=>{
 const pairs=Object.fromEntries(["RESIZED_DATASET","RESIZED_TESTING_DATA"].flatMap(root=>Array.from({length:10},(_,i)=>[`provider/${root}/class${i}/image.jpg`,"data"])));
 const r=await inspectDatasetProfile(archive(pairs));
 expect(r.format).toBe("class-folders");
 expect(r.evidence.join(" ")).toContain("10 matching class folders");
 expect(r.warnings.join(" ")).toContain("10 source test images are excluded");
 delete pairs["provider/RESIZED_TESTING_DATA/class9/image.jpg"];
 expect((await inspectDatasetProfile(archive(pairs))).format).toBe("unknown");
});

it("blocks nested unpaired dataset wrappers and preserves a conventional provider test",async()=>{
 const ambiguous=await inspectDatasetProfile(archive({"Training Dataset/Training Dataset/Fire/fire1.jpg":"a","fire-dataset/Not Fire/other.jpg":"b"}));
 expect(ambiguous.format).toBe("unknown");
 expect(ambiguous.warnings.join(" ")).toContain("Choose one labeled subset");
 const entries={"train/Fire/a.jpg":"a","train/Not Fire/b.jpg":"b","test/Fire/c.jpg":"c","test/Not Fire/d.jpg":"d"};
 const safe=await inspectDatasetProfile(archive(entries));
 expect(safe.format).toBe("class-folders");
 expect(safe.warnings.join(" ")).toContain("2 source test images are excluded");
 expect((await inspectDatasetProfile(archive({...entries,"validation/Fire/e.jpg":"e"}))).format).toBe("unknown");
});
