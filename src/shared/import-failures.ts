export function importFailureReason(error:string|null|undefined){
 const text=error??'';
 if(/^Identical (?:decoded )?image (?:occurs under conflicting category labels|has conflicting labels)$/i.test(text))return 'conflicting-labels';
 if(/too many (files|images|parquet shards)|listing exceeds|row count|image limit/i.test(text))return 'files';
 if(/byte budget|file budget|extraction limit|extracted image|normalized dataset|parquet expansion/i.test(text))return 'bytes';
 if(/download time limit exceeded|fetch.*(?:time limit|timed out)/i.test(text))return 'time';
 return null;
}
