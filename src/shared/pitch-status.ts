import {z} from 'zod';
export const pitchStatus=z.enum(['never_pitched','awaiting_decision','not_selected']);
export type PitchStatus=z.infer<typeof pitchStatus>;
export const pitchLabels:Record<PitchStatus,string>={
 never_pitched:'Never pitched',awaiting_decision:'Pitched · awaiting decision',not_selected:'Pitched · not selected',
};
