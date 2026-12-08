import { z } from 'zod';
export const MiB = 1024 * 1024;
export const MAX_DATASET_ZIP_BYTES = 500 * MiB;
export const DATASET_PART_BYTES = 8 * MiB;
export const MAX_FOLDER_BYTES = 100 * MiB;
export const startMultipartInput = z.object({size: z.number().int().min(1).max(MAX_DATASET_ZIP_BYTES)}).strict();
const part = z.object({partNumber:z.number().int().positive(),etag:z.string().min(1).max(1024)}).strict();
export const finishMultipartInput = z.object({parts:z.array(part).min(1).max(Math.ceil(MAX_DATASET_ZIP_BYTES/DATASET_PART_BYTES))}).strict();
export function expectedPartSize(size:number, partNumber:number, chunk=DATASET_PART_BYTES) {
 if(!Number.isSafeInteger(partNumber)||partNumber<1||partNumber>Math.ceil(size/chunk))return null;
 return Math.min(chunk,size-(partNumber-1)*chunk);
}
export function isCompletePartList(size:number, parts:readonly {partNumber:number}[]) {
 return parts.length===Math.ceil(size/DATASET_PART_BYTES) && parts.every((p,i)=>p.partNumber===i+1);
}
