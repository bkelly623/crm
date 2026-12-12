import { z } from "zod";
export const pendingSchema=z.discriminatedUnion("method",[
 z.object({id:z.string().min(1).max(100),method:z.literal("approval"),command:z.string().max(12000),reason:z.string().max(3000)}).strict(),
 z.object({id:z.string().min(1).max(100),method:z.literal("clarify"),questions:z.array(z.object({qid:z.string().max(100),question:z.string().max(3000),choices:z.array(z.string().max(1000)).max(5),multi_select:z.boolean()}).strict()).min(1).max(5)}).strict()
]);
export type PendingRequest=z.infer<typeof pendingSchema>;
