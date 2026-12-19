// Same bounded calendar-month rule as shared expiryDate(): clamp the day to
// the last day of the destination month, independent of SQLite rollover rules.
export const tieMonths=(basis:string)=>`CASE ${basis} WHEN 'public_ml' THEN 3 WHEN 'public_ml_hw' THEN 6 WHEN 'merged_ml' THEN 6 WHEN 'merged_ml_hw' THEN 9 WHEN 'custom_data' THEN 12 END`;
export const tieExpiry=(day:string,basis:string)=>{
 const target=`date(${day},'start of month',printf('+%d months',${tieMonths(basis)}))`;
 return `CASE WHEN ${day} IS NOT NULL AND ${tieMonths(basis)} IS NOT NULL THEN date(${target},printf('+%d days',min(CAST(strftime('%d',${day}) AS INTEGER),CAST(strftime('%d',date(${target},'+1 month','-1 day')) AS INTEGER))-1)) END`;
};
