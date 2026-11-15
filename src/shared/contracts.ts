import { z } from 'zod';
export type Identity = {kind?:'user'|'service';email:string;displayName:string;subject:string};
export const runConfig = z.object({trainingProtocol:z.enum(['feature-screen-v1','resnet152-v1']).default('feature-screen-v1'),learningRates:z.array(z.number().min(0.000001).max(1)).min(1).max(5).default([0.001,0.0001]),epochs:z.number().int().min(1).max(20).default(3),seed:z.number().int().min(0).max(2147483647).default(42),samplingMode:z.enum(['adaptive','full']).optional().default('adaptive'),maxAnalysisImages:z.number().int().min(1000).max(100000).optional().default(2000),maxRunSeconds:z.number().int().min(60).max(14400).default(14400)}).strict();
export const createRun = z.object({name:z.string().trim().min(1).max(150),config:runConfig}).strict();
