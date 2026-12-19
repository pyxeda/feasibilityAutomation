// The stored legacy outcome remains an independent record for older clients.
export const effectiveStaffQuality=(table:string)=>`COALESCE(${table}.staff_quality,CASE WHEN ${table}.outcome='unsuccessful' THEN 'poor' ELSE 'good' END)`;
